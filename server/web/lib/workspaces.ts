/**
 * Workspace management.
 *
 * Users are flat. Every permission is set on a workspace: its users, each
 * user's Moderator tick, and its resources (one assistant, connectors with a
 * Write tick). An item's Grant Access panel is the second and last place.
 * Memberships and resources are the truth for workspace turns and
 * connectors.
 *
 * Who may do what:
 *  - An Admin user (a user of the Admin workspace) holds the Admin areas
 *    (requireArea; every area today, per-user switches later). With 'users'
 *    they see every workspace and manage its users, name, look and contact; with
 *    'assistants' its assistant; with 'connectors' its connectors. They may
 *    add anyone anywhere, themselves included, private workspaces too:
 *    logged (subject.self) and shown on the screen as
 *    "Added by NAME on DATE".
 *  - A Moderator of a workspace manages its users (add by search, remove a
 *    plain user) and its name, description and look (colour and icon: the
 *    same rule as the name).
 *  - Only an Admin user ticks or clears Moderator (setModerator, an add with
 *    the tick, and removing a Moderator), on every workspace (docs/actors.md,
 *    "Who may do what"). Nobody becomes a Moderator by
 *    themselves, with one exception: any login may make a workspace, and
 *    becomes its only user and a Moderator. Any login may leave one,
 *    except as its last Moderator.
 *  - The built-in workspaces are Admin and System: each keeps its name,
 *    cannot be archived and keeps a Moderator. Team is a workspace like any
 *    other (renamed, archived and moderated by the same rules).
 *  - System (bridge_key 'system', mantle_ws_system_id) is a subset of the
 *    Admin users: they hold the technical areas (settings, assistants,
 *    connectors; Admin alone holds users and keys, 0413). Only a System user adds
 *    someone there (403 system_users_only), only an Admin user can be added
 *    (409 not_admin_user), and every user there is a Moderator. Anyone may
 *    leave; removing another needs a System user; the last one stays. The
 *    rules are the definers' (mantle_ws_add_user, mantle_ws_remove_user,
 *    docs/workspaces.md); this file reads which workspace is System.
 *
 * A user of the Admin workspace IS an admin login: membership decides, and
 * the role column follows it (0330: the membership definers write the row
 * and the role in one transaction). Adding one or removing one is the
 * same change the Users screen makes, through applyLoginChange (its
 * lockout and audit).
 * Connectors are attached here only: no level attaches one.
 *
 * Every refusal is a WsError: `{ error, code }` with its status. A workspace
 * or login the caller may not see is 404, never 403. Every change writes a
 * workspace_events row; an admin login's write also the generic api.write
 * audit row, and a change of who is an Admin user the user.update row the
 * Users screen writes.
 */
import { NextResponse } from '@/server/http-compat';
import {
  currentScope,
  db,
  isCheckViolation,
  isUniqueViolation,
  liveWorkspaceSql,
  loginAreas,
  loginHasArea,
  atActingLogin,
  pgConstraint,
  pgErrorCode,
  scopeHasArea,
  sql,
  withDeadlockRetry,
  withSystemPoolInWriteScope,
} from '@mantle/db';
import type { AppTint } from '@mantle/client-types/app-nav';
import type {
  ShellWorkspaces,
  Workspace,
  WorkspaceArchivePreview,
  WorkspaceArea,
  WorkspaceConnectorOptionsResponse,
  WorkspaceDetailResponse,
  WorkspaceErrorCode,
  WorkspaceResource,
  WorkspaceResourceKind,
  WorkspaceUser,
  WorkspaceUserSearchHit,
  WorkspaceLandingApp,
} from '@mantle/client-types';
import type { LoginRole } from '@mantle/client-types/role-names';
import { BOX_NOT_MODERATOR, isBoxLogin } from '@mantle/client-types/box-login';
import { adminFacts, type Login } from '@/lib/auth/login';
import { auditFireAndForget, requestMeta } from '@/lib/audit';
import { applyLoginChange, loadLoginTarget } from '@/lib/login-update';
import { systemUserTarget } from '@/lib/system-workspace';
import { lookOfRow, WS_LOOK_COLUMNS, type LookRow } from '@/lib/workspace-look';
import { readJson } from '@/lib/read-body';
import { defineDomainError, UUID_RE } from '@mantle/std';

// ── Errors and the caller ────────────────────────────────────────────────────

export class WsError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    readonly code: WorkspaceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WsError';
  }
}

// A workspace route's refusal (wsRoute): its status and `{ error, code }`.
defineDomainError(WsError, {
  reason: 'a workspace request the caller can fix or may not make; the code says which',
  status: (e) => e.status,
  body: (e) => ({ error: e.message, code: e.code }),
});

const NOT_FOUND = () => new WsError(404, 'not_found', 'Workspace not found.');

/** Who calls: any login, with its Login (whether it is an Admin user is
 *  adminFacts(caller.login), as a role change asks). A caller built with
 *  no Login (an area ask about a login, loginHoldsArea) is no Admin user:
 *  a role change refuses it. */
export type WsCaller = {
  loginId: string;
  anchorId: string;
  login?: Login;
};

/**
 * The caller lib/workspaces.ts and lib/grants.ts take, projected from the
 * login the pipeline answered: the route handler reads
 * it first (anyLoginCaller()) and passes it in. No guard and no effect: the
 * gate's any-login answer step resolved the login, entered its scope and
 * wrote the api.write row.
 */
export function workspaceCaller(login: Login): WsCaller {
  return { loginId: login.loginId, anchorId: login.brainId, login };
}

/** Run a workspace route for the login the handler read (anyLoginCaller()):
 *  answer the result as JSON. A WsError answers `{ error, code }` by its
 *  row in the one table; anything else is the opaque 500.
 *
 *  It runs where the gate put the request: a login's read and
 *  write in the login's own scope (an Admin user's write too). What a
 *  scope cannot read goes through the definers of 0291, each held to the
 *  scope: the workspaces the caller sees
 *  (mantle_ws_seen), a workspace's users and resources (mantle_ws_people,
 *  mantle_ws_resource_rows), its item counts (mantle_ws_item_counts), the
 *  user search (mantle_ws_login_search). A change of a workspace's users is
 *  a definer call in the caller's own transaction (mantle_ws_add_user,
 *  mantle_ws_set_moderator, mantle_ws_remove_user, mantle_ws_create, and
 *  the resources' mantle_ws_resource_add, _set_write, _remove; 0307),
 *  which checks the acting login inside; so is a change of its
 *  row: the name and look, the contact, the assistant, the landing app
 *  and the archive (mantle_ws_update_about, mantle_ws_set_contact,
 *  mantle_ws_set_assistant, mantle_ws_set_landing, mantle_ws_archive;
 *  0309). No TypeScript writes the workspace tables. */
export async function wsRoute(
  login: Login,
  fn: (caller: WsCaller) => Promise<unknown>,
  okStatus = 200,
): Promise<Response> {
  const out = await fn(workspaceCaller(login));
  return NextResponse.json(out, { status: okStatus });
}

/** A body parsed by a zod schema, or a 400. */
export async function wsBody<T>(
  req: Request,
  schema: {
    safeParse(v: unknown):
      | { success: true; data: T }
      | {
          success: false;
          error: { issues: ReadonlyArray<{ message?: string; path?: ReadonlyArray<PropertyKey> }> };
        };
  },
): Promise<T> {
  const parsed = schema.safeParse(await readJson(req, { empty: undefined }));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path?.filter((p) => typeof p !== 'symbol').join('.');
    const msg = issue?.message ?? 'invalid input';
    throw new WsError(400, 'invalid', where ? `${where}: ${msg}` : msg);
  }
  return parsed.data;
}

