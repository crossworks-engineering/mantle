/**
 * Shared workspaces, the receiving box's reader (docs/federation.md,
 * "Shared workspaces: a box is a user"). A user of a workspace that holds a
 * linked box (a workspace resource of kind `peer`, migration 0415) reads
 * what that box shares with this brain, live, over the link's MCP endpoint,
 * as the box login the other side bound us to. Nothing is copied here.
 *
 * Two checks, in this order:
 *  1. The caller's scope holds the peer: a `peer` resource row it may read
 *     (row security gives a login the resources of its own workspaces).
 *  2. The tool is a read on the lists below. Release 1 reads only; the
 *     source box's own Write switch still decides any write there.
 * Then the peer's row and token are read and the call is made on the
 * system pool by the reason `connector-call`, as a workspace connector's
 * remote call is: the peer's own credentials, no brain content.
 *
 * `ws` names one workspace of the source box: the box answers from that one
 * alone (its MCP's `?ws=`), so two shared workspaces never mix. A file's
 * bytes and a secret's value, which no MCP read carries, come by the box's
 * own routes (sharedFile, sharedSecretReveal), under the same first check.
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  asSystem,
  db,
  liveWorkspace,
  mantlePeers,
  workspaceResources,
  workspaces,
  type PeerAcceptedMap,
} from '@mantle/db';
import { currentWorkspaceScope } from '@mantle/db/viewer';
import { peerCallTarget } from '@mantle/content';
import { TimeoutError, UUID_RE, withTimeout } from '@mantle/std';
import { egressFetch } from '@mantle/std/egress';
import { log } from '@mantle/tracing';
import type { ToolHandlerResult } from './types';
import { CALL_TIMEOUT_MS, openPeerTarget, resultOutput } from './builtins-peer-mcp';
import { toolError } from './errors';

const logger = log('shared-read');

/** What a reader hears when the linked box cannot be reached. */
export const SHARED_UNREACHABLE =
  'The linked box did not answer. Try again later, or ask an Admin user to check the link in Settings > Peers.';

/** The source box's tools a shared read may call: its core reads, and the
 *  shared workspace's Bulletin (docs/bulletin.md) and knowledge base
 *  (docs/knowledge-base.md). */
export const SHARED_READ_TOOLS: readonly string[] = [
  'workspaces_list',
  'folder_list',
  'file_list',
  'file_get',
  'file_read',
  'page_list',
  'page_get',
  'note_list',
  'note_get',
  'app_list',
  'app_get',
  'present_list',
  'present_get',
  'table_get',
  'table_query',
  'draw_get',
  'formula_get',
  'formula_evaluate',
  'task_list',
  'task_get',
  'event_list',
  'event_get',
  'node_read',
  'read_section',
  'tree_folder_items',
  'search',
  'search_chunks',
  'bulletin_read',
  'kb_read',
];

/** The reads of another box's Recall maps: guidance for agents, so an agent
 *  gets a map only after an Admin user here accepted it (shared-recall.ts).
 *  A person reads one on the shared Recall screen. */
const SHARED_RECALL_TOOLS: readonly string[] = ['recall_open', 'recall_go'];

/** What a shared app reads its data with while a person previews it
 *  (app-adopt.ts readSharedAppData). Not on the lists: no agent and no other
 *  screen calls it here. */
const SHARED_APP_DATA_TOOL = 'app_data_query';

/** Whether a shared screen, a person's, may call `tool`. */
export function isSharedScreenTool(tool: string): boolean {
  return isSharedReadTool(tool) || SHARED_RECALL_TOOLS.includes(tool);
}

/** Whether an agent's `shared_read` may call `tool`. */
export function isSharedReadTool(tool: string): boolean {
  return SHARED_READ_TOOLS.includes(tool);
}

/** Whether the caller's scope holds the linked box `peerId`. Outside a
 *  workspace scope there is no caller to hold it: no. */
export async function scopeHoldsPeer(peerId: string): Promise<boolean> {
  if (!currentWorkspaceScope() || !UUID_RE.test(peerId)) return false;
  const res = await db.execute(sql`
    select 1 from workspace_resources
     where type = 'peer' and ref_id = ${peerId.toLowerCase()}
     limit 1`);
  return (res as unknown as unknown[]).length > 0;
}

