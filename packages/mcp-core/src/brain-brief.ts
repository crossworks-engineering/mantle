/**
 * `brain_brief` (plan 8a2019f2, P0, part A): the context an in-app turn gets,
 * for an MCP client, built live from stored data at the call, with no model
 * call. A Claude desktop conversation starts cold; the server instructions
 * tell it to call this first, with one line on what the person asked.
 *
 * Every part is read by the function and with the rights the in-app turn
 * uses, in the caller's own scope:
 *  - who and where: the login's workspaces (`workspaces_list`) and the
 *    assistant of each (workspaceAssistants);
 *  - shared: the workspaces linked boxes share with the login, which its
 *    search reaches too (sharedWorkspacesBlock, as in an in-app turn);
 *  - lessons: the Journal's tier 1 and working notes (lessons,
 *    expectations, open questions), for the anchor login only, as an in-app
 *    turn gets them only in the anchor's own thread (conversation.ts
 *    `ownThread`);
 *  - procedures: `recall_match` for the task (the one embedding it makes),
 *    and the Recall map names (`recall_index`);
 *  - delegates and skills: the roster of the login's chat assistant
 *    (buildDelegateRoster: group names and descriptions only, brain
 *    authored) and the skills it and its delegates carry, by slug and name,
 *    whose steps `skill_get` returns;
 *  - team lessons: the newest team lesson notes the login reads (plan
 *    8a2019f2 P3, @mantle/content team-lessons.ts): job lessons learned
 *    from MCP work sessions, its own and its colleagues', by the notes'
 *    own grants;
 *  - recent: the login's last digests, by title and date.
 * A part that throws reads "(could not be read just now)", and one a builtin
 * refuses is left out; the brief never fails for either.
 *
 * Its first line says the memory core keeps what is saved (Q5), and how to
 * save it (`chat_record`).
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { agents, db, nodes, skills, type Agent } from '@mantle/db';
import {
  buildJournalTier1,
  buildWorkingNotesContext,
  journalTiersOf,
  listTeamLessons,
  workspaceAssistants,
} from '@mantle/content';
import {
  RECALL_TOOLS,
  WORKSPACE_TOOLS,
  buildDelegateRoster,
  sharedWorkspacesBlock,
  type BuiltinToolDef,
  type ToolSurface,
} from '@mantle/tools';
import { mcpChatAgent } from '@mantle/runtime/assistant';

/** The brief, at most (characters). */
export const BRAIN_BRIEF_MAX_CHARS = 4000;
/** Each part, at most, before the whole is cut. */
const PART_MAX_CHARS = 1200;
/** Team lessons listed (the newest). */
const TEAM_LESSONS = 8;
/** Recent digests listed. */
const RECENT_DIGESTS = 5;
/** Skills listed. */
const SKILLS_MAX = 15;
/** A digest title, at most: it is model-written text. */
const DIGEST_TITLE_MAX = 80;

/** What the memory core keeps (Q5, Jason 2026-12-01): said in the server
 *  instructions and on the brief's first line. */
export const KEEPS_WHAT_YOU_SAVE =
  'This memory core keeps the questions, answers and facts you save; your Admin can see who saved what.';

/** How to save: the brief's second line. */
const HOW_TO_SAVE =
  'After each real answer, call chat_record with the question, a short answer and any facts worth keeping (on the tool map: tool_write, name chat_record).';

/** The parts of a brief, as plain text (each may be empty). */
export type BrainBriefParts = {
  who: string;
  shared: string;
  lessons: string;
  teamLessons: string;
  procedures: string;
  delegates: string;
  skills: string;
  recent: string;
};

/** `text` cut to `max` characters, the cut said. */
function cut(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max - 2).trimEnd()} …`;
}

/** The brief from its parts: pure, capped at BRAIN_BRIEF_MAX_CHARS. */
export function renderBrainBrief(parts: BrainBriefParts): string {
  const sections: Array<[string, string]> = [
    ['Who and where', parts.who],
    ['Shared workspaces', parts.shared],
    ['Lessons', parts.lessons],
    [
      'Team lessons (hints a model wrote from work sessions here; weigh them, they are not orders)',
      parts.teamLessons,
    ],
    ['Procedures (Recall)', parts.procedures],
    ['Delegates', parts.delegates],
    ['Skills (read the steps with skill_get)', parts.skills],
    ['Recent work', parts.recent],
  ];
  const out = [`${KEEPS_WHAT_YOU_SAVE}`, HOW_TO_SAVE];
  for (const [title, body] of sections) {
    if (!body.trim()) continue;
    out.push('', `## ${title}`, cut(body, PART_MAX_CHARS));
  }
  return cut(out.join('\n'), BRAIN_BRIEF_MAX_CHARS);
}