/** A path id that is not a uuid names nothing: 404 (the database would
 *  refuse the cast). */
export function wsId(id: string): string {
  if (!UUID_RE.test(id)) throw NOT_FOUND();
  return id.toLowerCase();
}

type Exec = { execute: (typeof db)['execute'] };

async function rows<T>(q: Exec, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await q.execute(query)) as unknown as T[];
}

// ── Areas (plan 1.4) ─────────────────────────────────────────────────────────

/** The brain has an Admin workspace (the workspaces migration ran): its id
 *  by definer (0279), which a scope outside Admin may ask. */
async function brainHasAdmin(caller: WsCaller): Promise<boolean> {
  const [r] = await rows<{ id: string | null }>(
    db,
    sql`select mantle_ws_admin_id(${caller.anchorId}::uuid) as id`,
  );
  return !!r?.id;
}

/** The Admin areas the caller holds (plan 1.4): the area rule
 *  over every area, mantle_login_areas (the strict rule: a user of the
 *  live Admin workspace, enabled, limits leaving the area on; none on a
 *  brain with no Admin workspace). It feeds the shell, grants.ts and the
 *  area chips; a decision in a scope asks requireArea. */
export async function areasFor(caller: WsCaller): Promise<WorkspaceArea[]> {
  return loginAreas(caller.loginId);
}

/** areasFor, read through `q` when its role may run mantle_login_areas (a
 *  transaction on the system pool: no second connection of that pool while
 *  it holds one), else on the system pool (the write role a member's
 *  transaction runs on may not; that pool is not the write pool). The
 *  privilege ask never fails, so it never aborts `q`'s transaction. */
async function areasIn(caller: WsCaller, q: Exec): Promise<WorkspaceArea[]> {
  const [may] = await rows<{ ok: boolean }>(
    q,
    sql`select has_function_privilege('public.mantle_login_areas(uuid)', 'EXECUTE') as ok`,
  );
  if (may?.ok !== true) return areasFor(caller);
  const [r] = await rows<{ a: WorkspaceArea[] | null }>(
    q,
    sql`select mantle_login_areas(${caller.loginId}::uuid) as a`,
  );
  return r?.a ?? [];
}

/**
 * requireArea (plan 1.4): whether the caller holds `area`. In a
 * scope for the caller's own login, the scope's rule (mantle_scope_has_area:
 * a scope that does not hold Admin answers no); unscoped system work (an
 * area route on the system pool, until it runs in scope) asks the area rule
 * about the login (mantle_area_rule). A scope for another login, or for no
 * login, throws: an ask about another login is loginHasArea's.
 */
export async function requireArea(caller: WsCaller, area: WorkspaceArea): Promise<boolean> {
  const scope = currentScope();
  if (scope.kind === 'system') return loginHasArea(caller.loginId, area);
  if (!scope.loginId || scope.loginId !== caller.loginId.toLowerCase()) {
    throw new Error(`requireArea: asked for login ${caller.loginId} in a scope for another login`);
  }
  return scopeHasArea(area);
}

// ── Reading ──────────────────────────────────────────────────────────────────

type WsRow = LookRow & {
  id: string;
  name: string;
  description: string;
  contact_id: string | null;
  is_admin: boolean;
  /** The System workspace (mantle_ws_system_id). */
  is_system: boolean;
  landing_app_id: string | null;
  archived_at: string | Date | null;
  user_count: number;
  resource_count: number;
  me_member: boolean;
  me_moderator: boolean;
  agent_id: string | null;
  agent_name: string | null;
  /** The assistant has history (mantle_agent_has_history). */
  agent_history: boolean;
  /** The landing app: the workspace holds it, its build is green, and its
   *  title (to a user of the workspace only). */
  landing_held: boolean;
  landing_ready: boolean;
  landing_title: string | null;
};

/** The workspaces the caller sees, as the screens list them (`where` over
 *  the row `w`): by the definer of 0291 (mantle_ws_seen), its live ones,
 *  every one for the users area, with the counts, its own seat, the
 *  assistant and the landing app. */
function wsSelect(caller: WsCaller, where: ReturnType<typeof sql>) {
  return sql`
    select w.id, w.name, w.description, w.contact_id, w.is_admin,
           coalesce(w.id = s.id, false) as is_system,
           w.landing_app_id, w.archived_at, ${WS_LOOK_COLUMNS},
           w.user_count, w.resource_count, w.me_member, w.me_moderator,
           w.agent_id, w.agent_name, w.agent_history,
           w.landing_held, w.landing_ready, w.landing_title
      from mantle_ws_seen(${caller.loginId}::uuid) w
      cross join (select mantle_ws_system_id(${caller.anchorId}::uuid) as id) s
     where ${where}
     order by w.is_admin desc, coalesce(w.id = s.id, false) desc, lower(w.name)`;
}

function toWorkspace(r: WsRow): Workspace {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    contactNodeId: r.contact_id,
    assistant: r.agent_id ? { id: r.agent_id, name: r.agent_name ?? '' } : null,
    isAdmin: r.is_admin,
    isSystem: r.is_system,
    // Admin and System are the built-in workspaces; no workspace is
    // Admin-moderated since 0286 (both fields stay for older clients).
    builtIn: r.is_admin || r.is_system,
    adminModerated: false,
    archived: r.archived_at !== null,
    userCount: r.user_count,
    resourceCount: r.resource_count,
    me: { member: r.me_member, moderator: r.me_moderator },
    ...lookOfRow(r),
  };
}

/** What the caller may do on one workspace it can see. */
type Seen = {
  row: WsRow;
  areas: WorkspaceArea[];
  /** Admin user with 'users': sees and manages every workspace. */
  admin: boolean;
  /** Moderator of this workspace. */
  mod: boolean;
};

/** The workspace if the caller may see it (a user of it, or an Admin user
 *  with 'users'; an archived one only the latter), else 404. A read: each
 *  change's definer locks the workspace row itself (0307, 0309), so two
 *  changes of one workspace are serialized there. */
async function seeWorkspace(caller: WsCaller, id: string, q: Exec = db): Promise<Seen> {
  const wid = wsId(id);
  const areas = await areasIn(caller, q);
  const [row] = await rows<WsRow>(q, wsSelect(caller, sql`w.id = ${wid}`));
  if (!row) throw NOT_FOUND();
  const admin = areas.includes('users');
  if (!admin && (!row.me_member || row.archived_at !== null)) throw NOT_FOUND();
  return { row, areas, admin, mod: row.me_member && row.me_moderator };
}

/** GET /api/workspaces. */
export async function listWorkspaces(caller: WsCaller): Promise<{ workspaces: Workspace[] }> {
  const areas = await areasFor(caller);
  const where = areas.includes('users') ? sql`true` : sql`w.me_member and ${liveWorkspaceSql('w')}`;
  const list = await rows<WsRow>(db, wsSelect(caller, where));
  return { workspaces: list.map(toWorkspace) };
}

