/**
 * How much people use this box: the `usage` part of the box status
 * (lib/box-status.ts collects it beside the logins and the spend). One
 * statement over what the box already records. No table, no tracking code.
 *
 * A person is an enabled login. A person is active by a strong sign only,
 * an act no program does in their name:
 *  - they signed in (auth.users.last_login_at);
 *  - a chat turn they sent on any channel: a `responder_turn` trace over an
 *    assistant message, a workspace turn or a Telegram message;
 *  - a call from their own connector (mcp_calls over OAuth or stdio): the
 *    whole use of a team that works from a desktop assistant, so it weighs
 *    the same as a chat turn;
 *  - an item they opened (item_marks.opened_at), by the item's type;
 *  - an app they opened (app_access_log `auth`: the app's frame load, or
 *    the app's own item mark).
 *
 * What does not count, though its rows carry a login:
 *  - an open client (login_presence): an app left open beats all day with
 *    no one at it, and a box that is not used would read as used;
 *  - what the system does: a heartbeat, a run or a run's own turn, an app
 *    timer, an extract or a summary over a person's item (traces.login_id
 *    says whose list a row is on, not who acted), so a trace is read by its
 *    kind and subject, never by its login alone;
 *  - what an open app does by itself (app_access_log `tool` and `db`: an
 *    app may poll);
 *  - a call by an API key or a linked brain (programs).
 *
 * Counts and one of three words leave: never who, and no time of day.
 * Every caller runs on the system pool (the settings area's route, the
 * box_status tool's areaSystem, the Control Center's signed call), so the
 * counts are the whole box's, never one login's own rows.
 */
import { sql } from 'drizzle-orm';
import { db } from '@mantle/db';
import { BOX_USAGE_AREAS, type BoxUsage } from '@mantle/client-types';
import { usageState } from './box-usage-state';

const DAY_MS = 86_400_000;

/** What the statement answers: counts, and two times in epoch seconds. */
export type UsageCounts = {
  total: number;
  a1: number;
  a7: number;
  a30: number;
  m_total: number;
  m7: number;
  m30: number;
  /** The newest sign of any person, and of a login that is no Admin user. */
  last_all: number | null;
  last_members: number | null;
  turns0: number;
  turns1: number;
  sessions0: number;
  sessions1: number;
  added0: number;
  added1: number;
  apps0: number;
  apps1: number;
  opened7: number;
  /** People per area in 30 days, as JSON text. */
  areas: string;
};

/**
 * The `usage` part from the counts. Pure. The state and the days since read
 * one group: the logins that are not Admin users when the box has any, else
 * every login (box-usage-state.ts).
 */
export function usageFromCounts(r: UsageCounts, now: Date): BoxUsage {
  const counted =
    r.m_total > 0
      ? { total: r.m_total, active7d: r.m7, active30d: r.m30, last: r.last_members }
      : { total: r.total, active7d: r.a7, active30d: r.a30, last: r.last_all };
  const daysSinceActive =
    counted.last === null
      ? null
      : Math.max(0, Math.floor((now.getTime() - Number(counted.last) * 1000) / DAY_MS));
  const byArea = JSON.parse(r.areas) as Record<string, unknown>;
  const areaCount = (k: string) => (typeof byArea[k] === 'number' ? (byArea[k] as number) : 0);
  return {
    state: usageState({
      total: counted.total,
      active7d: counted.active7d,
      active30d: counted.active30d,
      daysSinceActive,
    }),
    daysSinceActive,
    people: { total: r.total, active1d: r.a1, active7d: r.a7, active30d: r.a30 },
    members: { total: r.m_total, active7d: r.m7, active30d: r.m30 },
    week: {
      turns: [r.turns0, r.turns1],
      connectorSessions: [r.sessions0, r.sessions1],
      itemsAdded: [r.added0, r.added1],
      appsOpened: [r.apps0, r.apps1],
    },
    itemsOpened7d: r.opened7,
    areas30d: Object.fromEntries(
      BOX_USAGE_AREAS.map((k) => [k, areaCount(k)]),
    ) as BoxUsage['areas30d'],
  };
}

