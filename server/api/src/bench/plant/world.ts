/**
 * The plant set's brain, inside one scratch database: two workspaces with
 * their assistants and members, the documents of docs.ts as real items, and
 * the chat threads of the follow-up cases.
 *
 *   plant       the plant's documents; the operator is a member
 *   contracts   three commercial documents; the buyer is a member, the
 *               operator is not
 *
 * Every item is made by the code a brain makes it with (createNote,
 * createPage, createTable, a file row with its read text, buildFileDatabase)
 * and then read by extractNode, as the extract queue does. No parser and no
 * object store: a file arrives with its text already read.
 */
import { createHash, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import {
  aiWorkers,
  db,
  itemGrants,
  nodes,
  withHeads,
  withNodeInsertHeads,
  type Agent,
} from '@mantle/db';
import { createNote, createPage, createTable } from '@mantle/content';
import { buildFileDatabase } from '@mantle/content/file-database';
import { markdownToDoc } from '@mantle/content-core/markdown';
import { recordTurn } from '@mantle/runtime/agent';
import { summarizeAgentConversation } from '../../agent/summarizer';
import {
  extractAll,
  reuseAssistant,
  reuseOwner,
  seedAssistant,
  seedMember,
  seedOwner,
  type BenchModels,
} from '../haystack';
import { plantCases, type PlantCase } from './cases';
import { plantDocs, type PlantDoc, type PlantWorkspace } from './docs';

/**
 * The memory settings of a workspace assistant as a box ships it: the lean
 * budget (8 passages, 5 items, 10 facts) and 3 chat digests of the member's
 * own thread, which is what the Team responder carries. A run changes a value
 * with --memory-config.
 */
export const PLANT_MEMORY_CONFIG: Record<string, unknown> = {
  chunk_limit: 8,
  content_hit_limit: 5,
  fact_limit: 10,
  digest_limit: 3,
};

export type PlantWorld = {
  ownerId: string;
  agents: Record<PlantWorkspace, Agent>;
  /** Login ids by name: operator, buyer, and one for each follow-up case. */
  logins: Record<string, string>;
};

const WORKSPACE_NAMES: Record<PlantWorkspace, string> = {
  plant: 'Plant',
  contracts: 'Contracts',
};
const ASSISTANT_SLUG: Record<PlantWorkspace, string> = {
  plant: 'plant-assistant',
  contracts: 'contracts-assistant',
};
const emailOf = (login: string) => `${login}@plant.bench.invalid`;

/** The login a case asks as: a follow-up case has its own, so its chat
 *  thread and its digests are its own. */
export const loginOf = (c: PlantCase): string => (c.history ? `chat-${c.id}` : c.as);

/** Every login of the set, with the workspace it is a member of. */
function plantLogins(): Array<{ name: string; workspace: PlantWorkspace }> {
  return [
    { name: 'operator', workspace: 'plant' },
    { name: 'buyer', workspace: 'contracts' },
    ...plantCases()
      .filter((c) => c.history)
      .map((c) => ({ name: loginOf(c), workspace: 'plant' as const })),
  ];
}

const rowsOf = <T>(r: unknown): T[] => r as T[];

/** Put an item in a workspace: that workspace becomes its one home. */
async function homeIn(nodeId: string, wsId: string): Promise<void> {
  await withHeads([nodeId], 'update', async (tx) => {
    await tx.delete(itemGrants).where(eq(itemGrants.nodeId, nodeId));
    await tx.insert(itemGrants).values({ nodeId, workspaceId: wsId, isHome: true });
  });
}

/** A file as a brain holds it after a read: a `file` row with its text. */
async function createReadFile(
  ownerId: string,
  doc: PlantDoc,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const id = randomUUID();
  const data = { filename: doc.title, text: doc.body, ...extra };
  await withNodeInsertHeads(ownerId, [{ type: 'file', path: 'files' }], (tx) =>
    tx.insert(nodes).values({
      id,
      ownerId,
      type: 'file',
      title: doc.title,
      path: 'files',
      tags: ['bench-doc'],
      data,
    }),
  );
  return id;
}

async function createDoc(ownerId: string, doc: PlantDoc): Promise<string> {
  const tags = ['bench-doc'];
  if (doc.kind === 'note-item') {
    return (await createNote(ownerId, { title: doc.title, content: doc.body, tags })).id;
  }
  if (doc.kind === 'page-item') {
    return (await createPage(ownerId, { title: doc.title, doc: markdownToDoc(doc.body), tags })).id;
  }
  if (doc.kind === 'file-item') return createReadFile(ownerId, doc);
  const grid = doc.grid;
  if (!grid) throw new Error(`plant set: ${doc.key} has no rows`);
  const isNumber = (i: number) => grid.rows.every((r) => typeof r[i] === 'number');
  if (doc.kind === 'table-item') {
    const columns = grid.columns.map((name, i) => ({
      id: `c${i + 1}`,
      name,
      type: isNumber(i) ? ('number' as const) : ('text' as const),
    }));
    const rows = grid.rows.map((r, n) => ({
      id: `r${n + 1}`,
      cells: Object.fromEntries(r.map((v, i) => [columns[i]!.id, v])),
    }));
    const table = await createTable(ownerId, {
      title: doc.title,
      description: doc.body,
      data: { columns, rows },
      tags,
    });
    return table.id;
  }
  // A file with a file database: made-up bytes give the file its sha256,
  // and the database is built from the rows, as a reader's output is.
  const bytes = Buffer.from(`plant set file ${doc.key}`);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const id = await createReadFile(ownerId, doc, { sha256 });
  const built = await buildFileDatabase({
    fileId: id,
    ownerId,
    sha256,
    bytes,
    filename: doc.title,
    parsed: {
      kind: 'sheets',
      sheets: [
        {
          name: grid.name,
          columns: grid.columns.map((name, i) => ({
            name,
            type: isNumber(i) ? ('number' as const) : ('text' as const),
          })),
          rows: grid.rows,
        },
      ],
    },
  });
  if (built.status !== 'built')
    throw new Error(`plant set: the file database of ${doc.key} was not built (${built.status})`);
  return id;
}

/** The chat thread of each follow-up case, in its own login's thread. */
async function seedThreads(world: PlantWorld): Promise<void> {
  for (const c of plantCases()) {
    if (!c.history) continue;
    const loginId = world.logins[loginOf(c)]!;
    for (const [i, text] of c.history.entries()) {
      await recordTurn({
        ownerId: world.ownerId,
        agentId: world.agents.plant.id,
        direction: i % 2 === 0 ? 'inbound' : 'outbound',
        text,
        loginId,
      });
    }
  }
}

/** The world as the database holds it: read on a fresh brain and on a
 *  snapshot's copy alike, by name, so no id is carried between runs. */
async function readLogins(): Promise<Record<string, string>> {
  const names = plantLogins().map((l) => l.name);
  const rows = rowsOf<{ id: string; email: string }>(
    await db.execute(
      sql`select id::text as id, email from auth.users where email like '%@plant.bench.invalid'`,
    ),
  );
  const logins: Record<string, string> = {};
  for (const name of names) {
    const row = rows.find((r) => r.email === emailOf(name));
    if (!row) throw new Error(`plant set: no login ${name} in this database`);
    logins[name] = row.id;
  }
  return logins;
}

/**
 * Prove the world before any number is taken from it: every document is in
 * its workspace and every one has passages. A wrong world must stop the run,
 * never give a result.
 */
export async function checkWorld(
  ownerId: string,
): Promise<{ docs: number; chunks: number; copies: number }> {
  const docs = plantDocs();
  const rows = rowsOf<{ title: string; ws: string | null; chunks: number }>(
    await db.execute(sql`
      select n.title, w.name as ws,
             (select count(*)::int from content_chunks c where c.node_id = n.id) as chunks
        from nodes n
        left join item_grants g on g.node_id = n.id and g.is_home
        left join workspaces w on w.id = g.workspace_id
       where n.owner_id = ${ownerId} and n.tags @> ARRAY['bench-doc']::text[]`),
  );
  const problems: string[] = [];
  for (const d of docs) {
    const row = rows.find((r) => r.title === d.title);
    if (!row) problems.push(`${d.key}: no item`);
    else if (row.ws !== WORKSPACE_NAMES[d.workspace]) problems.push(`${d.key}: home is ${row.ws}`);
    else if (row.chunks === 0) problems.push(`${d.key}: no passages`);
  }
  if (problems.length) throw new Error(`plant set: the world is wrong: ${problems.join('; ')}`);
  const [copies] = rowsOf<{ n: number }>(
    await db.execute(sql`
      select coalesce(sum(n - 1), 0)::int as n from (
        select count(*) as n from content_chunks c join nodes x on x.id = c.node_id
         where x.owner_id = ${ownerId} group by md5(c.text) having count(*) > 1) g`),
  );
  return {
    docs: rows.length,
    chunks: rows.reduce((n, r) => n + r.chunks, 0),
    copies: copies?.n ?? 0,
  };
}

/** A fresh brain: seed, make every document, read each one. */
export async function buildWorld(o: {
  models: BenchModels;
  apiKey: string;
  memoryConfig: Record<string, unknown>;
  extractConcurrency: number;
  maxUsd: number;
}): Promise<{ world: PlantWorld; extracted: number; failed: number; stopped: boolean }> {
  const { ownerId } = await seedOwner(o.models, o.apiKey);
  // The summarizer of chat digests. It makes none when digest_limit is 0.
  await db.insert(aiWorkers).values({
    ownerId,
    slug: 'summarizer',
    name: 'Summarizer',
    kind: 'summarizer',
    provider: 'openrouter',
    model: o.models.extractor,
    params: {},
    isDefault: true,
  });
  const wsIds = {} as Record<PlantWorkspace, string>;
  const agents = {} as Record<PlantWorkspace, Agent>;
  for (const ws of ['plant', 'contracts'] as const) {
    const made = await seedAssistant(ownerId, WORKSPACE_NAMES[ws], {
      slug: ASSISTANT_SLUG[ws],
      name: `${WORKSPACE_NAMES[ws]} assistant`,
      model: o.models.answer,
      memoryConfig: o.memoryConfig,
    });
    agents[ws] = made.agent;
    wsIds[ws] = made.wsId;
  }
  for (const login of plantLogins())
    await seedMember(emailOf(login.name), WORKSPACE_NAMES[login.workspace]);
  const world: PlantWorld = { ownerId, agents, logins: await readLogins() };

  const ids: string[] = [];
  for (const doc of plantDocs()) {
    const id = await createDoc(ownerId, doc);
    await homeIn(id, wsIds[doc.workspace]);
    ids.push(id);
  }
  const ingested = await extractAll(ownerId, ids, o.extractConcurrency, o.maxUsd);
  await seedThreads(world);
  return { world, ...ingested };
}

/** A snapshot's copy: the same world, with this run's key, models and
 *  memory_config. */
export async function reuseWorld(o: {
  models: BenchModels;
  apiKey: string;
  memoryConfig: Record<string, unknown>;
}): Promise<PlantWorld> {
  const ownerId = await reuseOwner(o.apiKey);
  const agents = {} as Record<PlantWorkspace, Agent>;
  for (const ws of ['plant', 'contracts'] as const) {
    agents[ws] = await reuseAssistant(ownerId, ASSISTANT_SLUG[ws], o.models.answer, o.memoryConfig);
  }
  return { ownerId, agents, logins: await readLogins() };
}

/**
 * The chat digests, made by the brain's own summarizer. It decides: with a
 * digest_limit above 0 it summarizes each follow-up thread (one cheap call
 * for each batch of turns); with digest_limit 0 it makes none and calls no
 * model.
 */
export async function summarizeThreads(world: PlantWorld): Promise<void> {
  await summarizeAgentConversation(world.ownerId, world.agents.plant.id);
}