/** The live workspaces of the signed-in login, and its areas (/api/shell). */
export async function shellWorkspaces(caller: WsCaller): Promise<ShellWorkspaces> {
  const [areas, list] = await Promise.all([
    areasFor(caller),
    rows<
      LookRow & {
        id: string;
        name: string;
        is_admin: boolean;
        is_system: boolean;
        moderator: boolean;
        private: boolean;
      }
    >(
      db,
      // Whether a workspace is the login's own private one, by its definer
      // (mantle_ws_private_for, 0293): no role reads private_workspaces.
      // Which one is System: its bridge_key, the mark mantle_ws_system_id
      // reads (this read also runs on the login-self narrow exit, which may
      // not run that definer).
      sql`select w.id, w.name, w.is_admin, coalesce(w.bridge_key = 'system', false) as is_system,
                 u.moderator, ${WS_LOOK_COLUMNS},
                 "public"."mantle_ws_private_for"(w.id, ${caller.loginId}::uuid) as private
            from workspaces w
            join workspace_users u on u.workspace_id = w.id and u.login_id = ${caller.loginId}
           where w.owner_id = ${caller.anchorId} and ${liveWorkspaceSql('w')}
           order by w.is_admin desc, coalesce(w.bridge_key = 'system', false) desc, lower(w.name)`,
    ),
  ]);
  return {
    workspaces: list.map((w) => ({
      id: w.id,
      name: w.name,
      isAdmin: w.is_admin,
      ...(w.is_system ? { isSystem: true as const } : {}),
      moderator: w.moderator,
      ...(w.private ? { private: true as const } : {}),
      ...lookOfRow(w),
    })),
    areas,
  };
}

async function detail(
  caller: WsCaller,
  seen: Seen,
  q: Exec = db,
): Promise<WorkspaceDetailResponse> {
  const id = seen.row.id;
  const [users, resources] = await Promise.all([
    rows<{
      login_id: string;
      name: string | null;
      email: string;
      moderator: boolean;
      added_by: string | null;
      added_by_name: string | null;
      added_at: string | Date;
    }>(
      // A login's name and email, and the users of a workspace outside the
      // scope (the users area): by definer (0291, mantle_ws_people).
      q,
      sql`select u.login_id, u.name, u.email, u.moderator, u.added_by, u.added_by_name,
                 u.added_at
            from mantle_ws_people(${id}::uuid) u
           order by lower(coalesce(u.name, u.email))`,
    ),
    rows<{ type: WorkspaceResourceKind; ref_id: string; write: boolean; name: string }>(
      q,
      sql`select r.type, r.ref_id, r.write, r.name
            from mantle_ws_resource_rows(${id}::uuid) r
           order by r.type, lower(r.name)`,
    ),
  ]);
  const outUsers: WorkspaceUser[] = users.map((u) => ({
    loginId: u.login_id,
    name: u.name,
    email: u.email,
    moderator: u.moderator,
    // Nobody is a Moderator by the Admin area since 0286 (kept for older
    // clients).
    adminViaArea: false,
    addedBy: u.added_by && u.added_by_name ? { loginId: u.added_by, name: u.added_by_name } : null,
    addedAt: new Date(u.added_at).toISOString(),
  }));
  const outResources: WorkspaceResource[] = resources.map((r) => ({
    kind: r.type,
    id: r.ref_id,
    name: r.name,
    write: r.write,
  }));
  const hasHistory = seen.row.agent_id ? seen.row.agent_history === true : false;
  const landingApp = landingAppOf(seen);
  return {
    workspace: toWorkspace(seen.row),
    users: outUsers,
    resources: outResources,
    hasHistory,
    landingApp,
  };
}

/**
 * The screen's landing page. The home app is named (id and title) only to a
 * user of the workspace and only while the workspace holds it: an Admin user
 * outside the workspace learns only that one is set, and a pointer to an app
 * the workspace lost names nothing, so the screen can offer the clear (the
 * item_grants trigger of 0276 clears such a pointer at commit; this covers
 * one it did not).
 */
function landingAppOf(seen: Seen): WorkspaceLandingApp | null {
  const r = seen.row;
  if (!r.landing_app_id) return null;
  // Read with the row (mantle_ws_seen, 0291): an Admin user outside the
  // workspace may not read the app itself.
  if (!r.landing_held) return { held: false, appId: null, title: null, ready: false };
  return r.me_member
    ? { held: true, appId: r.landing_app_id, title: r.landing_title ?? '', ready: r.landing_ready }
    : { held: true, appId: null, title: null, ready: r.landing_ready };
}

/** GET /api/workspaces/:id. */
export async function getWorkspace(caller: WsCaller, id: string): Promise<WorkspaceDetailResponse> {
  return detail(caller, await seeWorkspace(caller, id));
}

/** The screen again after a change, read fresh. */
async function reread(caller: WsCaller, id: string): Promise<WorkspaceDetailResponse> {
  return getWorkspace(caller, id);
}

// ── Create and change ────────────────────────────────────────────────────────

/** Names are not unique (0255): a clash with a workspace the caller cannot
 *  see would tell them it exists. Only the names of the built-in Admin and
 *  System workspaces are reserved, and everybody knows them ("Team" is a
 *  name like any other). With no name (the index or the definer, behind
 *  the check below): both. */
const RESERVED = (name?: 'Admin' | 'System') =>
  new WsError(
    409,
    'reserved_name',
    name
      ? `${name} is the name of the built-in ${name} workspace. Pick another name.`
      : 'Admin and System are the names of the built-in workspaces. Pick another name.',
  );

function nameError(err: unknown): WsError | null {
  if (isUniqueViolation(err) && pgConstraint(err) === 'workspaces_reserved_name_uq') {
    return RESERVED();
  }
  return null;
}

/** The reserved names, in code: for any workspace but Admin and System.
 *  The definer (mantle_ws_update_about) and the index (0255, 0286, the
 *  System migration) are the backstop. */
function refuseReservedName(name: string): void {
  const n = name.trim().toLowerCase();
  if (n === 'admin') throw RESERVED('Admin');
  if (n === 'system') throw RESERVED('System');
}

/** POST /api/workspaces: the maker is its only user and a Moderator (the
 *  one way to become a Moderator without an Admin user; docs/actors.md,
 *  "Who may do what"). */
export async function createWorkspace(
  caller: WsCaller,
  body: { name: string; description?: string },
): Promise<Workspace> {
  if (!(await brainHasAdmin(caller))) {
    throw new WsError(409, 'not_migrated', 'Workspaces are not set up on this memory core yet.');
  }
  refuseReservedName(body.name);
  let id: string;
  try {
    // The row, the maker its only user and a Moderator, and the event, by
    // its definer (mantle_ws_create, 0307: only the acting login's own, a
    // disabled or read-only one refused). A write: in its own transaction,
    // the login's scope on the write role (an Admin user's too).
    id = await db.transaction(async (tx) => {
      const [w] = await rows<{ id: string }>(
        tx,
        sql`select "public"."mantle_ws_create"(${caller.anchorId}::uuid, ${caller.loginId}::uuid,
                     ${body.name}, ${body.description ?? ''}) as id`,
      );
      return w!.id;
    });
  } catch (err) {
    throw nameError(err) ?? err;
  }
  return (await getWorkspace(caller, id)).workspace;
}

/**
 * Who may change what a workspace is called and how it looks (task
 * 5edc9149): ONE check for the name, the description and the look, the
 * same for every workspace. An Admin user (the users area) or a Moderator
 * of it: on Admin, its Moderators are Admin users.
 */
function mayChangeAbout(seen: Seen): boolean {
  // System's are its users' only (every one a Moderator there): an Admin
  // user outside it changes nothing of it (mantle_ws_update_about too).
  if (seen.row.is_system) return seen.mod;
  return seen.admin || seen.mod;
}