/** The one exit: a linked box's own row (and token), which no scope reads,
 *  for a box the caller's scope was seen to hold. */
function peerSystem<T>(fn: () => Promise<T>): Promise<T> {
  return asSystem(fn, 'connector-call');
}

/** The linked box's row and token, for a scope that holds it. */
function targetOf(ownerId: string, peerId: string) {
  return peerSystem(() => peerCallTarget(ownerId, peerId));
}

/** A linked box a workspace of the caller holds: its name, its address (to
 *  open an item there), its Recall maps an Admin user accepted for the agents
 *  here, and the workspaces here that hold it. */
export type SharedBox = {
  id: string;
  name: string;
  url: string;
  maps: PeerAcceptedMap[];
  workspaces: { id: string; name: string }[];
};

/** The linked boxes the caller's scope holds, by name. `on`: only those whose
 *  link is on. Nothing is asked of a box here. */
export async function sharedBoxes(
  ownerId: string,
  opts: { on?: boolean } = {},
): Promise<SharedBox[]> {
  if (!currentWorkspaceScope()) return [];
  const held = await db
    .select({ peer: workspaceResources.refId, id: workspaces.id, name: workspaces.name })
    .from(workspaceResources)
    .innerJoin(workspaces, eq(workspaces.id, workspaceResources.workspaceId))
    .where(and(eq(workspaceResources.type, 'peer'), liveWorkspace()))
    .orderBy(asc(workspaces.name));
  if (held.length === 0) return [];
  const peers = await peerSystem(() =>
    db
      .select({
        id: mantlePeers.id,
        name: mantlePeers.displayName,
        url: mantlePeers.baseUrl,
        maps: mantlePeers.acceptedMaps,
      })
      .from(mantlePeers)
      .where(
        and(
          eq(mantlePeers.ownerId, ownerId),
          inArray(mantlePeers.id, [...new Set(held.map((h) => h.peer))]),
          ...(opts.on ? [eq(mantlePeers.enabled, true), eq(mantlePeers.status, 'active')] : []),
        ),
      ),
  );
  return peers
    .map((p) => ({
      ...p,
      workspaces: held.filter((h) => h.peer === p.id).map(({ id, name }) => ({ id, name })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The most text one shared read hands a screen (a folder tree, a long
 *  page). A model's tool reads under the lower cap of resultOutput. */
export const SHARED_SCREEN_CAP = 16 * 1024 * 1024;

/** Read `tool` on the linked box `peerId` with `args`, for a user of a
 *  workspace that holds it. `ws`: from that one workspace of the box.
 *  `waitMs`: a box that has not answered by then did not answer. The result
 *  is the other box's content: untrusted. */
export async function sharedRead(
  ownerId: string,
  peerId: string,
  tool: string,
  args: Record<string, unknown>,
  opts: { ws?: string; cap?: number; waitMs?: number } = {},
): Promise<ToolHandlerResult> {
  const read = readNow(ownerId, peerId, tool, args, opts);
  if (opts.waitMs === undefined) return read;
  return withTimeout(read, opts.waitMs, 'shared read').catch((err: unknown) => {
    if (err instanceof TimeoutError) return { ok: false, error: SHARED_UNREACHABLE };
    throw err;
  });
}

/** The read itself. */
async function readNow(
  ownerId: string,
  peerId: string,
  tool: string,
  args: Record<string, unknown>,
  opts: { ws?: string; cap?: number; waitMs?: number },
): Promise<ToolHandlerResult> {
  const id = peerId.toLowerCase();
  if (!isSharedScreenTool(tool) && tool !== SHARED_APP_DATA_TOOL) {
    return { ok: false, error: `${tool || 'tool'}: not a shared read.` };
  }
  if (!(await scopeHoldsPeer(id))) {
    return { ok: false, error: 'No workspace of yours holds this linked box.' };
  }
  const s = await openPeerTarget(ownerId, await targetOf(ownerId, id), {
    ws: opts.ws,
    waitMs: opts.waitMs,
  });
  if ('error' in s) {
    // The transport's own words may carry the box's reply: logged, not shown.
    logger.warn('shared read: could not open the linked box', s.error.slice(0, 500));
    return { ok: false, error: SHARED_UNREACHABLE };
  }
  try {
    const res = await s.client.callTool(
      { name: tool, arguments: args },
      { timeout: opts.waitMs ?? CALL_TIMEOUT_MS },
    );
    return resultOutput(res, opts.cap);
  } catch (err) {
    // A failed reply carries the box's own words: cut, as resultOutput does.
    const failed = toolError(err, 'shared_read', `${s.peerName}: `);
    return failed.ok ? failed : { ...failed, error: failed.error.slice(0, 500) };
  } finally {
    await s.close();
  }
}

/** What of a shared file is asked: the file, its thumbnail or its view copy;
 *  or, of a shared app, its header picture or the picture of the app. */
export const SHARED_FILE_PARTS = ['raw', 'thumb', 'view', 'cover', 'preview'] as const;
export type SharedFilePart = (typeof SHARED_FILE_PARTS)[number];

/**
 * A shared file's bytes, streamed from the linked box `peerId` (its GET
 * /api/federation/files/:id, as the box login the other side bound us to):
 * the box's own answer, or null when no workspace of the caller holds the
 * box, or it did not answer. The body is the other box's and is passed on,
 * never kept; the caller names the headers it sends with it. `task`: the file
 * is on that shared task.
 */
export async function sharedFile(
  ownerId: string,
  peerId: string,
  fileId: string,
  part: SharedFilePart,
  opts: { ws?: string; task?: string; signal?: AbortSignal; method?: 'GET' | 'HEAD' } = {},
): Promise<Response | null> {
  const query = { [part]: '1', ws: opts.ws, task: opts.task };
  return askBox(ownerId, peerId, `files/${encodeURIComponent(fileId)}`, query, {
    method: opts.method ?? 'GET',
    signal: opts.signal,
  });
}

/** What a box may answer to a reveal: a .env file fits many times over. */
const SECRET_ANSWER_MAX_BYTES = 1024 * 1024;

/**
 * Ask the linked box `peerId` to reveal one of its secrets to a person here
 * (its POST /api/federation/secrets/:id/reveal; docs/federation.md, "Secrets
 * of a shared workspace"): the box's own answer, or null as in sharedFile. It
 * logs who asked (`by`) before it answers. Only the reveal route calls this:
 * no tool does, and the value is passed on, never kept.
 */
export async function sharedSecretReveal(
  ownerId: string,
  peerId: string,
  secretId: string,
  opts: { ws?: string; by: string },
): Promise<Response | null> {
  const path = `secrets/${encodeURIComponent(secretId)}/reveal`;
  return askBox(
    ownerId,
    peerId,
    path,
    { ws: opts.ws },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ by: opts.by }),
      timeoutMs: CALL_TIMEOUT_MS,
      maxBytes: SECRET_ANSWER_MAX_BYTES,
    },
  );
}

/** One call of the linked box's /api/federation/`path`, with this box's token
 *  for it. Null when no workspace of the caller holds the box, or it did not
 *  answer. */
async function askBox(
  ownerId: string,
  peerId: string,
  path: string,
  query: Record<string, string | undefined>,
  {
    timeoutMs,
    maxBytes,
    ...init
  }: Omit<RequestInit, 'headers'> & {
    headers?: Record<string, string>;
    timeoutMs?: number;
    maxBytes?: number;
  },
): Promise<Response | null> {
  const id = peerId.toLowerCase();
  if (!(await scopeHoldsPeer(id))) return null;
  const target = await targetOf(ownerId, id);
  if ('error' in target) return null;
  const url = new URL(`${target.peer.baseUrl}/api/federation/${path}`);
  for (const [key, value] of Object.entries(query)) if (value) url.searchParams.set(key, value);
  try {
    return await egressFetch(
      url,
      { ...init, headers: { ...init.headers, Authorization: `Bearer ${target.token}` } },
      // The box itself answers: a redirect could send this box to an address
      // of the other side's choosing.
      { allowLan: true, redirect: 'error', timeoutMs, maxBytes },
    );
  } catch (err) {
    logger.warn('shared workspace: the linked box did not answer', err);
    return null;
  }
}