/** One collection. `now` is for tests. */
export async function collectUsage(ownerId: string, now: Date = new Date()): Promise<BoxUsage> {
  const t = sql`${now.toISOString()}::timestamptz`;
  const d1 = sql`${t} - interval '1 day'`;
  const d7 = sql`${t} - interval '7 days'`;
  const d14 = sql`${t} - interval '14 days'`;
  const d30 = sql`${t} - interval '30 days'`;
  const rows = (await db.execute(sql`
    with people as materialized (
      select u."id", "public"."mantle_login_role"(u."id") = 'admin' as admin, u."last_login_at"
        from "auth"."users" u
       where u."disabled_at" is null
    ),
    -- A chat turn a person sent: one per message (a retry opens a second
    -- trace over the same message). A run's own turn (subject 'run') is the
    -- system's.
    turns as materialized (
      select t."login_id" as login, min(t."started_at") as at
        from "public"."traces" t
       where t."owner_id" = ${ownerId}::uuid and t."kind" = 'responder_turn'
         and t."started_at" >= ${d30} and t."started_at" <= ${t}
         and t."subject_kind" in ('assistant_message', 'team_turn', 'telegram_message')
         and t."login_id" in (select "id" from people)
       group by t."login_id", t."subject_id"
    ),
    -- A call from a person's own connector, with its work session (a
    -- login's calls less than 30 minutes apart). A key or a linked brain is
    -- a program.
    calls as materialized (
      select c."login_id" as login, c."created_at" as at, c."session_id" as session
        from "public"."mcp_calls" c
       where c."created_at" >= ${d30} and c."created_at" <= ${t}
         and c."via" in ('oauth', 'stdio')
         and c."login_id" in (select "id" from people)
    ),
    -- An app a person opened: the frame load of a login that is no Admin
    -- user (an Admin user's open is an opened item, below). What the open
    -- app then does ('tool', 'db') can be its own polling, and a timer's
    -- rows carry its maker's login.
    app_opens as materialized (
      select a."actor_id" as login, a."created_at" as at
        from "public"."app_access_log" a
       where a."created_at" >= ${d30} and a."created_at" <= ${t} and a."kind" = 'auth'
         and a."detail" ->> 'via' = 'member'
         and a."actor_id" in (select "id" from people)
    ),
    opens as materialized (
      select m."actor_id" as login, m."opened_at" as at,
             case n."type"::text
               when 'file' then 'files' when 'page' then 'pages' when 'note' then 'notes'
               when 'table' then 'tables' when 'present' then 'present' when 'draw' then 'draw'
               when 'app' then 'apps' when 'task' then 'tasks' when 'recall' then 'recall'
             end as area
        from "public"."item_marks" m
        join "public"."nodes" n on n."id" = m."node_id"
       where m."opened_at" >= ${d30} and m."opened_at" <= ${t}
         and m."actor_id" in (select "id" from people)
    ),
    -- An item made or sent in through the interface or the HTTP API (so a
    -- key's too): the create and upload sources by name. An agent's tool
    -- (but for an app it imports from a package), the extractor and an
    -- archive's children have other sources.
    added as materialized (
      select t."started_at" as at
        from "public"."traces" t
       where t."owner_id" = ${ownerId}::uuid and t."kind" = 'content_ingest'
         and t."started_at" >= ${d14} and t."started_at" <= ${t}
         and t."data" ->> 'source' in (
               'file_upload', 'file_create', 'note_create', 'page_create', 'table_create',
               'draw_create', 'journal_create', 'contact_create', 'screenshot',
               'assistant_upload', 'telegram_upload')
         and t."login_id" in (select "id" from people)
    ),
    -- The newest sign of each person, by area where it has one. Beyond 30
    -- days the sign is a sign-in or an opened item. No row dated after now
    -- is read (a clock that was ahead), here or above.
    sign as (
      select login, 'chat' as area, max(at) as last from turns group by login
      union all select login, 'connector', max(at) from calls group by login
      union all select login, 'apps', max(at) from app_opens group by login
      union all select login, area, max(at) from opens group by login, area
      union all
      select p."id", null, p."last_login_at" from people p where p."last_login_at" <= ${t}
      union all
      select p."id", null,
             (select max(m."opened_at") from "public"."item_marks" m
               where m."actor_id" = p."id" and m."opened_at" <= ${t})
        from people p
    ),
    per as (
      select p."id", p.admin, max(s.last) as last
        from people p left join sign s on s.login = p."id"
       group by p."id", p.admin
    )
    select
      count(*)::int as total,
      count(*) filter (where per.last >= ${d1})::int as a1,
      count(*) filter (where per.last >= ${d7})::int as a7,
      count(*) filter (where per.last >= ${d30})::int as a30,
      count(*) filter (where not per.admin)::int as m_total,
      count(*) filter (where not per.admin and per.last >= ${d7})::int as m7,
      count(*) filter (where not per.admin and per.last >= ${d30})::int as m30,
      extract(epoch from max(per.last))::float8 as last_all,
      extract(epoch from max(per.last) filter (where not per.admin))::float8 as last_members,
      -- Each set of acts: the last 7 days, and the 7 days before.
      (select count(*) filter (where x.at >= ${d7})::int from turns x) as turns0,
      (select count(*) filter (where x.at < ${d7} and x.at >= ${d14})::int from turns x) as turns1,
      (select count(distinct x.session) filter (where x.at >= ${d7})::int from calls x)
        as sessions0,
      (select count(distinct x.session) filter (where x.at < ${d7} and x.at >= ${d14})::int
         from calls x) as sessions1,
      (select count(*) filter (where x.at >= ${d7})::int from added x) as added0,
      (select count(*) filter (where x.at < ${d7} and x.at >= ${d14})::int from added x) as added1,
      (select count(*) filter (where x.at >= ${d7})::int from app_opens x) as apps0,
      (select count(*) filter (where x.at < ${d7} and x.at >= ${d14})::int from app_opens x)
        as apps1,
      (select count(*) filter (where x.at >= ${d7})::int from opens x) as opened7,
      (select coalesce(json_object_agg(a.area, a.n), '{}'::json)::text
         from (select s.area, count(distinct s.login)::int as n
                 from sign s where s.area is not null group by s.area) a) as areas
      from per
  `)) as unknown as UsageCounts[];
  const r = rows[0];
  if (!r) throw new Error('box usage: the count gave no row');
  return usageFromCounts(r, now);
}