/** PATCH /api/workspaces/:id. The read in the caller's scope (the 404,
 *  and each right the route answered before the first value, in its
 *  order), then one transaction in the caller's own scope on the write role
 *  (an Admin user's too) that calls the definers, each checking the acting
 *  login inside: the name, description and look (mantle_ws_update_about),
 *  the contact (mantle_ws_set_contact), the assistant
 *  (mantle_ws_set_assistant) and the landing app (mantle_ws_set_landing;
 *  0307, 0309). */
export async function patchWorkspace(
  caller: WsCaller,
  id: string,
  body: {
    name?: string;
    description?: string;
    color?: AppTint | null;
    icon?: string | null;
    contactNodeId?: string | null;
    assistantId?: string | null;
    landingAppId?: string | null;
  },
): Promise<Workspace> {
  const seen = await seeWorkspace(caller, id);
  const w = seen.row;
  if (w.archived_at !== null) throw archivedError();
  // The fields mantle_ws_update_about takes: a key for each one to set (a
  // null clears the colour or the icon).
  const about = {
    name: body.name,
    description: body.description,
    color: body.color,
    icon: body.icon,
  };
  const own = Object.values(about).some((v) => v !== undefined);
  if (own && !mayChangeAbout(seen)) {
    throw new WsError(403, 'forbidden', 'Only a Moderator of this workspace can change it.');
  }
  if (body.name !== undefined && body.name !== w.name) {
    // Admin keeps its name: a renamed Admin would free "Admin" for anyone,
    // and a later clash would tell them it exists. System keeps its name
    // too. Every other workspace, Team too, may be renamed.
    if (w.is_admin || w.is_system) {
      throw new WsError(409, 'reserved_name', `The ${w.name} workspace keeps its name.`);
    }
    refuseReservedName(body.name);
  }
  if (body.contactNodeId !== undefined && !seen.admin) {
    throw new WsError(403, 'admin_only', 'Only an Admin user can set the contact.');
  }
  if (body.contactNodeId !== undefined && w.is_system && !seen.mod) {
    throw new WsError(403, 'forbidden', 'Only a Moderator of this workspace can change it.');
  }
  if (body.assistantId !== undefined && !seen.areas.includes('assistants')) {
    throw new WsError(403, 'admin_only', 'Only a System user can change the assistant.');
  }
  const owner = caller.anchorId;
  const wid = w.id;
  const idOrNull = (v: string | null) => (v === null ? null : wsIdOrInvalid(v));
  try {
    await db.transaction(async (tx) => {
      if (own) {
        await wsDefiner(
          tx,
          sql`select "public"."mantle_ws_update_about"(${owner}::uuid, ${wid}::uuid,
                       ${JSON.stringify(about)}::jsonb)`,
        );
      }
      if (body.contactNodeId !== undefined) {
        const contact = idOrNull(body.contactNodeId);
        await wsDefiner(
          tx,
          sql`select "public"."mantle_ws_set_contact"(${owner}::uuid, ${wid}::uuid,
                       ${contact}::uuid)`,
        );
      }
      if (body.assistantId !== undefined) {
        const agent = idOrNull(body.assistantId);
        await wsDefiner(
          tx,
          sql`select "public"."mantle_ws_set_assistant"(${owner}::uuid, ${wid}::uuid,
                       ${agent}::uuid)`,
        );
      }
      if (body.landingAppId !== undefined) {
        const app = idOrNull(body.landingAppId);
        await wsDefiner(
          tx,
          sql`select "public"."mantle_ws_set_landing"(${owner}::uuid, ${wid}::uuid, ${app}::uuid)`,
        );
      }
    });
  } catch (err) {
    throw nameError(err) ?? assistantError(err) ?? err;
  }
  return (await getWorkspace(caller, id)).workspace;
}

function wsIdOrInvalid(id: string): string {
  if (!UUID_RE.test(id)) throw new WsError(400, 'invalid', 'Not a valid id.');
  return id.toLowerCase();
}

const archivedError = () =>
  new WsError(409, 'archived', 'This workspace is archived and cannot be changed.');

// ── The assistant (plan 5.1, 18.8: frozen once it has history) ──────────────

const HISTORY = () =>
  new WsError(
    409,
    'assistant_has_history',
    'This assistant has history in its workspace. Clone it to use it elsewhere.',
  );

/** A database refusal of an assistant change, said plainly, or null. */
function assistantError(err: unknown): WsError | null {
  if (isUniqueViolation(err) && pgConstraint(err) === 'workspace_resources_assistant_home_uq') {
    return new WsError(
      409,
      'assistant_in_use',
      'This assistant already belongs to another workspace.',
    );
  }
  if (isUniqueViolation(err) && pgConstraint(err) === 'workspace_resources_one_assistant_uq') {
    return new WsError(409, 'resource_exists', 'This workspace already has an assistant.');
  }
  if (isCheckViolation(err)) {
    for (let e: unknown = err, d = 0; e && d < 4; d++) {
      const m = (e as { message?: unknown }).message;
      if (typeof m === 'string' && m.includes('has history')) return HISTORY();
      e = (e as { cause?: unknown }).cause;
    }
  }
  return null;
}

// ── Archive (plan 15, 18.8, 21.8 row 11) ─────────────────────────────────────

async function archiveCounts(
  q: Exec,
  id: string,
): Promise<WorkspaceArchivePreview & { exclusionCount: number }> {
  // Every item the workspace holds, the ones the caller cannot open
  // included: by definer (0291, mantle_ws_item_counts), for a Moderator of
  // it or the users area.
  const [r] = await rows<{ items: number; grants: number; exclusions: number }>(
    q,
    sql`select c.items, c.grants, c.exclusions from mantle_ws_item_counts(${id}::uuid) c`,
  );
  return {
    itemCount: r?.items ?? 0,
    grantCount: r?.grants ?? 0,
    exclusionCount: r?.exclusions ?? 0,
  };
}

function mayArchive(seen: Seen): void {
  if (!seen.mod && !seen.admin) {
    throw new WsError(403, 'forbidden', 'Only a Moderator of this workspace can archive it.');
  }
  if (seen.row.is_admin || seen.row.is_system) {
    throw new WsError(409, 'admin_workspace', `The ${seen.row.name} workspace cannot be archived.`);
  }
  if (seen.row.archived_at !== null) throw archivedError();
}

/** GET /api/workspaces/:id/archive-preview. */
export async function archivePreview(
  caller: WsCaller,
  id: string,
): Promise<WorkspaceArchivePreview> {
  const seen = await seeWorkspace(caller, id);
  if (!seen.mod && !seen.admin) {
    throw new WsError(403, 'forbidden', 'Only a Moderator of this workspace can archive it.');
  }
  const { itemCount, grantCount } = await archiveCounts(db, seen.row.id);
  return { itemCount, grantCount };
}

/** POST /api/workspaces/:id/archive: refused while it is any item's home;
 *  the items only shared here lose that share, under their heads. The read
 *  and the checks in the caller's scope first, then one definer call
 *  (mantle_ws_archive, 0309) that takes the heads first (every item the
 *  workspace holds, the ones the caller cannot open included), then the
 *  workspace row, and checks the acting login inside. It runs on the system
 *  pool in the request's write scope (withSystemPoolInWriteScope): the
 *  write role's heads lock leaves out the items its scope does not read.
 *  A busy head found after the first lock fails the transaction, which is
 *  retried whole. */