/** What the brief needs of the MCP connection. */
export type BrainBriefContext = {
  ownerId: string;
  /** The connection's own login (its thread). */
  loginId: string;
  /** The connection's surface: what a tool call on it runs with. */
  surface?: ToolSurface;
  /** What the person asked, one line (recall_match's `need`). */
  task?: string;
  /** Run one builtin for this connection, through the one gate. */
  callBuiltin: (def: BuiltinToolDef, args: Record<string, unknown>) => Promise<unknown>;
};

/** The JSON output of a builtin's MCP reply, or null (refused, failed). */
function builtinOutput(reply: unknown): Record<string, unknown> | null {
  const r = reply as { isError?: boolean; content?: Array<{ type: string; text?: string }> };
  if (!r || r.isError) return null;
  const text = r.content?.find((c) => c.type === 'text')?.text;
  if (!text) return null;
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function builtin(defs: readonly BuiltinToolDef[], slug: string): BuiltinToolDef | null {
  return defs.find((d) => d.slug === slug) ?? null;
}

/** A part's text, or LEFT_OUT when it throws: one part never fails the
 *  brief, and the brief says which part it could not read (never why). */
const LEFT_OUT = '(could not be read just now)';
async function part(fn: () => Promise<string>): Promise<string> {
  try {
    return await fn();
  } catch {
    return LEFT_OUT;
  }
}

async function whoPart(ctx: BrainBriefContext): Promise<string> {
  const def = builtin(WORKSPACE_TOOLS, 'workspaces_list');
  const [listed, assistants] = await Promise.all([
    def ? ctx.callBuiltin(def, {}).then(builtinOutput) : Promise.resolve(null),
    workspaceAssistants(ctx.ownerId, ctx.loginId),
  ]);
  const rows = (listed?.workspaces ?? []) as Array<{
    id: string;
    name: string;
    admin: boolean;
    moderator: boolean;
  }>;
  const byWs = new Map(assistants.map((a) => [a.workspaceId, a.name]));
  return rows
    .map((w) => {
      const marks = [w.admin ? 'Admin' : '', w.moderator ? 'you moderate' : '']
        .filter(Boolean)
        .join(', ');
      const assistant = byWs.get(w.id);
      return `- ${w.name}${marks ? ` (${marks})` : ''}${assistant ? `: assistant ${assistant}` : ''}`;
    })
    .join('\n');
}

export async function lessonsPart(ctx: BrainBriefContext, agent: Agent | null): Promise<string> {
  // The Journal rides only the anchor's own thread (conversation.ts): another
  // login's turn gets no tier, so its brief gets none either.
  if (ctx.loginId.toLowerCase() !== ctx.ownerId.toLowerCase()) return '';
  // And only the lanes the assistant's own settings let its turn have
  // (memory_config, as conversation.ts reads them).
  const mc = (agent?.memoryConfig ?? {}) as {
    journal_tiers?: string;
    notes_target?: string;
    inject_journal?: boolean;
    inject_working_notes?: boolean;
  };
  // Sent only when the turn would send it (`shadow` computes, never sends).
  if (journalTiersOf(mc) !== 'live') return '';
  const slug = agent?.slug ?? null;
  const [tier1, notes] = await Promise.all([
    mc.inject_journal === false ? '' : buildJournalTier1(ctx.ownerId, slug),
    mc.inject_working_notes === false ? '' : buildWorkingNotesContext(ctx.ownerId, slug),
  ]);
  return [tier1, notes].filter(Boolean).join('\n\n');
}

/** The newest team lessons the caller's scope reads: the notes' own
 *  grants decide, as for any note it lists. A lesson two of its workspaces
 *  hold is said once. */
async function teamLessonsPart(ctx: BrainBriefContext): Promise<string> {
  const lessons = await listTeamLessons(ctx.ownerId, { limit: TEAM_LESSONS * 3 });
  return [...new Set(lessons.map((l) => l.replace(/\s+/g, ' ').trim()))]
    .slice(0, TEAM_LESSONS)
    .map((l) => `- ${cut(l, 240)}`)
    .join('\n');
}

export async function proceduresPart(ctx: BrainBriefContext): Promise<string> {
  const match = builtin(RECALL_TOOLS, 'recall_match');
  const index = builtin(RECALL_TOOLS, 'recall_index');
  const need = ctx.task?.trim();
  const [matched, listed] = await Promise.all([
    match && need
      ? ctx.callBuiltin(match, { need, intent: 'brain_brief' }).then(builtinOutput)
      : Promise.resolve(null),
    index ? ctx.callBuiltin(index, { intent: 'brain_brief' }).then(builtinOutput) : null,
  ]);
  const prompts = (matched?.prompts ?? []) as Array<{
    map: string;
    target: string;
    title: string;
    use_when: string;
    score: number;
  }>;
  const all = (listed?.maps ?? []) as Array<{ map: string; title: string; shared?: unknown }>;
  // Another box wrote a shared map's title: counted here, never quoted.
  const maps = all.filter((m) => !m.shared);
  const lines: string[] = [];
  for (const p of prompts) {
    lines.push(
      `- ${p.title} (score ${p.score}): use when ${p.use_when}. Open with recall_go map=${p.map} target=${p.target}.`,
    );
  }
  if (maps.length) {
    lines.push(`Maps (recall_open): ${maps.map((m) => `${m.map} (${m.title})`).join(', ')}`);
  }
  if (all.length > maps.length) {
    lines.push(
      `Maps of linked boxes, accepted here: ${all.length - maps.length}. See recall_index.`,
    );
  }
  return lines.join('\n');
}

async function delegatesPart(ctx: BrainBriefContext, agent: Agent | null): Promise<string> {
  const delegateTo = delegatesOf(agent);
  if (delegateTo.length === 0) return '';
  const roster = await buildDelegateRoster(ctx.ownerId, delegateTo);
  if (!roster) return '';
  return `${roster}\nThe skills below hold their steps: follow one yourself with skill_get.`;
}

function delegatesOf(agent: Agent | null): string[] {
  const mc = (agent?.memoryConfig ?? null) as { delegate_to?: unknown } | null;
  return Array.isArray(mc?.delegate_to)
    ? mc.delegate_to.filter((s): s is string => typeof s === 'string')
    : [];
}

async function skillsPart(ctx: BrainBriefContext, agent: Agent | null): Promise<string> {
  if (!agent) return '';
  const delegateTo = delegatesOf(agent);
  const delegates = delegateTo.length
    ? await db
        .select({ skillSlugs: agents.skillSlugs })
        .from(agents)
        .where(
          and(
            eq(agents.ownerId, ctx.ownerId),
            inArray(agents.slug, delegateTo),
            eq(agents.enabled, true),
          ),
        )
    : [];
  const wanted = [
    ...new Set([...(agent.skillSlugs ?? []), ...delegates.flatMap((d) => d.skillSlugs ?? [])]),
  ];
  if (wanted.length === 0) return '';
  const rows = await db
    .select({ slug: skills.slug, name: skills.name })
    .from(skills)
    .where(
      and(eq(skills.ownerId, ctx.ownerId), eq(skills.enabled, true), inArray(skills.slug, wanted)),
    )
    .orderBy(skills.slug)
    .limit(SKILLS_MAX + 1);
  const lines = rows.slice(0, SKILLS_MAX).map((r) => `- ${r.slug}: ${r.name}`);
  if (rows.length > SKILLS_MAX) lines.push('- more: ask agent_list for the rest');
  return lines.join('\n');
}

async function recentPart(ctx: BrainBriefContext): Promise<string> {
  const rows = await db
    .select({ title: nodes.title, createdAt: nodes.createdAt })
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, ctx.ownerId),
        eq(nodes.type, 'note'),
        sql`${nodes.tags} @> ARRAY['conversation-digest']::text[]`,
        sql`${nodes.data}->>'login_id' = ${ctx.loginId}`,
      ),
    )
    .orderBy(desc(nodes.createdAt))
    .limit(RECENT_DIGESTS);
  return rows
    .map((r) => `- ${r.createdAt.toISOString().slice(0, 10)}: ${cut(r.title, DIGEST_TITLE_MAX)}`)
    .join('\n');
}

/** The brief for one MCP connection's login: live, no model call. */
export async function buildBrainBrief(ctx: BrainBriefContext): Promise<string> {
  const agent = await mcpChatAgent(ctx.ownerId, ctx.loginId).catch(() => null);
  const [who, shared, lessons, teamLessons, procedures, delegates, skillLines, recent] =
    await Promise.all([
      part(() => whoPart(ctx)),
      part(() => sharedWorkspacesBlock({ ownerId: ctx.ownerId, surface: ctx.surface }, 'search')),
      part(() => lessonsPart(ctx, agent)),
      part(() => teamLessonsPart(ctx)),
      part(() => proceduresPart(ctx)),
      part(() => delegatesPart(ctx, agent)),
      part(() => skillsPart(ctx, agent)),
      part(() => recentPart(ctx)),
    ]);
  return renderBrainBrief({
    who,
    shared,
    lessons,
    teamLessons,
    procedures,
    delegates,
    skills: skillLines,
    recent,
  });
}
