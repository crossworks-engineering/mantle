/**
 * Team lessons (plan 8a2019f2, P3; Jason 2026-12-20: the simple form). A
 * team lesson is one sentence on how to do a kind of work on this memory
 * core, learned from a login's MCP work session, with no names and no
 * numbers. It is a plain note tagged `team-lesson`, homed in a workspace:
 * the workspace's users read it, its Moderators edit or delete it, search
 * and the workspace's assistant find it, and `brain_brief` lists the newest.
 * No new table, right or screen: the note's own grants are the whole rule.
 *
 * Where a lesson may go (plan part E, Q4 = A): a workspace the session's
 * login is a user of, when every item the session touched is readable by
 * that workspace's users. That is what a member may read by hand. One note
 * per workspace, so each workspace's Moderators own their copy.
 */
import { sql } from 'drizzle-orm';
import { db, heldBySql, liveWorkspaceSql, withCreateHome } from '@mantle/db';
import { createNote, listNotes } from './notes';

/** The tag of a team lesson note. */
export const TEAM_LESSON_TAG = 'team-lesson';
/** A lesson, at most (characters). */
export const TEAM_LESSON_MAX_CHARS = 240;
/** Lessons one session may add to a workspace. */
export const TEAM_LESSONS_PER_SESSION = 3;
/** The lessons of a workspace a new one is compared with (newest first). */
const KNOWN_LESSONS = 200;
/** Two lessons this alike (token Jaccard) are one lesson. */
const SAME_LESSON = 0.6;

/** Notes a login saved as its own memory: a `chat_record` facts note and a
 *  session or chat digest. They are what the lesson is made from, not an
 *  item a workspace must read, so they never hold a lesson back. */
const OWN_MEMORY_TAGS = ['learned', 'conversation-digest'];

/**
 * The workspaces that may get a lesson from a session of `loginId` that
 * touched `itemIds`: the live workspaces the login is a user of, where no
 * touched item is out of the users' reach. An item is out of reach when it
 * is not granted to the workspace, or is one login's own row. An id that
 * names no item (an agent, a block) is not an item. With no items: every
 * workspace of the login. Run as system work (the caller names the login).
 */
export async function teamLessonWorkspaces(
  ownerId: string,
  loginId: string,
  itemIds: readonly string[],
): Promise<string[]> {
  const ids = `{${[...new Set(itemIds)].join(',')}}`;
  const tags = `{${OWN_MEMORY_TAGS.join(',')}}`;
  const rows = (await db.execute(sql`
    select w.id::text as id
      from workspaces w
      join workspace_users wu on wu.workspace_id = w.id and wu.login_id = ${loginId}::uuid
     where w.owner_id = ${ownerId}::uuid
       and ${liveWorkspaceSql('w')}
       and not exists (
         select 1 from nodes n
          where n.id = any(${ids}::uuid[])
            and not (n.type = 'note' and n.tags && ${tags}::text[])
            and (n.login_id is not null or not ${heldBySql('n', sql`w.id`)}))
     order by w.created_at, w.id`)) as unknown as { id: string }[];
  return rows.map((r) => r.id);
}

function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2),
  );
}

function alike(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  return both / (a.size + b.size - both);
}

/**
 * The lessons fit to keep, from a model's list: each one line, cut to
 * TEAM_LESSON_MAX_CHARS, at most TEAM_LESSONS_PER_SESSION. A lesson with a
 * digit is dropped: lessons carry no numbers (Journal v3 decision 1), and a
 * digit is the one part of that rule code can check. Pure.
 */
export function cleanTeamLessons(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const line = item.replace(/\s+/g, ' ').trim();
    if (line.length < 20 || /\d/.test(line)) continue;
    out.push(line.slice(0, TEAM_LESSON_MAX_CHARS));
    if (out.length >= TEAM_LESSONS_PER_SESSION) break;
  }
  return out;
}

/** `incoming` less each lesson that repeats one of `known`, or one kept
 *  before it. Pure. */
export function newTeamLessons(known: readonly string[], incoming: readonly string[]): string[] {
  const seen = known.map(tokens);
  const out: string[] = [];
  for (const lesson of incoming) {
    const t = tokens(lesson);
    if (seen.some((s) => alike(t, s) >= SAME_LESSON)) continue;
    seen.push(t);
    out.push(lesson);
  }
  return out;
}

/** The newest lessons the current scope reads (its row rules): the text of
 *  each. With `workspaceId` (a checked id), that workspace's only. */
export async function listTeamLessons(
  ownerId: string,
  opts: { limit: number; workspaceId?: string },
): Promise<string[]> {
  const rows = await listNotes(ownerId, {
    tag: TEAM_LESSON_TAG,
    limit: opts.limit,
    ...(opts.workspaceId ? { ws: opts.workspaceId } : {}),
  });
  return rows.map((r) => r.content.trim() || r.title).filter(Boolean);
}

/**
 * Write `lessons` into each of `workspaceIds` as notes homed there, less
 * what that workspace already holds. Returns how many notes were made.
 * System work: the caller picked the workspaces with teamLessonWorkspaces.
 */
export async function writeTeamLessons(
  ownerId: string,
  o: { workspaceIds: readonly string[]; lessons: readonly string[]; sessionId: string },
): Promise<number> {
  let made = 0;
  for (const workspaceId of o.workspaceIds) {
    const known = await listTeamLessons(ownerId, { limit: KNOWN_LESSONS, workspaceId });
    for (const lesson of newTeamLessons(known, o.lessons)) {
      await withCreateHome({ createWs: workspaceId, privateWs: null }, () =>
        createNote(ownerId, {
          title: lesson.slice(0, 120),
          content: lesson,
          tags: [TEAM_LESSON_TAG],
          data: { kind: 'team_lesson', source: { via: 'mcp_session', session_id: o.sessionId } },
        }),
      );
      made += 1;
    }
  }
  return made;
}