export async function archiveWorkspace(
  caller: WsCaller,
  id: string,
): Promise<{ workspace: Workspace } & WorkspaceArchivePreview> {
  const seen = await seeWorkspace(caller, id);
  mayArchive(seen);
  const wid = seen.row.id;
  let out: { items: number; grants: number };
  try {
    out = await withSystemPoolInWriteScope(() =>
      withDeadlockRetry(() =>
        db.transaction(async (tx) => {
          const [r] = await rows<{ r: { items: number; grants: number } }>(
            tx,
            sql`select "public"."mantle_ws_archive"(${caller.anchorId}::uuid, ${wid}::uuid) as r`,
          );
          return r!.r;
        }),
      ),
    );
  } catch (err) {
    throw wsRefusal(err) ?? err;
  }
  // As read before the change: a login that is not an Admin user no longer
  // sees an archived workspace.
  return {
    workspace: toWorkspace({ ...seen.row, archived_at: new Date() }),
    itemCount: out.items,
    grantCount: out.grants,
  };
}

// ── Users (plan 18.13 Q3, R7, 18.8; the owner decision of 2026-10-13) ───────

type LoginRow = { id: string };

/** The login `loginId` names, or null: its id only (the column the
 *  workspace role reads). */
async function loginOf(q: Exec, loginId: string): Promise<LoginRow | null> {
  if (!UUID_RE.test(loginId)) return null;
  const [r] = await rows<LoginRow>(q, sql`select id from auth.users where id = ${loginId}`);
  return r ?? null;
}

/** A Moderator tick for a linked box's login is refused (docs/federation.md,
 *  "Shared workspaces: a box is a user"): the box is outside the team. The
 *  workspace role reads no email, so the address is read on the system
 *  pool in the request's write scope, as the role change reads its target. */
async function refuseBoxModerator(loginId: string): Promise<void> {
  if (!UUID_RE.test(loginId)) return;
  const target = await withSystemPoolInWriteScope(() => loadLoginTarget(loginId));
  if (isBoxLogin(target?.email)) throw new WsError(409, 'invalid', BOX_NOT_MODERATOR);
}

// ── The definers' refusals ──────────────────────────────

/** A definer's refusal (0307) as the route's WsError: its SQLSTATE and the code its message starts with
 *  (`mantle_ws:<code>`), one row each. Anything else is thrown as it is (a
 *  call with no acting login and no system work is no answer a route gives:
 *  it is a fault). */
const WS_REFUSALS: Readonly<
  Record<string, { state: string; error: (message?: string) => WsError }>
> = {
  not_found: { state: 'P0002', error: NOT_FOUND },
  user_not_found: { state: 'P0002', error: () => new WsError(404, 'not_found', 'User not found.') },
  not_user: {
    state: 'P0002',
    error: () => new WsError(404, 'not_user', 'This person is not a user of this workspace.'),
  },
  forbidden: {
    state: '42501',
    error: () =>
      new WsError(403, 'forbidden', 'Only a Moderator of this workspace can manage its users.'),
  },
  archived: { state: '55000', error: () => archivedError() },
  admin_only: {
    state: '42501',
    error: () =>
      new WsError(
        403,
        'admin_only',
        'Only an Admin user can make someone a Moderator or take the tick away.',
      ),
  },
  admin_users_only: {
    state: '42501',
    error: () =>
      new WsError(
        403,
        'admin_only',
        'Only an Admin user who manages users can change who is an Admin user.',
      ),
  },
  admin_workspace: { state: '55000', error: () => ADMIN_TICK_KEPT() },
  already_user: {
    state: '55000',
    error: () =>
      new WsError(409, 'already_user', 'This person is already a user of this workspace.'),
  },
  last_moderator: { state: '55000', error: () => LAST_MOD() },
  // The guard trigger at commit (the System migration): the last System user.
  last_system_user: { state: '23514', error: () => LAST_SYSTEM_USER() },
  owner_stays_admin: {
    state: '42501',
    error: () =>
      new WsError(
        403,
        'owner_stays_admin',
        'The original account always stays an Admin user and a System user.',
      ),
  },
  self_demote: {
    state: '42501',
    error: () =>
      new WsError(403, 'self_demote', 'You cannot remove yourself from the Admin workspace.'),
  },
  // The System workspace (mantle_ws_add_user, mantle_ws_remove_user).
  system_users_only: {
    state: '42501',
    error: () =>
      new WsError(
        403,
        'system_users_only',
        'Only a System user adds someone to the System workspace or removes another user there.',
      ),
  },
  not_admin_user: {
    state: '55000',
    error: () =>
      new WsError(
        409,
        'not_admin_user',
        'Only an Admin user can be added to the System workspace. Make them an Admin user first.',
      ),
  },
  // The resources and the assistant.
  resources_admin_only: {
    state: '42501',
    error: () =>
      new WsError(403, 'admin_only', 'Only a System user can change this workspace’s resources.'),
  },
  no_kind: { state: 'P0002', error: () => new WsError(404, 'not_found', 'No such resource kind.') },
  assistant_exists: {
    state: '55000',
    error: () => new WsError(409, 'resource_exists', 'This workspace already has an assistant.'),
  },
  connector_exists: {
    state: '55000',
    error: () =>
      new WsError(409, 'resource_exists', 'This connector is already on this workspace.'),
  },
  invalid_id: { state: '22023', error: () => new WsError(400, 'invalid', 'Not a valid id.') },
  no_assistant: {
    state: '22023',
    error: () => new WsError(400, 'invalid', 'assistantId: no such chat assistant.'),
  },
  no_connector: {
    state: '22023',
    error: () => new WsError(400, 'invalid', 'id: no such connector.'),
  },
  no_peer: {
    state: '22023',
    error: () => new WsError(400, 'invalid', 'id: no such linked box.'),
  },
  peer_exists: {
    state: '55000',
    error: () =>
      new WsError(409, 'resource_exists', 'This linked box is already on this workspace.'),
  },
  no_write_tick: {
    state: '22023',
    error: () => new WsError(400, 'invalid', 'An assistant has no Write tick.'),
  },
  assistant_in_use: {
    state: '55000',
    error: () =>
      new WsError(409, 'assistant_in_use', 'This assistant already belongs to another workspace.'),
  },
  assistant_has_history: { state: '55000', error: () => HISTORY() },
  connector_not_on: {
    state: 'P0002',
    error: () => new WsError(404, 'not_found', 'This connector is not on this workspace.'),
  },
  assistant_not_on: {
    state: 'P0002',
    error: () => new WsError(404, 'not_found', 'This assistant is not on this workspace.'),
  },
  // The workspace row (0309).
  about_forbidden: {
    state: '42501',
    error: () => new WsError(403, 'forbidden', 'Only a Moderator of this workspace can change it.'),
  },
  admin_keeps_name: {
    state: '55000',
    error: () => new WsError(409, 'reserved_name', 'A built-in workspace keeps its name.'),
  },
  reserved_name: { state: '55000', error: () => RESERVED() },
  contact_admin_only: {
    state: '42501',
    error: () => new WsError(403, 'admin_only', 'Only an Admin user can set the contact.'),
  },
  no_contact: {
    state: '22023',
    error: () => new WsError(400, 'invalid', 'contactNodeId: no such contact.'),
  },
  landing_forbidden: {
    state: '42501',
    error: () =>
      new WsError(403, 'forbidden', 'Only a Moderator of this workspace can set its landing page.'),
  },
  landing_app_not_held: {
    state: '55000',
    error: () =>
      new WsError(
        409,
        'landing_app_not_held',
        'This workspace does not hold that app. Share the app with the workspace first.',
      ),
  },
  landing_app_not_ready: {
    state: '55000',
    error: () =>
      new WsError(
        409,
        'landing_app_not_ready',
        'That app has no working published build. Publish it first.',
      ),
  },
  archive_forbidden: {
    state: '42501',
    error: () =>
      new WsError(403, 'forbidden', 'Only a Moderator of this workspace can archive it.'),
  },
  archive_admin: {
    state: '55000',
    error: () => new WsError(409, 'admin_workspace', 'A built-in workspace cannot be archived.'),
  },
  holds_items: {
    state: '55000',
    error: (message) =>
      new WsError(
        409,
        'workspace_holds_items',
        `${/: (\d+) item\(s\)/.exec(message ?? '')?.[1] ?? '0'} item(s) have their home in this workspace. Move them first.`,
      ),
  },
};

/** The one mapper: a definer's refusal (wsRefusal's table), the Admin
 *  workspace's last-Moderator check at commit (lastAdminError), or null. */
export function wsRefusal(err: unknown): WsError | null {
  const state = pgErrorCode(err);
  for (let e: unknown = err, d = 0; e && d < 4; d++) {
    const m = (e as { message?: unknown }).message;
    const code = typeof m === 'string' ? /^mantle_ws:([a-z_]+)\b/.exec(m)?.[1] : undefined;
    const row = code ? WS_REFUSALS[code] : undefined;
    if (row) return row.state === state ? row.error(m as string) : null;
    e = (e as { cause?: unknown }).cause;
  }
  return lastAdminError(err);
}

/** Call a workspace definer (0307, 0309) in the caller's own transaction
 *  (`q`): a member's on the write role, an Admin user's in the login's
 *  scope. Never inside an asSystem exit: its actor (system:<reason>) is no
 *  system work, so the definer refuses it. */
async function wsDefiner(q: Exec, call: ReturnType<typeof sql>): Promise<void> {
  try {
    await q.execute(call);
  } catch (err) {
    throw wsRefusal(err) ?? err;
  }
}

/** A login id the definer takes: the id, or NULL when it is none (the
 *  definer answers it after who may, as the route did). */
function loginParam(loginId: string): string | null {
  return UUID_RE.test(loginId) ? loginId.toLowerCase() : null;
}

/** Every Admin user is a Moderator of the Admin workspace, always
 *  (docs/actors.md, "Who may do what"): its tick is never cleared there, and an add
 *  to Admin is one with the tick. To take it away, remove the user from
 *  Admin (the role change to member). Migration 0298 ticked every Admin
 *  user who was not. */
const ADMIN_TICK_KEPT = () =>
  new WsError(
    409,
    'admin_workspace',
    'Every Admin user is a Moderator of the Admin workspace. Remove them from Admin to take it away.',
  );

/** The System workspace's tick, as Admin's: every System user is a
 *  Moderator there. To take it away, remove them from System. */
const SYSTEM_TICK_KEPT = () =>
  new WsError(
    409,
    'admin_workspace',
    'Every System user is a Moderator of the System workspace. Remove them from System to take it away.',
  );

/** The last System user stays (any path: a leave, a removal from Admin, a
 *  login delete). */
const LAST_SYSTEM_USER = () =>
  new WsError(
    409,
    'last_system_user',
    'This is the last System user. Add another Admin user to System first.',
  );

const LAST_MOD = () =>
  new WsError(
    409,
    'last_moderator',
    'This is the last Moderator of the workspace. An Admin user must make another user a Moderator first.',
  );

/**
 * Who changes who is an Admin user: an Admin user with the users area only,
 * as for the Moderator tick (docs/actors.md, "Who may do what"). The rule
 * is mantle_ws_add_user's and mantle_ws_remove_user's (0307); this is the
 * Admin add's early answer, in the caller's scope, before the role change's
 * own checks (applyLoginChange: the anchor, the caller itself) and before
 * the login is looked up.
 * The Users screen's role change, the login create and the invites sit
 * under /api/users and /api/team-admin, whose route class is the same users
 * area (route-scope.ts), so no path makes an Admin user without it.
 */
function mayChangeAdminUsers(seen: Seen): void {
  if (!seen.mod && !seen.admin) throw WS_REFUSALS.forbidden!.error();
  if (seen.row.archived_at !== null) throw archivedError();
  if (!seen.admin) throw WS_REFUSALS.admin_users_only!.error();
}

/** The Admin-workspace role change behind adding or removing a user there,
 *  in ONE transaction: `change` (the user definer, which checks the acting
 *  login, locks the workspace and writes the row and the role column, 0330)
 *  runs first inside it, then the lockout (sessions, agent, push devices:
 *  applyLoginChange); no bridge runs. On success
 *  the user.update audit row the Users screen writes. On the
 *  system pool with the caller's write scope set on the transaction: the
 *  write role holds no right on the login's rows, and the
 *  definer acts for the scope's login. */
async function adminRoleChange(...args: Parameters<typeof roleChangeOnSystemPool>): Promise<void> {
  // An Admin user's only: asked of the caller's own scope (adminFacts),
  // before the work leaves it for the system pool.
  const login = args[0].login;
  if (!login || !(await adminFacts(login)).admin) {
    throw new WsError(403, 'admin_only', 'Only an Admin user can change who is an Admin user.');
  }
  return withSystemPoolInWriteScope(() => roleChangeOnSystemPool(...args));
}

async function roleChangeOnSystemPool(
  caller: WsCaller,
  loginId: string,
  role: LoginRole,
  path: { method: 'POST' | 'DELETE'; path: string },
  change: (tx: Exec) => Promise<void>,
): Promise<void> {
  // adminRoleChange asked adminFacts of this very Login: the brain handle
  // applyLoginChange and its audit row take.
  const login = caller.login!;
  const actor = { id: login.brainId, email: login.email, actor: { ...login.actor } };
  const target = UUID_RE.test(loginId) ? await loadLoginTarget(loginId) : null;
  if (!target) throw new WsError(404, 'not_found', 'User not found.');
  if (target.role === role) {
    // No role change (a row out of step with its role): only the row.
    await db.transaction(async (tx) => change(tx));
    return;
  }
  // The workspace lock comes before the login row here, the other way round
  // on the Users screen: a deadlock between the two is retried whole.
  const done = await withDeadlockRetry(() =>
    applyLoginChange(actor, target, { role }, undefined, async (tx) => {
      await change(tx);
    }),
  );
  if (done.ok) {
    auditFireAndForget({
      actorId: actor.actor.id,
      actorEmail: actor.actor.email,
      action: 'user.update',
      method: path.method,
      path: path.path,
      detail: {
        targetId: target.id,
        targetEmail: target.email,
        changes: { role },
        ...(done.sessionsEnded ? { sessionsEnded: true } : {}),
        ...(done.lockingOut
          ? { releasedAgentId: done.releasedAgentId, pushDevicesRemoved: done.pushDevicesRemoved }
          : {}),
      },
      ...(await requestMeta()),
    });
    return;
  }
  switch (done.reason) {
    case 'owner':
      throw WS_REFUSALS.owner_stays_admin!.error();
    case 'self':
      throw WS_REFUSALS.self_demote!.error();
    case 'last-admin':
      throw LAST_MOD();
    case 'last-system-user':
      throw LAST_SYSTEM_USER();
    case 'role-fixed':
      throw new WsError(409, 'invalid', 'This login cannot change role.');
    default:
      throw new WsError(409, 'invalid', done.error);
  }
}

/** POST /api/workspaces/:id/users. A Moderator adds anyone, without
 *  the Moderator tick; an Admin user adds anyone anywhere, itself included,
 *  private workspaces too, with or without it: logged with
 *  subject.self and shown as "Added by NAME on DATE". On the Admin
 *  workspace the add is the role change to admin, a Moderator there
 *  always: an add there with the tick off is refused (409 admin_workspace),
 *  and any add there is an Admin user's with the users area. On the System
 *  workspace only a System user adds, only an Admin user is added, always
 *  with the tick. The rule is mantle_ws_add_user's (0307, and the System
 *  migration). */
export async function addUser(
  caller: WsCaller,
  id: string,
  body: { loginId: string; moderator?: boolean },
): Promise<WorkspaceDetailResponse> {
  const pre = await seeWorkspace(caller, id);
  const wid = pre.row.id;
  const add = (moderator: boolean, login: string | null) => (q: Exec) =>
    wsDefiner(
      q,
      sql`select "public"."mantle_ws_add_user"(${caller.anchorId}::uuid, ${wid}::uuid,
                   ${login}::uuid, ${moderator})`,
    );
  if (pre.row.is_admin) {
    // An add to Admin is an Admin user, a Moderator there always.
    if (body.moderator === false) throw ADMIN_TICK_KEPT();
    mayChangeAdminUsers(pre);
    const target = await loginOf(db, body.loginId);
    if (!target) throw new WsError(404, 'not_found', 'User not found.');
    await adminRoleChange(
      caller,
      target.id,
      'admin',
      { method: 'POST', path: `/api/workspaces/${wid}/users` },
      add(true, target.id),
    );
    return reread(caller, wid);
  }
  // On System every user is a Moderator; only a System user adds, and only
  // an Admin user (the definer's 403 system_users_only, 409 not_admin_user).
  const tick = pre.row.is_system ? true : (body.moderator ?? false);
  if (tick) await refuseBoxModerator(body.loginId);
  await db.transaction(add(tick, loginParam(body.loginId)));
  return reread(caller, wid);
}

/** PATCH /api/workspaces/:id/users/:loginId: an Admin user ticks or
 *  clears Moderator. Never the last Moderator, and never an Admin user's
 *  tick on the Admin workspace (409 admin_workspace). The rule is
 *  mantle_ws_set_moderator's (0307). */
export async function setModerator(
  caller: WsCaller,
  id: string,
  loginId: string,
  moderator: boolean,
): Promise<WorkspaceDetailResponse> {
  // The workspace read in the caller's scope first (its 404), as addUser
  // and removeUser read it; the definer checks again under its lock.
  const seen = await seeWorkspace(caller, id);
  const wid = seen.row.id;
  // Every System user is a Moderator there, as on Admin: no tick to clear.
  if (seen.row.is_system && !moderator) throw SYSTEM_TICK_KEPT();
  if (moderator) await refuseBoxModerator(loginId);
  // The definer needs the acting login, which the identity readers answer
  // only off the narrow role (0322): the full-route spot acting-login on an
  // Admin area's narrow exit; in a login's scope it runs as it is.
  await atActingLogin(() =>
    db.transaction((tx) =>
      wsDefiner(
        tx,
        sql`select "public"."mantle_ws_set_moderator"(${caller.anchorId}::uuid, ${wid}::uuid,
                     ${loginParam(loginId)}::uuid, ${moderator}, null)`,
      ),
    ),
  );
  return reread(caller, wid);
}

/** The Admin workspace's last-Moderator check (0241, at commit), said as
 *  the route says it. */
function lastAdminError(err: unknown): WsError | null {
  if (!isCheckViolation(err)) return null;
  for (let e: unknown = err, d = 0; e && d < 4; d++) {
    const m = (e as { message?: unknown }).message;
    if (typeof m === 'string' && m.includes('at least one Moderator')) return LAST_MOD();
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/** DELETE /api/workspaces/:id/users/:loginId: a Moderator or an Admin user
 *  removes a plain user; only an Admin user removes a Moderator; anyone
 *  may leave. Never the last Moderator. On the Admin workspace it is the
 *  role change to member, which takes the login out of System too. On
 *  System only a System user removes another user (anyone may leave), and
 *  never the last one or the owner. The rule is
 *  mantle_ws_remove_user's (0307, and the System migration). */
export async function removeUser(
  caller: WsCaller,
  id: string,
  loginId: string,
): Promise<WorkspaceDetailResponse> {
  const pre = await seeWorkspace(caller, id);
  const wid = pre.row.id;
  const self = loginId.toLowerCase() === caller.loginId;
  const remove = (q: Exec) =>
    wsDefiner(
      q,
      sql`select "public"."mantle_ws_remove_user"(${caller.anchorId}::uuid, ${wid}::uuid,
                   ${loginParam(loginId)}::uuid)`,
    );
  if (pre.row.is_admin) {
    // Out of Admin is out of System: a System user is taken out by a System
    // user only (the one check of every act on a System user's login).
    const notSystem = await systemUserTarget(caller.loginId, loginId);
    if (notSystem) throw new WsError(403, notSystem.code, notSystem.error);
    await adminRoleChange(
      caller,
      loginId,
      'member',
      { method: 'DELETE', path: `/api/workspaces/${wid}/users/${loginId}` },
      remove,
    );
  } else {
    try {
      if (pre.row.is_system) await systemExit(caller, loginId, remove);
      else await db.transaction(remove);
    } catch (err) {
      // A refusal at commit (the guard trigger) maps here too; on System the
      // last Moderator is the last System user.
      const refusal = err instanceof WsError ? err : wsRefusal(err);
      if (pre.row.is_system && refusal?.code === 'last_moderator') throw LAST_SYSTEM_USER();
      throw refusal ?? err;
    }
  }
  // A login that left can no longer see the workspace.
  if (self && !pre.admin) return { ...(await detailAfterLeave(pre)) };
  return reread(caller, wid);
}

/**
 * A leave or a removal from System: the definer's removal
 * (`remove`, which checks the caller), then every session and key of the
 * login ends, in ONE transaction, as out of Admin ends them
 * (applyLoginChange, here as "sign out everywhere"). The keys area is
 * every Admin user's since 0413, so this no longer guards a key; the rule
 * stays, as one rule for both workspaces.
 * On the system pool in the caller's write scope, as the Admin role change
 * (adminRoleChange). A login id that names no login: the definer's own
 * answer (not_user).
 */
async function systemExit(
  caller: WsCaller,
  loginId: string,
  remove: (q: Exec) => Promise<void>,
): Promise<void> {
  const login = caller.login;
  if (!login || !UUID_RE.test(loginId)) {
    await db.transaction(remove);
    return;
  }
  const actor = { id: login.brainId, email: login.email, actor: { ...login.actor } };
  const done = await withSystemPoolInWriteScope(async () => {
    // The login row is read on the system pool (the write role reads no
    // auth.users row), as the Admin role change reads it.
    const target = await loadLoginTarget(loginId);
    if (!target) {
      await db.transaction(remove);
      return null;
    }
    return withDeadlockRetry(() =>
      applyLoginChange(actor, target, { signOut: true }, undefined, async (tx) => {
        await remove(tx);
      }),
    );
  });
  if (done && !done.ok) {
    if (done.reason === 'last-system-user' || done.reason === 'last-admin') {
      throw LAST_SYSTEM_USER();
    }
    throw new WsError(409, 'invalid', done.error);
  }
}

/** What a login that just left sees: the workspace as it was, without
 *  users or resources (it may no longer read them). */
async function detailAfterLeave(pre: Seen): Promise<WorkspaceDetailResponse> {
  return {
    workspace: {
      ...toWorkspace(pre.row),
      userCount: Math.max(0, pre.row.user_count - 1),
      me: { member: false, moderator: false },
    },
    users: [],
    resources: [],
    hasHistory: false,
  };
}

/** An Admin user's page of user search. */
export const USER_SEARCH_PAGE = 50;

/** GET /api/workspaces/user-search?q=&offset= (Q3): logins by email or
 *  name, for a Moderator of any workspace or an Admin user. A non-Admin
 *  Moderator needs 3 characters and gets 10 at most, no paging; an Admin
 *  user any query, in pages of 50 (`offset`), so they can list everyone.
 *  Disabled logins are left out. 60 searches a minute per login: the row's
 *  limit, taken by the gate before the route (lib/route-limits.ts
 *  wsUserSearch). */
export async function searchUsers(
  caller: WsCaller,
  q: string,
  offset = 0,
): Promise<WorkspaceUserSearchHit[]> {
  const admin = await requireArea(caller, 'users');
  if (!admin) {
    const [m] = await rows<{ ok: boolean }>(
      db,
      sql`select exists (
            select 1 from workspace_users u join workspaces w on w.id = u.workspace_id
             where w.owner_id = ${caller.anchorId} and ${liveWorkspaceSql('w')}
               and u.login_id = ${caller.loginId} and u.moderator) as ok`,
    );
    if (!m?.ok) {
      throw new WsError(403, 'forbidden', 'Only a Moderator of a workspace can search for users.');
    }
  }
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new WsError(400, 'invalid', 'offset: a whole number of 0 or more.');
  }
  if (!admin && offset > 0) {
    throw new WsError(400, 'invalid', 'offset: paging is for Admin users.');
  }
  const term = q.trim();
  if (!admin && term.length < 3) {
    throw new WsError(400, 'query_too_short', 'Type at least 3 characters of a name or email.');
  }
  // By definer (0291, mantle_ws_login_search): the workspace role reads no
  // email. It holds the same limits to the caller's scope (the users area;
  // else a Moderator, 3 characters, 10 at most, the first page).
  const hits = await rows<{ id: string; name: string | null; email: string }>(
    db,
    sql`select s.id, s.name, s.email
          from mantle_ws_login_search(${term}, ${admin ? USER_SEARCH_PAGE : 10}::int,
                                      ${offset}::int) s
         order by lower(coalesce(s.name, s.email)), s.id`,
  );
  return hits.map((h) => ({ loginId: h.id, name: h.name, email: h.email }));
}

// ── Resources (plan 1.4, 6) ──────────────────────────────────────────────────

function mayManageResource(seen: Seen, kind: WorkspaceResourceKind): void {
  const area: WorkspaceArea = kind === 'assistant' ? 'assistants' : 'connectors';
  if (!seen.areas.includes(area)) {
    throw new WsError(
      403,
      'admin_only',
      'Only a System user can change this workspace’s resources.',
    );
  }
  if (seen.row.archived_at !== null) throw archivedError();
}

/** GET /api/workspaces/:id/connector-options: the "add connector" list.
 *  Every tool group the attach definer accepts (mantle_ws_resource_add:
 *  a tool group of the brain with an integration), an MCP connector and an
 *  HTTP API connector alike, each with whether this workspace holds it.
 *  Read by its definer (mantle_ws_connector_options, 0314), whose filter is
 *  the attach's rule word for word (ws-connector-options-0314.db.test.ts
 *  pins the two together). The attach's gate, before the read: a workspace
 *  the caller may see, the connectors area, not archived. */
export async function connectorOptions(
  caller: WsCaller,
  id: string,
): Promise<WorkspaceConnectorOptionsResponse> {
  const pre = await seeWorkspace(caller, id);
  mayManageResource(pre, 'connector');
  const list = await rows<{ slug: string; name: string; kind: string; held: boolean }>(
    db,
    sql`select o.slug, o.name, o.kind, o.held
          from mantle_ws_connector_options(${pre.row.id}::uuid) o`,
  );
  return {
    connectors: list.map((o) => ({
      slug: o.slug,
      name: o.name,
      kind: o.kind === 'mcp' ? 'mcp' : 'api',
      held: o.held === true,
    })),
  };
}

/** POST /api/workspaces/:id/resources. A definer call (mantle_ws_resource_add,
 *  0307) in the caller's own transaction: the login's
 *  scope on the write role. */
export async function addResource(
  caller: WsCaller,
  id: string,
  body: { kind: WorkspaceResourceKind; id: string; write?: boolean },
): Promise<WorkspaceDetailResponse> {
  const pre = await seeWorkspace(caller, id);
  // An Admin user only (its area): refused here, in the caller's scope,
  // before the change, and again by the definer.
  mayManageResource(pre, body.kind);
  const wid = pre.row.id;
  await resourceDefiner(
    sql`select "public"."mantle_ws_resource_add"(${caller.anchorId}::uuid, ${wid}::uuid,
                 ${body.kind}, ${body.id}, ${body.write ?? false})`,
  );
  return reread(caller, wid);
}

/** PATCH /api/workspaces/:id/resources/:kind/:id: the Write tick
 *  (mantle_ws_resource_set_write, 0307). */
export async function patchResource(
  caller: WsCaller,
  id: string,
  kind: string,
  refId: string,
  write: boolean,
): Promise<WorkspaceDetailResponse> {
  const k = resourceKind(kind);
  const pre = await seeWorkspace(caller, id);
  // An Admin user only, refused before the change (see addResource).
  mayManageResource(pre, k);
  const wid = pre.row.id;
  await resourceDefiner(
    sql`select "public"."mantle_ws_resource_set_write"(${caller.anchorId}::uuid, ${wid}::uuid,
                 ${k}, ${refId}, ${write})`,
  );
  return reread(caller, wid);
}

/** DELETE /api/workspaces/:id/resources/:kind/:id
 *  (mantle_ws_resource_remove, 0307). */
export async function removeResource(
  caller: WsCaller,
  id: string,
  kind: string,
  refId: string,
): Promise<WorkspaceDetailResponse> {
  const k = resourceKind(kind);
  const pre = await seeWorkspace(caller, id);
  // An Admin user only, refused before the change (see addResource).
  mayManageResource(pre, k);
  const wid = pre.row.id;
  await resourceDefiner(
    sql`select "public"."mantle_ws_resource_remove"(${caller.anchorId}::uuid, ${wid}::uuid,
                 ${k}, ${refId})`,
  );
  return reread(caller, wid);
}

/** A resource definer (0307) in its own transaction, its refusal mapped
 *  (wsRefusal's table, then the assistant's constraints). */
async function resourceDefiner(call: ReturnType<typeof sql>): Promise<void> {
  try {
    await db.transaction((tx) => wsDefiner(tx, call));
  } catch (err) {
    throw assistantError(err) ?? err;
  }
}

function resourceKind(kind: string): WorkspaceResourceKind {
  if (kind === 'assistant' || kind === 'connector' || kind === 'peer') return kind;
  throw new WsError(404, 'not_found', 'No such resource kind.');
}
