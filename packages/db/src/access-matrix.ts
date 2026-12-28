/**
 * The grant and write matrix. ONE list of every table: what the
 * workspace role (`mantle_view_user`) may read, and who writes it. The
 * checklist the tests enforce:
 *
 *  - access-matrix.test.ts: every Drizzle table is listed exactly once, no
 *    login secret is ever granted, the private corpus is never granted.
 *  - access-matrix.db.test.ts: after migrate, the live grants equal this list,
 *    and every table the role reads has row level security on.
 *
 * `applyViewerGrants` turns it into GRANTs at every migrate, so a new table is
 * invisible to the role until it is added here: a missing grant fails a query
 * loudly (permission denied), it never leaks.
 *
 * The level roles and the personal-space role are retired: they hold
 * nothing, and applyViewerGrants revokes what an old migration grants
 * them on a fresh install.
 */
import { createHash } from 'node:crypto';
import type postgres from 'postgres';
import { LOCK_ATTRS, POOL_ROLES, RETIRED_POOL_ROLES, withRoleRetry } from './viewer-roles';
import { viewerRoleName } from './viewer';
import { kindsWhere, type WorkspaceKind } from '@mantle/client-types/kinds';

/** The node types that may be granted beyond the Admin workspace: the
 *  'workspace' class of the kind registry (@mantle/client-types/kinds), the
 *  same set as mantle_kind_class in SQL (access-matrix.db.test.ts). Tasks,
 *  events and Recall maps are in it; a journal entry, an email and the
 *  other Admin-only kinds stay Admin. */
export const WORKSPACE_NODE_TYPES = kindsWhere<WorkspaceKind>((s) => s.class === 'workspace');

/** What the workspace role may SELECT: nothing, the whole row, or named
 *  columns only. */
export type LimitedRead = 'none' | 'all' | readonly string[];

/**
 * Who writes it: `content` through `db` (a login's scoped write runs on the
 * write role, where the database checks it; a system actor's on the system
 * pool, and so does every write while the actor check is off, and a login's
 * to the content tables of WRITE_ROLE_SYSTEM_ONLY, which the write role may
 * not touch), `system` through `systemDb` (infrastructure a scoped turn
 * still writes: traces, spills, counters), `admin` only from owner paths.
 */
export type Writer = 'content' | 'system' | 'admin';

export type TableAccess = {
  table: string;
  writer: Writer;
  /**
   * What the workspace role (`mantle_view_user`) may SELECT.
   * Absent = none. Its row rules are the workspace policies of migration
   * 0242 and after (the row's workspaces meet the scope).
   */
  user?: LimitedRead;
  /** The item table's draft columns too (DRAFT_COLUMNS), next to the named
   *  `user` columns. */
  drafts?: true;
  /**
   * The workspace role's row rule where it differs.
   * 'own-login': the login's own row, the brain's row, or every row when the
   * scope holds the Admin workspace (profiles, migration 0266).
   */
  userRule?: 'own-login';
  /**
   * The workspace role's row rule (and the write role's, which copies it),
   * made by migrate from this line (syncReadRules, T14), as the policy
   * `<table>_user_read`:
   *  - { item: col }: the row is read when its item is (EXISTS a nodes row
   *    of that id: the node's own rule applies inside);
   *  - { map: col }: when its Recall map is (EXISTS a recall_maps row);
   *  - { manage: col }: when the scope may manage its app
   *    (mantle_may_manage_home of the app's node);
   *  - 'admin': only in a scope that holds the Admin workspace.
   * Absent: the rule its migration wrote by hand (a shape of its own: the
   * nodes rule, the messenger's, a login's own rows).
   */
  read?: ReadRule;
  /**
   * The write role's write rule where it is narrower than the read rule
   * (mantle_write_role_sync_table's write_rule). 'own-login' (profiles;
   * docs/actors.md, "Who may do what"): the login's own row, or the brain's row when the scope's login holds the Settings
   * area (mantle_scope_has_area). Never another login's row. Absent: the
   * write rule is the read rule.
   */
  writeRule?: 'own-login';
  /**
   * What the write role must hold beyond reading the row (migration 0278,
   * mantle_write_check_trg): 'self' (the item table: edit of the item), or
   * the column naming the row's item and edit or manage of that item. A
   * write table with none is read in an Admin scope only (write-role tests
   * pin it).
   */
  writeCheck?: { kind: 'self' } | { kind: 'edit' | 'manage'; item: string };
  /**
   * What the write role must hold beyond the write check, per operation and
   * column, behind mantle.edit_check: off
   * runs, warn reports, on refuses (docs/edit-check.md). Migrate makes the
   * triggers (mantle_edit_check_trg, migration 0281) from it:
   * editCheckTriggers.
   */
  editCheck?: EditCheck;
  /**
   * Columns the database derives (a definer trigger writes them): the write
   * role reads them and never writes them (writeColumnsFor). Needs named
   * `user` columns.
   */
  derived?: readonly string[];
  /**
   * 'none': the runtime role (mantle_runtime) holds no right on it
   * either: only definer functions touch it (runtime-role.ts). 'read': the
   * runtime role may SELECT it, never write it: every write
   * is a definer call, so on a box with the runtime role on Postgres
   * refuses a system-pool write outside one (42501). Absent = the runtime
   * role reads and writes it, as the system pool always has.
   */
  runtime?: 'none' | 'read';
  /**
   * What the narrow system role (mantle_system_narrow, runtime-role.ts) may
   * do on it: 'none', 'read' (SELECT) or 'all' (SELECT, INSERT, UPDATE,
   * DELETE). Absent = derived (narrowFor): the runtime role's 'none' or
   * 'read' carried over, a `content` table 'read', a `system` or `admin`
   * table 'all'. Set it only to narrow the derived value further: a value
   * wider than the derived one throws.
   */
  narrow?: NarrowAccess;
  /**
   * Why a scoped typed write (a login's, an assistant's or a link's
   * db.insert, update or delete in a write scope) to this table
   * may stay on the system pool though the write role holds no right on it
   * (gateway/write-route.ts typedWrite). Such a write to any table that
   * names no reason is refused. It covers a login
   * actor's write only (the reason names the caller's login): an
   * assistant's or a link's write is refused.
   * Keep it small: the reason says whose row it is and what was checked
   * first (access-matrix.test.ts; the pin `scopedSystemWriteTables`).
   */
  scopedSystemWrite?: string;
  /**
   * The statement guards migrate makes on the table (syncStatementGuards,
   * T14): 'all', the actor check (mantle_actor_check: a write with no actor
   * is a miss, refused when the actor check is on) and the read-only
   * refusal (mantle_edit_check_ro: a read-only caller's write, refused
   * behind the edit check); 'actor', the actor check only (the heads rows:
   * taking a heads lock is a lock, not a change of an item, and a read path
   * takes one too). Absent: 'all' for a content table, none for any other
   * (guardFor). A new table needs this line only, no migration line.
   */
  guard?: 'all' | 'actor';
};

/** What the narrow system role may do on a table (TableAccess.narrow). */
export type NarrowAccess = 'none' | 'read' | 'all';

const NARROW_RANK: Readonly<Record<NarrowAccess, number>> = { none: 0, read: 1, all: 2 };

/**
 * What the narrow system role may do on `t`: its `narrow`, or derived from
 * the runtime role's rights and the writer. The runtime role's 'none' stays
 * 'none' (only definers touch the table) and its 'read' stays 'read' (its
 * writes are definer calls, which run as the definer's owner). Otherwise a
 * `content` table is read only (narrow work writes no item; reads are kept
 * until the read cells cover every narrow route), and a `system` or `admin`
 * table is read and written (traces, spills, counters, configuration). A
 * new content table is therefore closed to narrow writes by default.
 */
export function narrowFor(t: TableAccess): NarrowAccess {
  const cap: NarrowAccess = t.runtime === 'none' ? 'none' : t.runtime === 'read' ? 'read' : 'all';
  const derived: NarrowAccess = cap === 'all' && t.writer === 'content' ? 'read' : cap;
  if (t.narrow === undefined) return derived;
  // Compared with the derived value, not the runtime role's rights: a hand
  // value on a content table may not reopen its writes.
  if (NARROW_RANK[t.narrow] > NARROW_RANK[derived]) {
    throw new Error(`${t.table}: narrow '${t.narrow}' is wider than the derived '${derived}'`);
  }
  return t.narrow;
}

/**
 * The credential and rights tables and what the narrow system role may do
 * on each, measured: 'all' only where a narrow exit
 * writes it, with the writer named; every other one narrowed in its matrix
 * row. A matrix table whose name reads as a credential (CREDENTIAL_NAME)
 * must be listed here (access-matrix.test.ts), so a new one never defaults
 * to 'all' unreviewed.
 */
export const NARROW_CREDENTIAL_TABLES: Readonly<
  Record<string, { narrow: NarrowAccess; why: string }>
> = Object.freeze({
  'auth.users': {
    narrow: 'all',
    why: 'the users area adds, changes and removes a login (POST, PATCH, DELETE /api/users), and a login changes its own password (login-self)',
  },
  'public.secrets': {
    narrow: 'none',
    why: "a secret's sealed value goes in through mantle_secret_put and comes out through mantle_secret_sealed (definers, 0400), each in a login's own scope: no narrow statement reads or writes the table since the keys area's secret-item kind went (0401)",
  },
  'public.api_keys': {
    narrow: 'all',
    why: 'the keys and connectors areas (/api/keys, MCP connectors), connector-call refreshes an OAuth token, sandbox_publish (admin-area), and systemDb notes last use in a turn',
  },
  'public.access_keys': {
    narrow: 'all',
    why: "the users area ends a login's sessions (endLoginSessions)",
  },
  'public.pdf_passwords': { narrow: 'all', why: 'the keys area writes them' },
  'public.email_accounts': { narrow: 'all', why: 'the connectors area writes the mail accounts' },
  'public.telegram_accounts': {
    narrow: 'all',
    why: "the assistants area pairs an assistant's bot (/api/agents/:id/telegram)",
  },
  'public.channels': {
    narrow: 'all',
    why: 'the assistants area attaches a channel to an assistant',
  },
  'public.calendar_accounts': {
    narrow: 'all',
    why: 'the connectors area writes the calendar accounts',
  },
  'public.ms_accounts': {
    narrow: 'all',
    why: 'the connectors area (the Microsoft OAuth callback and its token refresh)',
  },
  'public.microsoft_config': {
    narrow: 'all',
    why: 'the connectors area writes the Microsoft app config',
  },
  'public.tailscale_config': { narrow: 'all', why: 'the settings area writes it (/api/network)' },
  'public.oauth_clients': { narrow: 'all', why: 'the settings area removes an MCP client' },
  'public.oauth_auth_codes': {
    narrow: 'all',
    why: 'a login authorizes an MCP client (login-self, /api/oauth/authorize); the users area ends sessions',
  },
  'public.oauth_access_tokens': {
    narrow: 'all',
    why: "the users area ends a login's sessions (revokes its tokens)",
  },
  'public.mobile_tokens': {
    narrow: 'all',
    why: 'the users area revokes a device (/api/users/:id/devices) and ends sessions',
  },
  'public.pairing_codes': {
    narrow: 'all',
    why: 'a login pairs a phone (login-self, /api/auth/pair)',
  },
  'public.member_invites': {
    narrow: 'all',
    why: 'the users area invites (/api/team-admin/invites)',
  },
  'public.mantle_peers': {
    narrow: 'all',
    why: 'the connectors area links memory cores (/api/peers); peer_call (admin-area) marks a peer contacted',
  },
  'public.peer_shares': { narrow: 'all', why: 'the connectors area shares with a peer' },
  'public.push_subscriptions': {
    narrow: 'all',
    why: 'a login subscribes its own devices (login-self, /api/push)',
  },
  'public.spaces': {
    narrow: 'all',
    why: 'a login added by the users area gets its space (the users_spaces_trg trigger runs as the caller)',
  },
  'public.agents': {
    narrow: 'all',
    why: 'the assistants, users, settings and connectors areas write assistants; update_persona and agent_set_thinking_effort (admin-area). Column-level (NARROW_WRITES): an assistant made or granted runs at the full-route spot assistant-grant',
  },
  'public.tool_groups': {
    narrow: 'all',
    why: 'the connectors and settings areas edit, bind and enable tool groups. Column-level (NARROW_WRITES): a group made, removed or its tools changed runs at the full-route spot tool-group-grant',
  },
  'public.gateway_services': {
    narrow: 'read',
    why: 'where the service gateway sends calls (0358): written at the full-route spot tool-config only, by the connectors area',
  },
  'public.gateway_calls': {
    narrow: 'read',
    why: "the service gateway's call log (0358): written and reaped by the gateway process outside every scope, never by narrow work",
  },
  'public.private_workspaces': {
    narrow: 'read',
    why: 'written by mantle_ws_private_workspace (a definer) only',
  },
  'public.former_user_workspaces': { narrow: 'read', why: 'written by migrations only' },
  'public.space_item_homes': {
    narrow: 'read',
    why: 'written by the boot step (snapshot-copies.ts, systemWork) only',
  },
  'public.archive_client_signin_codes': {
    narrow: 'none',
    why: 'an archive (0272): nothing reads or writes it at run time',
  },
  'public.archive_client_signin_code_skips': {
    narrow: 'none',
    why: 'an archive (0272): nothing reads or writes it at run time',
  },
  'public.archive_client_signin_sender_folders': {
    narrow: 'none',
    why: 'an archive (0272): nothing reads or writes it at run time',
  },
  'public.archive_peer_roles': {
    narrow: 'none',
    why: 'an archive (0272): nothing reads or writes it at run time',
  },
  'public.embedding_config': {
    narrow: 'all',
    why: 'the settings area writes the embedding config',
  },
  'public.peer_share_scopes': {
    narrow: 'all',
    why: 'the connectors area sets what a peer share reaches',
  },
  'public.mantle_heads_key': {
    narrow: 'none',
    why: 'the heads key: the runtime role holds no right on it, only definers read it',
  },
  'public.archive_mcp_login_tokens': {
    narrow: 'none',
    why: 'an archive (0272): nothing reads or writes it at run time',
  },
  'public.oidc_signin_links': {
    narrow: 'read',
    why: 'a company sign-in link is a way in (0349): made and removed only at the full-route spot oidc-link (server/web lib/oidc/store.ts: a link, an unlink), never by narrow work',
  },
  'public.oidc_mode_state': {
    narrow: 'read',
    why: 'the mode the last boot applied (0349): written only by the company sign-in boot step at the full-route spot oidc-link, never by narrow work',
  },
  'public.oidc_login_state': {
    narrow: 'read',
    why: "a login's outside mark decides whether it keeps a password in required mode (0349): written only at the full-route spot oidc-link, never by narrow work",
  },
  'public.oidc_handoff_codes': {
    narrow: 'none',
    why: 'a one-time code is a way in (0350): issued and spent only at the full-route spot oidc-link (server/web lib/oidc/store.ts), so the runtime role holds no right on it',
  },
  'public.service_state': {
    narrow: 'none',
    why: "an optional service's state (0380): the Sync sidecar's linked accounts with their passwords, its feeds and cursors, sealed. Read and written only by the sidecar routes (/api/sidecar/state, the service's own token) on the system pool, outside every scope, so the runtime role holds no right on it",
  },
  'public.sso_setup': {
    narrow: 'none',
    why: "what the setup screen stored (0361): the provider's client secret, sealed, and the SCIM token's hash, each a way in. Read and written only at the full-route spot oidc-link (server/web lib/oidc/store.ts), so the runtime role holds no right on it",
  },
  'public.scim_users': {
    narrow: 'read',
    why: "the logins a company's identity provider manages and its id for each (0359): written only by the SCIM routes at the full-route spot login-credential (server/web lib/scim/store.ts), read by the users area's report",
  },
  'public.control_boxes': {
    narrow: 'read',
    why: "the Control Center's linked boxes (0364): written only at the full-route spot control-center (packages/db control-center.ts), read by its Fleet screen",
  },
  'public.control_bans': {
    narrow: 'read',
    why: "the Control Center's bans (0364): a ban decides which logins every linked box disables, so it is written only at the full-route spot control-center",
  },
  'public.control_results': {
    narrow: 'read',
    why: "per ban and box, what the control service's last run matched (0364): written only at the full-route spot control-center",
  },
  'public.control_service': {
    narrow: 'read',
    why: "the control service's public key line and its tick (0364): written only at the full-route spot control-center",
  },
  'public.control_broadcasts': {
    narrow: 'read',
    why: "the Control Center's broadcasts and one mark per box (0395): written only at the full-route spot control-center (packages/db control-center.ts), read by its Fleet screen",
  },
  'public.switchboard_link': {
    narrow: 'read',
    why: 'the Switchboard hub this box was told to join and its own opt-out (0422): written only at the full-route spot control-center (packages/content ee/switchboard.ts) and by the connector',
  },
  'public.switchboard_people': {
    narrow: 'read',
    why: 'the people of the other boxes (0422): written only by the Switchboard connector, read by the messenger directory',
  },
  'public.switchboard_boxes': {
    narrow: 'read',
    why: "the Switchboard's boxes with the hash of each one's token (0422): written only at the full-route spot control-center (packages/db ee/switchboard.ts) and by the hub, read by the Fleet screen",
  },
  'public.switchboard_queue': {
    narrow: 'none',
    why: 'the lines that wait for a box (0422): read and written only by the hub service on the system pool, outside every scope',
  },
  'public.control_disables': {
    narrow: 'read',
    why: 'the logins the Control Center disabled and the disabled_at it set (0364): written only by the signed control route at the full-route spot login-credential (server/web lib/control/box.ts), read by its enable check',
  },
});

/**
 * What the narrow system role may WRITE, per table: a measured allowlist
 * (rights derived from a table's name would leave a rights table with a
 * plain name narrow 'all'). Every table the narrow role may touch is SELECT;
 * on top of that only what is listed here: INSERT where `insert`, UPDATE of
 * exactly the `update` columns (always column-level), DELETE where
 * `delete`. A table that is not listed is read only, so a new table (and a
 * new column of a listed one) is closed to narrow writes by default.
 * Measured with the switch on (the full DB vitest, test:actor-off,
 * actor-on, edit-on and runtime-role, the area-route sweep inside the full
 * run: a row trigger on every table and the statement log, every write the
 * narrow login made with its columns and actor), less every column that grants, makes, points or executes
 * (NARROW_NEVER_UPDATE, NARROW_NEVER_INSERT): those writes run at a named
 * full-route spot (viewer.ts FULL_ROUTE_SPOTS) or a definer with its own
 * check, or are listed in NARROW_MOVES_LEFT with the spot they move to.
 * runtime-role.db.test.ts pins the live grants equal to this. The narrow
 * login's acting login is a mistake guard only (any narrow statement could
 * name one), so a column a narrow session may write must give nothing
 * whoever's row it is.
 */
export type NarrowWrite = {
  /** INSERT on the table (drizzle names every column, so an INSERT right
   *  is table-wide in practice: judged per table, NARROW_NEVER_INSERT). */
  insert?: true;
  update: readonly string[];
  delete: boolean;
  why: string;
};

export const NARROW_WRITES: Readonly<Record<string, NarrowWrite>> = Object.freeze({
  // The messenger (0335): @mantle/content/messenger writes its own tables
  // on systemDb in the login's request or MCP call, each statement under
  // the participant rule it checked in the same transaction (lockForActor).
  'public.messenger_conversations': {
    insert: true,
    update: [
      'title',
      'icon',
      'color',
      'info',
      'handle',
      'intake',
      'last_seq',
      'last_message_at',
      'last_preview',
      'archived_at',
      'voice_replies',
    ],
    delete: false,
    why: "a chat made (create), its counters moved by a send, its title, icon, colour and info (0343), its handle and intake form (0394), its archive when the last person leaves, a group admin's voice-replies switch (0342)",
  },
  'public.messenger_participants': {
    insert: true,
    update: [
      'last_read_seq',
      'mention_seq',
      'cleared_before_seq',
      'from_seq',
      'muted',
      'left_at',
      'left_seq',
      'admin',
      'joined_at',
      'added_by',
    ],
    delete: false,
    why: "a chat's people: added, removed, leaving, admin handed on; a login's own cursor, clear and mute",
  },
  'public.messenger_messages': {
    insert: true,
    update: ['body', 'edited_at', 'deleted_at', 'mentions', 'attachments'],
    delete: true,
    why: "a send, an edit or a delete by its author, a group admin's delete; a group admin's history delete removes rows",
  },
  'public.messenger_attachments': {
    insert: true,
    update: ['message_id'],
    delete: false,
    why: "a chat file's row (fleet chat): its upload by a live participant, its send tying it to the line, a copy on a handle's copy line or a line back; never deleted",
  },
  'public.messenger_reactions': {
    insert: true,
    update: [],
    delete: true,
    why: "a login's own reaction toggled on and off",
  },
  'public.messenger_favourites': {
    insert: true,
    update: ['rank'],
    delete: true,
    why: "a login's own pins of its chat list",
  },
  'public.login_presence': {
    insert: true,
    update: ['last_active_at'],
    delete: false,
    why: "the messenger stream's heartbeat marks its own login online",
  },
  'public.switchboard_outbox': {
    insert: true,
    update: [],
    delete: false,
    why: 'a line, an edit or a delete of my own message in a chat with another box, written with the message (0422); the connector takes it off',
  },
  // Calls (0342): @mantle/content/messenger-calls writes a call's row in
  // the tapping login's request (the participant rule checked in the same
  // transaction), the webhook handler and the reconciler close it.
  'public.messenger_calls': {
    insert: true,
    // agent_id and agent_seconds are P2's (the dispatch route): not written
    // in P1, so not granted.
    update: ['ended_at', 'ended_reason', 'duration_s', 'max_participants'],
    delete: false,
    why: 'a call opened by a participant; closed by the webhook, the reconciler, a group admin or the service switch; its head count',
  },
  'public.messenger_call_participants': {
    insert: true,
    update: ['left_at', 'device'],
    delete: false,
    why: "a stay in a call as LiveKit reports it (the webhook), corrected by the reconciler; a leave's courtesy mark",
  },
  'public.messenger_call_webhooks': {
    insert: true,
    update: [],
    delete: true,
    why: "the webhook's replay guard: one row per LiveKit event id, reaped by the reconciler after a day",
  },
  'auth.users': {
    update: ['disabled_at', 'session_epoch'],
    delete: false,
    why: "the users area disables a login and ends its sessions (endLoginSessions bumps session_epoch). A new login, a role, a password, a contact link, an enable and a login's delete (DELETE /api/users/:id: its foreign keys cascade, and the memory core owner's would cascade the memory core) run at the spot login-credential (round 12; 0321 also refuses the narrow role the owner's and an Admin user's row). Round 13b (item F): a rename too (display_name reaches the prompts as the user's name), and an email change (its sign-in name)",
  },
  'public.access_keys': {
    update: ['revoked_at', 'revoked_by'],
    delete: false,
    why: "the users area ends a login's sessions: its keys revoked. A key is made in the login's own scope (the write role), never by narrow work",
  },
  'public.oauth_access_tokens': {
    update: ['revoked_at'],
    delete: false,
    why: "the users area ends a login's sessions: its tokens revoked. A token is minted by the token exchange, never by narrow work",
  },
  'public.mobile_tokens': {
    update: ['revoked_at'],
    delete: false,
    why: 'the users area revokes a device and ends sessions. A device token is minted at sign-in or pairing, never by narrow work',
  },
  'public.pairing_codes': {
    update: [],
    delete: true,
    why: "the users area's lockout removes a login's unclaimed codes (login-update.ts; 0328: never the owner's or an Admin user's, that lockout at the spot login-credential). A code is minted at the full-route spot pair-code: it signs a phone in as its login",
  },
  'public.oauth_auth_codes': {
    update: [],
    delete: true,
    why: "the users area ends a login's sessions: its codes removed (endLoginSessions, login-update.ts). A code is minted at the full-route spot oauth-code: it exchanges for the login's token",
  },
  'public.member_invites': {
    update: ['revoked_at'],
    delete: false,
    why: 'the users area revokes an invite (revokeMemberInvite; 0319: never cleared). An invite is minted at the full-route spot member-invite: its code redeems into a login',
  },
  'public.mantle_peers': {
    update: ['acts_as_login_id', 'ended_acts_as_login_id', 'last_contacted_at', 'updated_at'],
    delete: false,
    why: "peer_call (admin-area) stamps a peer contacted; the users area's session end unbinds the peers acting as the login (peer-unbind.ts; 0319: acts_as_login_id only to NULL, ended_acts_as_login_id only from it; 0328: a peer acting as the owner or an Admin user is released only at the spot login-credential). A peer's row, inbound token, enable, status, binding, Write switch, risky tools, accepted maps and reveal of secrets run at the full-route spot peer-access; its delete is the structure definer's cascade",
  },
  'public.peer_shares': {
    update: ['revoked_at'],
    delete: false,
    why: 'the connectors area revokes a share (revokePeerShare; 0319: never cleared). A share is granted at the full-route spot peer-share',
  },
  'public.peer_share_scopes': {
    update: ['revoked_at'],
    delete: false,
    why: 'the connectors area revokes a type share (revokePeerTypeShare; 0319: never cleared). A type share is granted at the full-route spot peer-share',
  },
  'public.telegram_chats': {
    update: [],
    delete: false,
    why: "no narrow statement writes a chat itself (measured): a block, an unpair and an assistant's delete go through their definers (mantle_tg_chat_set, mantle_agent_delete); a chat paired to a login (allowlist_status, login_id) runs at the full-route spot telegram-pair",
  },
  'public.agents': {
    update: [
      'name',
      'backup_enabled',
      'via_tailnet',
      'backup_via_tailnet',
      'tts_worker_id',
      'avatar',
      'assigned_user_id',
      'assigned_at',
      'priority',
      'enabled',
      'last_used_at',
      'usage_count',
      'updated_at',
    ],
    delete: false,
    why: "the assistants area edits an assistant (its model, routes, prompt, skills, avatar, enable), the turns stamp its use, update_persona and the reflector its notes, agent_set_thinking_effort its effort, the users area's lockout releases a login's assistant (0319: assigned_user_id only to NULL; memory_config's delegate_to never changes, a delegate runs with its own tool groups). An assistant made, cloned, granted a tool group or a delegate, given a role or a workspace, or assigned to a login runs at the full-route spot assistant-grant; its delete is mantle_agent_delete's (0317). The model routes and keys are outbound configuration, as api_keys' (no login or key gets in). Its vault keys, base URLs and configuring login (where its key goes) run at the full-route spot model-route (round 8). Round 12: its prompt, persona notes and skill list (what it runs) at skill-text, as a skill's instructions; an enable (0321: enabled only off on the narrow role) at assistant-grant. Round 13b (item C): memory_config and params off the list, their edit at skill-text: nearly every key is a limit (the extraction cost cap, iterations, tool calls, the follow-up suggestion's extra call, the context sizes), so a list of kept keys would leave a new key open. Item F: its description too (the delegate tool and roster read it to the model), at skill-text. Round 14 (the re-audit's DB LOW-4, the destination and cost class): its provider, model, backup provider and model (which provider and model a turn pays) and thinking effort (a turn's spend) off the list, at model-route",
  },
  'public.tool_groups': {
    update: ['name', 'enabled', 'updated_at'],
    delete: false,
    why: "the connectors and settings areas rename, bind (integration, configured_by) and enable or disable a group; the MCP token refresh writes its integration. A group made or removed, or its tools, slug or admin_only changed, runs at the full-route spot tool-group-grant. The integration is outbound configuration, as api_keys'. Round 8: its integration and configuring login (where its calls, token and vault refs go) run at the full-route spot tool-config. Round 13b (item F): its description too (the model reads it to pick the group's tools, and the delegate roster quotes it), at tool-config",
  },
  // The rest of the measured allowlist: every table the narrow
  // login wrote over the measured suites, its operations and its columns.
  'public.actor_check_misses': {
    insert: true,
    update: [],
    delete: false,
    why: 'measured (round 8): INSERT by system:admin-area',
  },
  'public.agent_groups': {
    update: ['updated_at'],
    delete: true,
    why: 'measured (round 8): INSERT, UPDATE, DELETE by system:http:admin-area. A group made (who answers together), or its members, name or enable changed (round 13c: updateWorkerGroup), runs at the full-route spot agent-group-grant',
  },
  'public.ai_workers': {
    update: [
      'backup_enabled',
      'backup_via_tailnet',
      'enabled',
      'is_default',
      'last_used_at',
      'name',
      'priority',
      'updated_at',
      'usage_count',
      'via_tailnet',
    ],
    delete: true,
    why: 'measured (round 8): INSERT, UPDATE, DELETE by system:http:admin-area. The use counters (last_used_at, usage_count): bumpWorkerUsage on systemDb in the turn or request that used the worker (S4a list), as agents. A worker made, or its vault keys, base URLs or configuring login changed, runs at the full-route spot model-route; its prompt (what it runs) at skill-text (round 12). Round 13b (item C): params off the list, its edit at skill-text (the params of a kind carry its prompt, extraction_prompt, and its limits). Round 14 (DB LOW-4): its provider and model and their backups (which provider and model a kind pays) off the list, at model-route',
  },
  'public.api_keys': {
    update: [
      'anthropic_workspace_id',
      'key_enc',
      'key_version',
      'last_used',
      'masked',
      'updated_at',
    ],
    delete: true,
    why: 'measured (round 8): INSERT, UPDATE, DELETE by a login turn, system:admin-area, system:http:admin-area. Round 12: a key made runs at the full-route spot model-route (its seal binds its id only, so a delete and reinsert under another service reused it); a replace and a delete stay',
  },
  'public.app_access_log': {
    insert: true,
    update: [],
    delete: false,
    why: 'measured (round 8): INSERT by a login turn',
  },
  'public.assistant_messages': {
    insert: true,
    update: ['attachments', 'data', 'error', 'model', 'status', 'text'],
    delete: false,
    why: "measured (round 8): INSERT, UPDATE by a login turn, system:login-telegram. Round 13b (item G): a turn's outcome writes its error and attachments too (conversation.ts updateAssistantMessageOutcome, team-messages.ts updateThreadMessageOutcome); 0323 holds every one of them to a pending row",
  },
  'public.team_access_log': {
    insert: true,
    update: [],
    delete: false,
    why: "round 14c (the scan's open list traced): recordTeamAccess (systemDb, narrow in a scope) logs a member's chat refusal from the member's own request; insert only, a log as audit_log is",
  },
  'public.audit_log': {
    insert: true,
    update: [],
    delete: false,
    why: 'measured (round 8): INSERT by a login turn, system:audit-log, system:audit:tool-call, system:http:admin-area, system:http:login-self',
  },
  'public.mcp_calls': {
    insert: true,
    update: [],
    delete: false,
    why: "the MCP call log (0345, Journal v3 J8): system:audit:mcp-call writes one row per MCP tools/call from the login's request or stdio scope (@mantle/db mcp-call-log.ts); insert only, a log as audit_log is. Every row is kept (no reap, plan 8a2019f2 Q3)",
  },
  'public.ui_calls': {
    insert: true,
    update: ['status', 'result', 'answered_at'],
    delete: false,
    why: "the agent UI channel (0363, docs/agent-ui.md): a ui_* tool inserts its call in the turn's scope, and the window's answer (the login's own request: its login, turn and window must match the row) or a Stop sets its status and result (@mantle/db ui-calls.ts). No column that names the row's login, turn or window is ever updated",
  },
  'public.pipeline_state': {
    insert: true,
    update: [
      'options',
      'off_in',
      'wait_for_desktop',
      'desktop_wait_hours',
      'updated_by',
      'updated_at',
      'runs',
      'last_run_at',
    ],
    delete: false,
    why: 'the state of a pipeline (0373, docs/pipelines.md): setPipelineState (packages/content/src/pipeline-state.ts) upserts the row an Admin user with the settings area changed, from the route PATCH /api/pipelines/:id and the tool pipeline_set. The options pass checkOptions first; a row grants no right and starts no work. runs and last_run_at are counters: countPipelineRun adds one where a build or a patch wrote, in the scope it runs in; no right, no spend, no guard. off_in (0375) is the list of the workspaces a pipeline is off in: a list, not a switch column. wait_for_desktop (0412) makes an Agent wait for a desktop agent: true only stops the paid asks of the box, and false is the state before it, so it grants no right and starts no spend that a change of the off list could not already start. desktop_wait_hours (0414) is how long such an Agent waits with no desktop answer before the box pays: a delay of a spend the box made before 0412, no right. The rule for later: before an `after` pipeline can spend, call out, or run own code, this table leaves this list (narrow: read) and its one upsert runs at a full-route spot, as service-gateway.ts does for every write; `enabled` does not come back with a guard. Never its owner or its pipeline id. package (0376, an own pipeline: code the parser runs) is not on this list, and DELETE is false: the install and the remove write them at the full-route spot pipeline-package only (viewer.ts FULL_ROUTE_SPOTS)',
  },
  'public.calendar_accounts': {
    insert: true,
    update: ['enabled', 'last_sync_error', 'updated_at'],
    delete: true,
    why: 'measured (round 8): INSERT, UPDATE, DELETE by system:http:admin-area',
  },
  'public.channels': {
    update: ['enabled', 'updated_at'],
    delete: false,
    why: 'measured (round 8): UPDATE by system:http:admin-area',
  },
  'public.curated_models': {
    update: ['updated_at'],
    delete: false,
    why: "measured (round 8): INSERT, UPDATE, DELETE by system:http:admin-area. An entry's edit (its model, routes, price snapshot, place) runs at the full-route spot model-route (round 13c: PATCH /api/model-pools/:id). Its price snapshot ranks the combos' picks only (model-combos.ts); a cost cap reads the provider's own usage cost (packages/tracing), never this column. Round 14 (DB LOW-4): an entry added or removed (a model offered in a pool, so a combo may pick it) at model-route too, as its edit",
  },
  'public.doc_collections': {
    update: ['enabled', 'last_reconciled_at', 'updated_at'],
    delete: false,
    why: 'measured (round 8): INSERT, UPDATE by system:http:admin-area. A collection made (its root_path) runs at the full-route spot docs-root',
  },
  'public.email_accounts': {
    update: ['display_name', 'enabled', 'imap_included_folders', 'last_sync_error', 'updated_at'],
    delete: false,
    why: 'measured (round 8): UPDATE by system:http:admin-area. Round 12: an account made (its branch path, ingest policy, provider and Microsoft account), its IMAP or SMTP host or its password (where the app password goes) run at the full-route spot mail-account; ms_account_id and provider never change on the narrow login',
  },
  'public.emails': {
    update: ['is_read', 'is_starred', 'updated_at'],
    delete: false,
    why: 'measured (round 8): UPDATE by system:http:admin-area',
  },
  'public.embedding_cache': {
    insert: true,
    update: [],
    delete: false,
    why: 'measured (round 8): INSERT by system:http:admin-area',
  },
  'public.embedding_config': {
    update: ['backup_enabled', 'backup_label', 'last_failover_at', 'primary_label', 'updated_at'],
    delete: false,
    why: "measured (round 8): INSERT, UPDATE by system:http:admin-area. The row made (an upsert), and the keys and base URLs of its routes, run at the full-route spot model-route. Round 14 (DB LOW-4): its providers, model and dimensions (where every embed goes and what it costs) and its knobs (extraction concurrency and time budget, local batch and timeout: the spend rate) off the list, at model-route; its labels (display only) and a backup switched off stay. Round 14c (the scan's open list traced): last_failover_at, the stamp a search or recall in a login's turn sets when the backup answered (stampFailover through systemDb, narrow in a scope; its catch hid the refusal)",
  },
  'public.maintenance_runs': {
    update: ['state', 'finished_at', 'summary'],
    delete: false,
    why: "measured (round 14b, the read sweep): UPDATE by system:http:admin-area. GET /api/debug/maintenance settles a run whose process died (reapStaleRuns: a 'running' row older than every surface's timeout to 'failed', its finish and summary); refused on the narrow exit before (a read row no sweep sent). A run row is made by the maintenance CLI on its own pool, never by narrow work; the cron guard (hasRecentCronRun) reads any state, so a settle cannot re-arm a run",
  },
  'public.heartbeat_fires': {
    insert: true,
    update: [],
    delete: false,
    why: 'measured (round 8): INSERT by system:admin-area, system:http:admin-area',
  },
  'public.heartbeats': {
    update: [
      'completion_reason',
      'fire_count',
      'last_fired_at',
      'next_fire_at',
      'status',
      'updated_at',
    ],
    delete: true,
    why: 'measured (round 8): INSERT, UPDATE, DELETE by system:admin-area, system:http:admin-area. A heartbeat made, or its maker, schedule, assistant or skill changed, runs at the full-route spot heartbeat-maker; next_fire_at, fire_count, last_fired_at and status are the bookkeeping of a fire (its schedule, maker, cooldown and limit never). Round 12: 0321 holds the books one way on the narrow role (fire_count only up, last_fired_at and next_fire_at only forward, next_fire_at never set again from NULL, status never back to active); its state (a prompt input), a resume and a snooze run at heartbeat-maker',
  },
  'public.microsoft_config': {
    update: ['client_id', 'tenant', 'updated_at'],
    delete: true,
    why: 'measured (round 8): UPDATE, DELETE by system:http:admin-area. Its redirect URI and the row made run at the full-route spot tool-config',
  },
  'public.ms_accounts': {
    update: ['last_sync_error', 'updated_at'],
    delete: true,
    why: 'measured (round 8): UPDATE, DELETE by system:http:admin-area. An account connected and its tokens rotated (the OAuth callback, a token refresh) run at the full-route spot ms-account (round 13c)',
  },
  'public.ms_drives': {
    update: ['delta_link', 'enabled', 'updated_at'],
    delete: false,
    why: 'measured (round 8): UPDATE by system:http:admin-area. A drive found (discoverDrives) runs at the full-route spot ms-account, a drive switched on at feed-enable (round 13c, 13b)',
  },
  'public.oauth_clients': {
    update: [],
    delete: true,
    why: 'measured (round 8): DELETE by system:http:admin-area',
  },
  'public.pdf_passwords': {
    insert: true,
    update: [],
    delete: true,
    why: 'measured (round 8): INSERT, DELETE by system:http:admin-area',
  },
  'public.pending_tool_calls': {
    update: ['decided_at', 'error', 'executed_at', 'result', 'status', 'updated_at'],
    delete: false,
    why: 'measured (round 8): INSERT, UPDATE by a login turn, system:admin-area, system:http:admin-area. A call parked runs at the full-route spot pending-park: the narrow login may only decide one (status and result), never make or swap one',
  },
  'public.provider_alerts': {
    insert: true,
    update: [
      'code',
      'error_count',
      'failing_since',
      'last_error_at',
      'last_probe_at',
      'model',
      'next_probe_at',
      'paused',
      'permanent',
      'probe_attempts',
      'provider',
      'reason',
      'resolved_at',
      'updated_at',
      'visible',
    ],
    delete: false,
    why: "measured (round 8, the statement log in round 9): INSERT by a login turn, and the upsert's SET (an INSERT ... ON CONFLICT DO UPDATE needs UPDATE on every column its SET names, a conflict or not) and the probe's stamps. An outage record: its provider and model name what failed, never a route; paused holds the extract queue (availability only, no right)",
  },
  'public.push_subscriptions': {
    update: ['last_push_at'],
    delete: true,
    why: "measured (round 8): DELETE by system:http:admin-area, system:http:login-self (0328: never a device of the owner or an Admin user, nor one with no login: those at the spot login-credential, push/store.ts devicesDelete); last_push_at is the delivery's stamp (markPushed). A device subscribed (its INSERT, the upsert's login, owner and token) runs at the full-route spot push-device (round 9)",
  },
  'public.push_prefs': {
    insert: true,
    update: ['assistant_messages', 'approvals'],
    delete: false,
    why: "measured (round 10, the area sweep's login-self row PUT /api/push/preferences: refused before, never driven): the owner's push toggles, one memory-core-wide row (updatePushPrefs, an upsert on the singleton: INSERT and UPDATE of what its SET names). Which kinds of push go out: no login, maker or destination column",
  },
  'public.ms_drive_scopes': {
    insert: true,
    update: [],
    delete: true,
    why: "measured (round 9, the statement log: no row trigger saw it, the delete failed first): the connectors area replaces a drive's scope set (setDriveScopes: delete then insert, in one transaction). Which folders of a drive the memory core already reads are ingested: no login, maker or destination column",
  },
  'public.sandboxes': {
    update: ['last_used_at', 'status'],
    delete: true,
    why: 'measured (round 8): INSERT, UPDATE, DELETE by system:admin-area, system:http:admin-area. Round 12: a sandbox made (its maker, created_by) runs at the full-route spot sandbox-make: with INSERT and DELETE the narrow login could put a deleted sandbox back under another maker',
  },
  'public.skills': {
    update: ['updated_at'],
    delete: true,
    why: 'measured (round 8): INSERT, UPDATE, DELETE by system:http:admin-area. A skill made, or its instructions or any other column changed, runs at the full-route spot skill-text',
  },
  'public.tailscale_config': {
    insert: true,
    update: [
      'auth_key_enc',
      'hostname',
      'key_version',
      'last_activated_at',
      'masked',
      'updated_at',
    ],
    delete: true,
    why: "measured (round 8): UPDATE, DELETE by system:http:admin-area. Round 14c (the scan's open list traced): the first key saved (POST /api/network/key inserts the row) and an activation (POST /api/network/activate stamps last_activated_at) on the settings area's narrow exit; the insert names no column the update and delete did not already hold",
  },
  'public.telegram_accounts': {
    update: ['enabled', 'updated_at'],
    delete: false,
    why: 'measured (round 8): UPDATE by system:http:admin-area',
  },
  'public.tool_result_chunks': {
    insert: true,
    update: [],
    delete: false,
    why: 'measured (round 8): INSERT by a login turn',
  },
  'public.tool_results': {
    insert: true,
    update: ['chunked'],
    delete: false,
    why: "measured (round 8): UPDATE by a login turn. Round 13b (item G): a turn's spilled result is inserted on its narrow exit too (tool-results.ts, systemDb in the turn's scope); its id is the turn's own random handle, read back only by the turn that holds it",
  },
  'public.turn_stream_buffer': {
    insert: true,
    update: [],
    delete: true,
    why: "round 13b (item G): a turn's live stream events (turn-stream publish.ts, systemDb in the turn's scope: the narrow route with the switch on) and the expired ones' cleanup at a turn's start; a replay buffer the browser reads, never a prompt",
  },
  'public.tools': {
    update: ['updated_at'],
    delete: true,
    why: 'measured (round 8): INSERT, UPDATE, DELETE by system:admin-area, system:http:admin-area. A tool made (its handler) and its external access run at the full-route spot tool-config',
  },
  'public.trace_steps': {
    insert: true,
    update: ['duration_ms', 'error', 'finished_at', 'meta', 'output', 'status'],
    delete: false,
    why: 'measured (round 8): INSERT, UPDATE by a login turn, an assistant turn, assistant, system:http:admin-area',
  },
  'public.traces': {
    insert: true,
    update: [
      'cost_micro_usd',
      'data',
      'duration_ms',
      'error',
      'finished_at',
      'status',
      'step_count',
      'tokens_cache_read',
      'tokens_embed',
      'tokens_in',
      'tokens_out',
    ],
    delete: false,
    why: "measured (round 8): INSERT, UPDATE by a login turn, system:admin-area, system:http:admin-area. No DELETE: the one delete (integrity landed.ts, a node's traces with the node) runs at the spot integrity-delete. Nothing decides from a trace: the member token budget reads the turn ledger's own tokens (0327), which the narrow role may not write",
  },
});

/**
 * Columns no narrow UPDATE may name, on any table: who a row belongs to, acts for or was made by, where it sends a
 * key or a call, what it runs and with what, and what it grants. A write
 * that needs one runs at a full-route spot or a definer with its own check
 * (NARROW_WRITES' header). The exceptions are the one-way columns 0319
 * holds on the narrow role (a release only: agents.assigned_user_id and
 * mantle_peers.acts_as_login_id only to NULL), listed in NARROW_ONE_WAY_HELD.
 */
export const NARROW_NEVER_UPDATE: readonly string[] = Object.freeze([
  'id',
  'login_id',
  'owner_id',
  'agent_id',
  'workspace_id',
  'user_id',
  'actor_id',
  'created_by',
  'configured_by',
  'assigned_user_id',
  'acts_as_login_id',
  'redeemed_login_id',
  'integration',
  'handler',
  'requires_confirm',
  'external_access',
  'base_url',
  'backup_base_url',
  'primary_base_url',
  'api_key_id',
  'backup_api_key_id',
  'primary_api_key_id',
  'redirect_uri',
  'redirect_uris',
  'channel_id',
  'token_id',
  'relay_url',
  'root_path',
  'kind',
  'elevated',
  'origin',
  'tool_slug',
  'payload',
  'args',
  'instructions',
  'brain_id',
  'role',
  'slug',
  'tool_slugs',
  'tool_group_slugs',
  'admin_only',
  'member_slugs',
  'node_id',
  'node_type',
  'password_hash',
  'email',
  'is_owner',
  'contact_id',
]);

/** Per table, more columns no narrow UPDATE may name: a run's or a pending
 *  call's state (a run executes; an approval is the Admin's), a
 *  heartbeat's schedule (when it fires, as whom). */
export const NARROW_NEVER_UPDATE_TABLE: Readonly<Record<string, readonly string[]>> = Object.freeze(
  {
    'public.runs': ['status', 'paused_at', 'budget_micro_usd', 'item_cap', 'root_item_id'],
    'public.run_items': ['state', 'side_effecting', 'retry_policy', 'deadline_at', 'model'],
    'public.heartbeats': [
      'schedule',
      'schedule_kind',
      'earliest_at',
      'quiet_hours',
      'cooldown_minutes',
      'min_idle_minutes',
      'max_fires',
      'agent_slug',
      'skill_slug',
      'surface',
      'state',
    ],
    // What an assistant or AI worker runs: its prompt, persona
    // notes and skill list, as a skill's instructions (skill-text).
    // Round 13b (item C): and how far it runs, the JSON columns of its
    // limits and an AI worker's extraction prompt (memory_config, params).
    'public.agents': ['system_prompt', 'persona_notes', 'skill_slugs', 'memory_config', 'params'],
    'public.ai_workers': ['system_prompt', 'params'],
    // Where an account's mail comes from and goes: mail-account.
    'public.email_accounts': [
      'ms_account_id',
      'provider',
      'imap_host',
      'imap_port',
      'smtp_host',
      'smtp_port',
      'imap_config_enc',
      'branch_path',
      'ingest_policy',
      'address',
    ],
  },
);

/** The one-way columns 0319 holds on the narrow role (only a release): the
 *  only NARROW_NEVER_UPDATE names a narrow UPDATE may list. */
export const NARROW_ONE_WAY_HELD: readonly string[] = Object.freeze([
  'public.agents.assigned_user_id',
  'public.mantle_peers.acts_as_login_id',
]);

/** Tables no narrow INSERT may reach: a row
 *  there is executed (a run, a run item, a heartbeat, a tool, a skill's
 *  instructions), decided (a pending call), grants (an assistant, a tool
 *  group, a channel, a bot) or lets a device or a client in. Their inserts
 *  run at a full-route spot or a definer. */
export const NARROW_NEVER_INSERT: readonly string[] = Object.freeze([
  'public.runs',
  'public.run_items',
  'public.pending_tool_calls',
  'public.heartbeats',
  'public.skills',
  'public.tools',
  'public.tool_groups',
  'public.agents',
  'public.agent_groups',
  'public.ai_workers',
  'public.channels',
  'public.telegram_accounts',
  'public.telegram_chats',
  'public.push_subscriptions',
  'public.push_instance',
  'public.oauth_clients',
  'public.spaces',
  'public.space_fold_items',
  'public.brain_identity',
  'public.doc_collections',
  'public.embedding_config',
  'auth.users',
  'public.access_keys',
  'public.oauth_auth_codes',
  'public.oauth_access_tokens',
  'public.mobile_tokens',
  'public.pairing_codes',
  'public.member_invites',
  'public.mantle_peers',
  'public.peer_shares',
  'public.peer_share_scopes',
  // An account made (its branch path and ingest policy), a
  // sandbox made (its maker) and a vault key made (its service: a delete
  // and reinsert of the same id under another service reused the seal,
  // which binds the id only; model-route).
  'public.email_accounts',
  'public.sandboxes',
  'public.api_keys',
]);

/**
 * Tables the narrow role may INSERT into and DELETE from whose rows carry
 * a column NARROW_NEVER_UPDATE names (a maker, a login, a destination, a
 * sealed value): a delete then an insert of the same id would change that
 * column without an UPDATE (the
 * delete-then-reinsert class). Each is listed with why it gives nothing;
 * runtime-role.test.ts fails on one not listed.
 */
export const NARROW_REINSERT_HELD: Readonly<Record<string, string>> = Object.freeze({
  'public.messenger_reactions':
    "a login's own reaction on a message of a chat it is in (the messenger module checks the participant row first); a delete and reinsert gives nothing a plain insert does not: a reaction opens no chat and grants no right (row security keys every read on the participant row)",
  'public.messenger_favourites':
    "a login's own pin of its chat list (a conversation it is in, an agent it may chat with, checked by the messenger module); a delete and reinsert gives nothing a plain insert does not: a pin opens no chat and grants no right",
  'public.tailscale_config':
    "its sealed auth key and every other column were already the narrow login's to update (the settings area sets the key); a delete and insert again gives nothing an update does not",
  'public.calendar_accounts':
    "the calendar area adds the owner's feed (INSERT measured), so a delete and reinsert gives the narrow login nothing a plain insert does not: a feed brings content in, never a right, and its owner_id is the memory core's (named for S7c's signed acting login)",
  'public.turn_stream_buffer':
    "a turn's live stream events (INSERT measured, round 13b): a delete and reinsert gives the narrow login nothing a plain insert does not: an event replays to the browser of the turn's owner, never a prompt or a right, and expires within 15 minutes. A buffered `ui-call` event is a command for the person's window (docs/agent-ui.md), and its arguments hold the text the agent types and its captions: the buffer keeps them for those 15 minutes, for a reconnecting window of the turn's own login",
  'public.pdf_passwords':
    'the owner stores a PDF password (INSERT measured), so a delete and reinsert gives nothing a plain insert does not: it opens a PDF the memory core already holds, never a right',
});

/**
 * What the measured narrow writes still name that the rules above refuse,
 * with the spot or definer each moves to. Each is granted until its
 * move lands (the product writes it on the narrow route today, measured);
 * runtime-role.test.ts holds this list to shrink only, and NARROW_WRITES
 * to name nothing else the rules refuse.
 */
export const NARROW_MOVES_LEFT: Readonly<Record<string, string>> = Object.freeze({});

/** Whether the narrow role may do `op` on `table` (and, for an UPDATE, on
 *  every one of `columns`), from NARROW_WRITES: the one place a caller asks
 *  whether a write needs its full-route spot. */
export function narrowMayWrite(
  table: string,
  op: 'insert' | 'update' | 'delete',
  columns: readonly string[] = [],
): boolean {
  const w = NARROW_WRITES[table.includes('.') ? table : `public.${table}`];
  if (!w) return false;
  if (op === 'insert') return w.insert === true;
  if (op === 'delete') return w.delete;
  return columns.every((c) => w.update.includes(c));
}

/** A table name that reads as a credential or a right: it must be in
 *  NARROW_CREDENTIAL_TABLES (access-matrix.test.ts). */
export const CREDENTIAL_NAME =
  /(secret|password|token|_keys?$|api_key|signin|_codes?$|invite|oauth|_accounts$|_config$|peer|subscription|^auth\.users$)/;

/** A row rule migrate makes (TableAccess.read). */
export type ReadRule = { item: string } | { map: string } | { manage: string } | 'admin';

/**
 * What an operation on a row asks of the row's item (mantle_check_row,
 * migration 0280): edit (a Moderator of its home, or a grant with Write
 * on), manage (a Moderator of its home), admin (the scope holds the Admin
 * workspace: an Admin user), appdata (an app's data: edit, and while the app
 * is Informational an Admin scope too: docs/actors.md, "Who may do what"), link (a public
 * link: edit, an app's or a canvas's manage, mantle_link_needs_manage) or link_close (a link closed: link, or an
 * Admin user with the users area). 'system': only the brain writes it.
 */
export type EditNeed = 'edit' | 'manage' | 'admin' | 'appdata' | 'link' | 'link_close';

/** A table's edit checks (TableAccess.editCheck). Only what the write check
 *  (writeCheck, 0278) does not already ask. */
export type EditCheck = {
  /** The column naming the row's item (a node id), or 'self' on nodes. */
  item: string;
  /** The table that names the item: a Recall card's or revision's map_id
   *  is a recall_maps id, whose node_id is the item. */
  via?: 'recall_maps';
  insert?: EditNeed;
  update?: EditNeed;
  delete?: EditNeed;
  /** UPDATE: a change to one of these columns needs this. 'rest': every
   *  column of the table (read from the catalog at migrate, so a column a
   *  later migration adds is in it: deny by default) not named in another
   *  group or in `free`. */
  columns?: Partial<Record<EditNeed | 'system', readonly string[] | 'rest'>>;
  /** Columns a change of which needs nothing more than the operation's
   *  need (kept out of 'rest'). */
  free?: readonly string[];
  /** A column whose change TO this value needs nothing more (a narrowing:
   *  an app lowered to team level, an embedding cleared). On INSERT, a
   *  value other than this needs its group's need (not for 'system'). */
  safe?: Readonly<Record<string, string | boolean | null>>;
  /** nodes: the keys of mantle_node_derived_keys() in data are the brain's:
   *  a write may clear one, never set or change one. */
  derivedKeys?: true;
};

/** The draft columns of the item tables. The workspace role reads them: an
 *  Admin user's editor reads the draft, and every reader
 *  asks for it only for an item the user may edit (draftColumn,
 *  draft-read.ts: the rule is in the query). */
export const DRAFT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  'public.pages': ['draft_doc', 'draft_updated_at', 'draft_rev'],
  'public.draws': ['draft_scene', 'draft_updated_at', 'draft_rev'],
  'public.tables': ['draft_data', 'draft_updated_at', 'draft_rev', 'draft_path'],
  'public.apps': ['draft_source', 'draft_updated_at', 'draft_updated_by', 'draft_build'],
};

/** Columns the workspace role may never read, whatever the matrix says. */
export const NEVER_GRANTED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  'auth.users': ['password_hash', 'email'],
};

/** What the workspace role may SELECT on `t`. */
export function userReadFor(t: TableAccess): LimitedRead {
  const read = t.user ?? 'none';
  if (!t.drafts) return read;
  if (!Array.isArray(read)) throw new Error(`${t.table}: drafts needs named columns`);
  return [...(read as readonly string[]), ...(DRAFT_COLUMNS[t.table] ?? [])];
}

/** What the write role may INSERT and UPDATE on `t` (a write table): what
 *  the workspace role reads, less the `derived` columns. */
export function writeColumnsFor(t: TableAccess): LimitedRead {
  const read = userReadFor(t);
  if (!t.derived?.length) return read;
  if (!Array.isArray(read)) throw new Error(`${t.table}: derived needs named columns`);
  const cols = read as readonly string[];
  const derived = new Set(t.derived);
  for (const c of derived) {
    if (!cols.includes(c)) throw new Error(`${t.table}: derived column ${c} is not read`);
  }
  return cols.filter((c) => !derived.has(c));
}

const none = (table: string, writer: Writer = 'admin'): TableAccess => ({ table, writer });

/**
 * A table the workspace role reads whole (an Admin user's screens run in
 * its scope). Its row rule is in migration 0265: rows that
 * follow an item the scope reads, or (graph, documentation collections)
 * only a scope that holds the Admin workspace.
 */
const userOnly = (table: string, writer: Writer = 'admin'): TableAccess => ({
  table,
  writer,
  user: 'all',
});

/** The nodes columns a login's edit changes: the write check asks
 *  edit of each change, the guards keep the derived ones (home_ws,
 *  read_ws, write_ws, login_id) and a kind never changes on the role. Every
 *  other column is the brain's (editCheck 'rest'). */
export const NODE_EDIT_COLUMNS: readonly string[] = [
  'title',
  'slug',
  'data',
  'path',
  'parent_id',
  'tags',
  'type',
  'salience',
  'superseded_by',
  'superseded_reason',
  'updated_at',
  'home_ws',
  'read_ws',
  'write_ws',
  'login_id',
];

/** An app's code: a Moderator of its home changes it (docs/actors.md, "Who may do what"). */
export const APP_CODE_COLUMNS: readonly string[] = [
  'source',
  'source_text',
  'draft_source',
  'draft_updated_at',
  'draft_updated_by',
  'manifest',
  'draft_build',
  'published_build',
  'version',
  'restored_from_seq',
  'adopted_from',
  'adopted_next_version',
];

/** An app's switches and author (Admin users only):
 *  trust its tools (author_level), MCP access, data read only
 *  (Informational), and who made it. */
export const APP_SWITCH_COLUMNS: readonly string[] = [
  'author_level',
  'author_ceiling_seen',
  'mcp_access',
  'data_read_only',
  'author_login_id',
];

export const ACCESS_MATRIX: readonly TableAccess[] = [
  // ── Brain content: what the scope's workspaces hold (0242) ────────────────
  {
    table: 'public.nodes',
    user: 'all',
    writer: 'content',
    writeCheck: { kind: 'self' },
    // The columns an edit changes (the write check asks edit; the
    // guards keep the derived ones); every other column is the brain's
    // (deny by default), an embedding only cleared; the derived keys of
    // data only cleared.
    editCheck: {
      item: 'self',
      free: NODE_EDIT_COLUMNS,
      columns: { system: 'rest' },
      safe: { embedding: null },
      derivedKeys: true,
    },
  },
  {
    table: 'public.content_chunks',
    read: { item: 'node_id' },
    user: 'all',
    writer: 'content',
    writeCheck: { kind: 'edit', item: 'node_id' },
  },
  {
    table: 'public.content_chunk_windows',
    read: { item: 'node_id' },
    user: 'all',
    writer: 'content',
    writeCheck: { kind: 'edit', item: 'node_id' },
  },
  {
    table: 'public.facts',
    user: 'all',
    writer: 'content',
    writeCheck: { kind: 'edit', item: 'source_node_id' },
  },
  {
    table: 'public.pages',
    read: { item: 'node_id' },
    writeCheck: { kind: 'edit', item: 'node_id' },
    editCheck: { item: 'node_id', delete: 'manage' },
    user: ['node_id', 'doc', 'doc_text', 'version', 'created_at', 'updated_at'],
    drafts: true,
    writer: 'content',
  },
  {
    table: 'public.draws',
    read: { item: 'node_id' },
    writeCheck: { kind: 'edit', item: 'node_id' },
    editCheck: { item: 'node_id', delete: 'manage' },
    drafts: true,
    user: [
      'node_id',
      'scene',
      'scene_text',
      'scene_svg',
      'file_refs',
      'version',
      'svg_engine',
      'created_at',
      'updated_at',
    ],
    writer: 'content',
  },
  // A Present canvas (0332): the draw rules, with no draft (a save is live).
  {
    table: 'public.presents',
    read: { item: 'node_id' },
    writeCheck: { kind: 'edit', item: 'node_id' },
    editCheck: { item: 'node_id', delete: 'manage' },
    user: 'all',
    writer: 'content',
  },
  // Its last ten sources: written and pruned by an edit of the canvas.
  {
    table: 'public.present_revisions',
    read: { item: 'node_id' },
    writeCheck: { kind: 'edit', item: 'node_id' },
    editCheck: { item: 'node_id', delete: 'edit' },
    user: 'all',
    writer: 'content',
  },
  {
    table: 'public.tables',
    read: { item: 'node_id' },
    writeCheck: { kind: 'edit', item: 'node_id' },
    editCheck: { item: 'node_id', delete: 'manage' },
    drafts: true,
    user: [
      'node_id',
      'data',
      'data_text',
      'version',
      'storage_path',
      'size_bytes',
      'shape_hash',
      'engine_version',
      'stats',
      'created_at',
      'updated_at',
    ],
    writer: 'content',
  },
  // Every column: an Admin user's app screens read them all; drafts only
  // where the user may edit (draftColumn). The code needs manage (a
  // Moderator of the app's home), the three switches and the author need
  // an Admin user; lowering the tool level to team is always allowed
  // (docs/actors.md, "Who may do what").
  {
    table: 'public.apps',
    read: { item: 'node_id' },
    user: 'all',
    writer: 'content',
    writeCheck: { kind: 'edit', item: 'node_id' },
    editCheck: {
      item: 'node_id',
      insert: 'manage',
      delete: 'manage',
      columns: { manage: APP_CODE_COLUMNS, admin: APP_SWITCH_COLUMNS },
      safe: {
        author_level: 'team',
        author_ceiling_seen: true,
        mcp_access: false,
        data_read_only: false,
      },
    },
  },
  // An app's data (while Informational is on, Admin users only:
  // docs/actors.md, "Who may do what").
  {
    table: 'public.app_databases',
    read: { item: 'app_node_id' },
    user: 'all',
    writer: 'content',
    writeCheck: { kind: 'edit', item: 'app_node_id' },
    editCheck: { item: 'app_node_id', insert: 'appdata', update: 'appdata', delete: 'manage' },
  },

  // ── Personal spaces ─────────────────────────────────────────────────────
  // Read and written on the admin pool only.
  none('public.space_items', 'content'),
  none('public.space_item_bundles', 'content'),
  // Read only through mantle_is_brain_space() (security definer).
  userOnly('public.spaces'),
  // The accepted snapshot a member author reads (0183): the admin pool
  // serves it with the author rule in the query (member-accepted.ts).
  none('public.accepted_snapshots'),
  // The snapshot store's tombstones: written by definer
  // triggers, read and cleared by the store sweep on the system pool.
  none('public.store_tombstones'),
  none('public.space_uploads', 'content'),
  none('public.space_submissions', 'content'),
  none('public.client_comment_ledger', 'content'),

  // ── Configuration the turn loop reads (no per-row secrecy) ────────────────
  // The workspace role: an assistant of a workspace in the scope
  // or a helper; tool groups never adminOnly outside Admin, connectors only
  // as a resource of a workspace in the scope.
  { table: 'public.agents', user: 'all', writer: 'admin' },
  { table: 'public.tools', user: 'all', writer: 'admin' },
  { table: 'public.tool_groups', user: 'all', writer: 'admin' },
  { table: 'public.skills', user: 'all', writer: 'admin' },
  { table: 'public.embedding_config', user: 'all', writer: 'admin' },
  { table: 'public.ai_workers', user: 'all', writer: 'admin' },
  // Read: its own login's row and the brain's, every row only in an Admin
  // scope. Write: its own row, and the brain's only for a login whose scope
  // holds the Settings area; a member's turn never changes the brain's row
  // (docs/actors.md, "Who may do what").
  {
    table: 'public.profiles',
    user: 'all',
    userRule: 'own-login',
    writeRule: 'own-login',
    writer: 'content',
  },
  // mantle_brain_id() reads the anchor row; nothing else of a login.
  { table: 'auth.users', user: ['id', 'is_owner', 'created_at'], writer: 'admin' },

  // ── Infrastructure: written through systemDb, never read by a viewer ─────
  userOnly('public.traces', 'system'),
  // Embedding / extraction outages (0230): written by the embedder and the
  // extract queue on the admin pool, read by admin routes only.
  none('public.provider_alerts', 'system'),
  // The service gateway (0358, docs/gateway.md): its services are written by
  // the connectors area at the full-route spot tool-config (where calls go,
  // as a tool group's integration), its call log by the gateway process
  // outside every scope. A narrow exit reads them only.
  { ...none('public.gateway_services'), narrow: 'read' },
  { ...none('public.gateway_calls', 'system'), narrow: 'read' },
  // The state of a pipeline (0373, 0375, docs/pipelines.md): what an
  // Admin user with the settings area changed (PATCH /api/pipelines/:id,
  // pipeline_set), read by pipelineStateOf in a request, a turn and an
  // extract (packages/content/src/pipeline-state.ts, systemDb).
  none('public.pipeline_state'),
  none('public.trace_steps', 'system'),
  // The per-login stores: the workspace role reads its own
  // login's rows of the workspaces in its scope.
  { ...none('public.tool_results', 'system'), user: 'all' },
  none('public.tool_result_chunks', 'system'),
  { ...none('public.pending_tool_calls', 'system'), user: 'all' },
  none('public.turn_stream_buffer', 'system'),
  none('public.audit_log', 'system'),
  { ...userOnly('public.app_access_log', 'system'), read: { item: 'app_node_id' } },
  none('public.team_access_log', 'system'),
  // The MCP call log (0345, Journal v3 J8): written by the one MCP gateway
  // through systemDb (mcp-call-log.ts), read by its row rule: a login's own
  // rows only; an Admin user, too, reads only its own.
  userOnly('public.mcp_calls', 'system'),
  // The agent UI channel's calls (0363, docs/agent-ui.md): written through
  // systemDb (ui-calls.ts), read by its row rule: a login's own rows only.
  userOnly('public.ui_calls', 'system'),
  // The member turn ledger (0182): written only by its two definers
  // (0326, the request's or chat's own login from the identity gateway),
  // which the runtime role runs; it reads the table, never writes it.
  { ...none('public.member_turn_ledger', 'system'), runtime: 'read' },
  none('public.embedding_cache', 'system'),
  // The answer cache (0392, docs/provider-http.md "Kept answers"): the paid
  // AI answers of queue work, read and written by @mantle/db answer-cache.ts
  // on the system pool outside every scope, as embedding_cache.
  none('public.ai_answer_cache', 'system'),
  none('public.assistant_read_cursors', 'system'),
  // Per-login pins and opens of the item tree (docs/folder-tree.md): each
  // login's own, the owner's and every member's (Recent, Most used, the
  // opens of a mini app or a Present). A login's scoped write of its own
  // marks stays on the system pool (scopedSystemWrite; the writers are
  // packages/content/src/tree/marks.ts, tree/apps-nav.ts and app-nav.ts).
  {
    ...userOnly('public.item_marks', 'admin'),
    scopedSystemWrite: "own marks: actor_id is the caller's login; the node is read in scope first",
  },
  // The canvas data store (0338, DWG phase 7a): a Present canvas's small
  // JSON values. Read by its row rule (a canvas the scope reads: `shared`,
  // the login's own `mine`, or everyone's with Write on the canvas); written
  // only by its two definers (mantle_canvas_data_put and _delete, 0338),
  // called in the login's own scope, which hold the rights and the caps.
  // The runtime role reads it, never writes it.
  { ...userOnly('public.canvas_data', 'admin'), runtime: 'read' },
  none('public.sync_runs', 'system'),
  none('public.maintenance_runs', 'system'),
  none('public.heartbeat_fires', 'system'),
  { ...none('public.runs', 'system'), user: 'all' },
  { ...none('public.run_items', 'system'), user: 'all' },
  // This brain's own id (0226): written once by its migration, read by
  // whoami and the push worker on the admin pool.
  none('public.brain_identity', 'system'),
  none('public.push_instance', 'system'),
  none('public.push_prefs', 'system'),
  none('public.push_subscriptions', 'system'),
  none('public.push_login_prefs', 'system'),
  // The messenger (0335): written by @mantle/content/messenger on the system
  // pool, read by the role under the participant rule
  // (mantle_messenger_seq_cap): no Admin exception, a left participant up to
  // left_seq. Favourites are the login's own. Not the conversation's tail
  // nor anyone's cursors, mute or leave (0336): a login reads its own rows,
  // with the tail capped at its leave, through mantle_messenger_mine, and
  // the room's people as it may see them through mantle_messenger_people.
  {
    ...none('public.messenger_conversations', 'system'),
    user: [
      'id',
      'owner_id',
      'kind',
      'title',
      'picture_attachment_id',
      'icon',
      'color',
      'info',
      'handle',
      'intake',
      'announcements',
      'workspace_id',
      'agent_id',
      'direct_key',
      'remote',
      'created_by',
      'created_at',
      'archived_at',
    ],
  },
  {
    ...none('public.messenger_participants', 'system'),
    user: [
      'id',
      'conversation_id',
      'kind',
      'login_id',
      'agent_id',
      'admin',
      'joined_at',
      'added_by',
    ],
  },
  { ...none('public.messenger_messages', 'system'), user: 'all' },
  { ...none('public.messenger_attachments', 'system'), user: 'all' },
  { ...none('public.messenger_reactions', 'system'), user: 'all' },
  { ...none('public.messenger_favourites', 'system'), user: 'all' },
  // "Online" (0335): the messenger stream's heartbeat, read on the system pool.
  none('public.login_presence', 'system'),
  // Calls (0342): written by @mantle/content/messenger-calls on the system
  // pool; a call and its stays read by the role as the call's own "call
  // started" line is (started_seq under the participant rule). The replay
  // guard is the system's alone.
  { ...none('public.messenger_calls', 'system'), user: 'all' },
  { ...none('public.messenger_call_participants', 'system'), user: 'all' },
  none('public.messenger_call_webhooks', 'system'),
  // A public link: edit of its item, an app's or a canvas's manage;
  // closing it (revoked_at, or the row deleted) also an Admin user with the
  // users area. Its view counter is the brain's (a named read-path write).
  {
    table: 'public.shares',
    read: { item: 'node_id' },
    user: 'all',
    writer: 'content',
    editCheck: {
      item: 'node_id',
      insert: 'link',
      delete: 'link_close',
      columns: { link_close: ['revoked_at'], link: 'rest' },
    },
  },

  // ── Admin only: the private corpus, credentials, the owner's own memory ───
  none('public.api_keys'),
  // Sealed values (0400): the two secret definers only; the narrow role
  // holds no right on it (NARROW_CREDENTIAL_TABLES).
  { ...none('public.secrets'), narrow: 'none' },
  none('public.pdf_passwords'),
  userOnly('public.emails', 'admin'),
  none('public.email_accounts'),
  userOnly('public.email_attachments', 'admin'),
  none('public.telegram_accounts'),
  none('public.telegram_chats'),
  none('public.telegram_messages'),
  none('public.calendar_accounts'),
  none('public.ms_accounts'),
  none('public.ms_drives'),
  none('public.ms_drive_items'),
  none('public.ms_drive_scopes'),
  none('public.microsoft_config'),
  none('public.tailscale_config'),
  none('public.oauth_clients'),
  none('public.oauth_auth_codes'),
  none('public.oauth_access_tokens'),
  none('public.mobile_tokens'),
  // Inbound API keys (0232): hashes of live secrets, admin pool only.
  none('public.access_keys'),
  none('public.pairing_codes'),
  none('public.member_invites'),
  // Company sign-in (0349): which provider account signs in as a login,
  // and the outside mark. Written at the full-route spot oidc-link only.
  { ...none('public.oidc_signin_links'), narrow: 'read' },
  { ...none('public.oidc_login_state'), narrow: 'read' },
  { ...none('public.oidc_mode_state'), narrow: 'read' },
  // The one-time codes of company sign-in (0350): issued and spent at the
  // full-route spot oidc-link only.
  { ...none('public.oidc_handoff_codes'), narrow: 'none' },
  // What the setup screen stored (0361): read and written at the full-route
  // spot oidc-link only.
  { ...none('public.sso_setup'), narrow: 'none' },
  // An optional service's state (0380): the Sync sidecar's sealed accounts,
  // feeds and cursors, read and written by the sidecar routes on the system
  // pool only.
  { ...none('public.service_state', 'system'), narrow: 'none' },
  // The Sync service's file map (0382): which file node each drive item
  // became, read and written by the sidecar routes on the system pool only.
  none('public.sync_items', 'system'),
  // SCIM user provisioning (0359): the logins the identity provider
  // manages. Written at the full-route spot login-credential only.
  { ...none('public.scim_users'), narrow: 'read' },
  // Control Center (0364, docs/control-center.md). control_disables, on
  // every box: the CC's disable markers, written at the full-route spot
  // login-credential only. The other four on the CC only: written by the
  // Admin's Fleet routes and tools and by the control service, all through
  // one gateway at the full-route spot control-center (control-center.ts).
  { ...none('public.control_disables'), narrow: 'read' },
  { ...none('public.control_boxes'), narrow: 'read' },
  { ...none('public.control_bans'), narrow: 'read' },
  { ...none('public.control_results'), narrow: 'read' },
  { ...none('public.control_service'), narrow: 'read' },
  { ...none('public.control_broadcasts'), narrow: 'read' },
  // The Switchboard (0422, docs/switchboard.md): the box's link, the people
  // of the other boxes and what waits to go out; on the hub's box its boxes
  // and their queue. Read through the messenger and the Fleet screen on the
  // system pool, never by the role.
  { ...none('public.switchboard_link'), narrow: 'read' },
  { ...none('public.switchboard_people'), narrow: 'read' },
  none('public.switchboard_outbox', 'system'),
  { ...none('public.switchboard_boxes'), narrow: 'read' },
  { ...none('public.switchboard_queue'), narrow: 'none' },
  // The lowering guard's marks and the client request ledger (0197): the
  // tool loop and client_request_create write them as the system.
  none('public.client_sourced_nodes', 'system'),
  none('public.conversation_taints', 'system'),
  none('public.client_request_filings', 'system'),
  none('public.mantle_peers'),
  // The peer shares carry both guards since 0275 (a write names its actor).
  { ...none('public.peer_shares'), guard: 'all' },
  none('public.peer_share_scopes'),
  { ...none('public.assistant_messages'), user: 'all' },
  // Chat archive threads (0231): time ranges over assistant_messages, admin pool.
  { ...none('public.chat_threads'), user: 'all' },
  { ...userOnly('public.entities', 'content'), read: 'admin' },
  { ...userOnly('public.entity_edges', 'content'), read: 'admin' },
  { ...userOnly('public.entity_merge_dismissals', 'admin'), read: 'admin' },
  // The embed edges (0208): written by triggers, read on the admin pool.
  none('public.node_embeds', 'content'),
  // Old mixed summaries: admin pool only.
  none('public.node_mixed_summaries', 'content'),
  // A Recall map follows its node; its cards and its revision log follow the
  // map (the write role writes them, edit of the map's node; a map
  // deleted, manage). A renamed map's cross-map options in other maps are
  // the brain's (mantle_recall_retarget, 0281).
  {
    table: 'public.recall_maps',
    read: { item: 'node_id' },
    user: 'all',
    writer: 'content',
    editCheck: { item: 'node_id', insert: 'edit', update: 'edit', delete: 'manage' },
  },
  {
    table: 'public.recall_nodes',
    read: { map: 'map_id' },
    user: 'all',
    writer: 'content',
    editCheck: {
      item: 'map_id',
      via: 'recall_maps',
      insert: 'edit',
      update: 'edit',
      delete: 'edit',
    },
  },
  {
    table: 'public.recall_revisions',
    read: { map: 'map_id' },
    user: 'all',
    writer: 'content',
    editCheck: {
      item: 'map_id',
      via: 'recall_maps',
      insert: 'edit',
      update: 'edit',
      delete: 'edit',
    },
  },
  // Comments: the admin pool only.
  none('public.node_comments', 'content'),
  none('public.agent_groups'),
  none('public.channels'),
  none('public.curated_models'),
  none('public.prompt_versions'),
  // An item's history (app versions and snapshots, table snapshots): edit
  // of the item, on the write role while the item lives (its row rule
  // follows the node). A deleted app's rows are the brain's (app-trash):
  // the route asks manage of the stored home, the owner for one another
  // login deleted (docs/edit-check.md).
  {
    table: 'public.node_snapshots',
    read: { item: 'node_id' },
    user: 'all',
    writer: 'content',
    editCheck: { item: 'node_id', insert: 'edit', update: 'edit', delete: 'edit' },
  },
  { ...userOnly('public.doc_collections', 'admin'), read: 'admin' },
  none('public.ingest_rules'),
  none('public.saved_filters'),
  none('public.heartbeats'),
  none('public.sandboxes'),
  // An app table's export row: read and written on the write role by a
  // manager of the app (its row rule and the write check), as the export
  // tools ask; the dirty stamp and the sync stay the brain's named system
  // step. The edit check asks edit of the linked Table too (defense in
  // depth): a link made or
  // moved by a scope points only at a Table it may change, since the sync
  // rewrites that Table's grid as the brain.
  {
    table: 'public.app_table_exports',
    read: { manage: 'app_node_id' },
    user: 'all',
    writer: 'content',
    writeCheck: { kind: 'manage', item: 'app_node_id' },
    editCheck: { item: 'table_node_id', insert: 'edit', update: 'edit' },
  },
  // An app's timers (0355, docs/app-timers.md): read and written on the
  // write role by a manager of the app (its row rule and the write check),
  // as the app_timer tools ask; the scheduler's claims and outcomes are
  // the maintenance worker's system work. The caps are the database's
  // (mantle_app_timers_cap).
  {
    table: 'public.app_timers',
    read: { manage: 'app_node_id' },
    user: 'all',
    writer: 'content',
    writeCheck: { kind: 'manage', item: 'app_node_id' },
  },

  // ── Workspaces (migrations 0241 and 0242) ───────────────────────────────
  // The workspace role reads the rows of the workspaces in its scope (and
  // the grants of the items it reads).
  // Every column (an Admin user's lists read the workspace chips);
  // the row rule (0242) keeps it to the login's workspaces. The four
  // workspace tables are written by definer calls only, so the runtime role
  // reads them and never writes them.
  { table: 'public.workspaces', user: 'all', writer: 'admin', runtime: 'read' },
  { table: 'public.workspace_users', user: 'all', writer: 'admin', runtime: 'read' },
  {
    table: 'public.workspace_resources',
    writer: 'admin',
    runtime: 'read',
    // Never `settings`: a resource's settings may carry configuration the
    // users of the workspace have no business reading.
    user: ['id', 'workspace_id', 'type', 'ref_id', 'write'],
  },
  {
    table: 'public.item_grants',
    writeCheck: { kind: 'manage', item: 'node_id' },
    writer: 'content',
    user: ['node_id', 'workspace_id', 'write', 'is_home', 'via_folder_id', 'excluded'],
    // A folder's rows on its items: made by the propagation triggers
    // (definers), never by a login's write.
    derived: ['via_folder_id'],
  },
  // Audit of workspace changes, the heads rows and the heads-check log:
  // admin pool only (the lock functions are security definer). The runtime
  // role reads workspace_events; its rows come from definers.
  { ...none('public.workspace_events'), runtime: 'read' },
  { ...none('public.node_acl_head', 'content'), guard: 'actor' },
  none('public.heads_check_misses', 'system'),
  // The actor-check log: written by a definer function.
  none('public.actor_check_misses', 'system'),
  // The key the held-heads list is signed with: definer functions only.
  { ...none('public.mantle_heads_key', 'system'), runtime: 'none' },
  // The move triggers' per-transaction list of moved rows: definer only.
  { ...none('public.mantle_moved_nodes', 'system'), runtime: 'none' },
  // The level bridge's per-transaction list of changed nodes (0250).
  { ...none('public.mantle_bridge_pending', 'system'), runtime: 'none' },
  // The tier levels as they were when grants became the truth (0261).
  none('public.archive_node_levels', 'system'),
  // The review tables as they were when the review flows went (0264), and
  // where each space item went when the spaces folded (recorded, not
  // granted).
  none('public.archive_space_items', 'system'),
  none('public.archive_space_submissions', 'system'),
  none('public.archive_space_item_bundles', 'system'),
  // Rights-bearing: narrow work only reads them (a definer writes the
  // private workspace, a boot step the homes; NARROW_CREDENTIAL_TABLES).
  { ...none('public.private_workspaces', 'system'), narrow: 'read' },
  { ...none('public.former_user_workspaces', 'system'), narrow: 'read' },
  { ...none('public.space_item_homes', 'system'), narrow: 'read' },
  // The personal spaces and their items as they folded into the brain
  // (0267).
  none('public.archive_spaces', 'system'),
  none('public.space_fold_items', 'system'),
  // A team-portal contact's chat rows (no login) as they were when
  // team_messages folded into assistant_messages (0269).
  none('public.archive_team_messages', 'system'),
  // The per-login MCP switch (its table dropped in 0273) and the agent
  // and tool-group levels as they were when every login got one MCP
  // surface, and the credential cutoff for a login with no switch row
  // (0268).
  none('public.archive_mcp_login_access', 'system'),
  none('public.archive_tool_levels', 'system'),
  none('public.archive_mcp_cutoff', 'system'),
  // The client logins, the email-code sign-in, the static login tokens and
  // the role a key or a peer was made under, as they were when logins
  // stopped carrying anything. Metadata only. A former client's workspace
  // rows on a brain already on workspaces.
  none('public.archive_client_logins', 'system'),
  none('public.archive_client_workspace_users', 'system'),
  none('public.archive_client_private_workspaces', 'system'),
  { ...none('public.archive_client_signin_codes', 'system'), narrow: 'none' },
  { ...none('public.archive_client_signin_code_skips', 'system'), narrow: 'none' },
  { ...none('public.archive_client_signin_sender_folders', 'system'), narrow: 'none' },
  { ...none('public.archive_mcp_login_tokens', 'system'), narrow: 'none' },
  none('public.archive_key_roles', 'system'),
  { ...none('public.archive_peer_roles', 'system'), narrow: 'none' },
  // The frozen chat and client tables as they were when they were dropped
  // (0274): the portal read cursors, the member notifications, a
  // login's own chat read cursor, the client report acknowledgements and
  // the client quota log.
  none('public.archive_team_read_cursors', 'system'),
  none('public.archive_team_notifications', 'system'),
  none('public.archive_login_chat_read_cursors', 'system'),
  none('public.archive_client_report_acks', 'system'),
  none('public.archive_client_quota_refusals', 'system'),
];

function quoteTable(table: string): string {
  const [schema, name] = table.split('.');
  return `"${schema}"."${name}"`;
}

/** Whether a table's column exists now: grants name only those (a test
 *  database migrated up to an older migration lacks a newer column). */
export type ColumnExists = (table: string, column: string) => boolean;

/**
 * The matrix columns a database may still lack while it migrates (a test's
 * scratch database migrated up to an older migration, or a box between the
 * grants and the migration that adds them): the grants skip ONLY these when
 * they are missing, each one logged. Any other matrix column the database
 * lacks is an error, as a GRANT naming it would be.
 */
export const COLUMNS_ADDED_LATE: Readonly<Record<string, readonly string[]>> = {
  'public.tables': ['draft_path'], // 0283
  'public.messenger_conversations': [
    'voice_replies', // 0342
    'info', // 0343
    'handle', // 0394
    'intake', // 0394
    'announcements', // 0395
    'remote', // 0422
  ],
  'public.messenger_messages': ['event'], // 0342
  'public.apps': ['draft_updated_by', 'adopted_from', 'adopted_next_version'], // 0406, 0421
};

/** The matrix tables a database may still lack while it migrates, as
 *  COLUMNS_ADDED_LATE for columns: a whole-table grant and the write role's
 *  sync skip them while missing, each logged. Any other missing matrix
 *  table is an error. */
export const TABLES_ADDED_LATE: ReadonlySet<string> = new Set([
  'public.presents', // 0332
  'public.present_revisions', // 0332
  'public.canvas_data', // 0338
  'public.messenger_conversations', // 0335
  'public.messenger_participants', // 0335
  'public.messenger_messages', // 0335
  'public.messenger_attachments', // 0335
  'public.messenger_reactions', // 0335
  'public.messenger_favourites', // 0335
  'public.login_presence', // 0335
  'public.messenger_calls', // 0342
  'public.messenger_call_participants', // 0342
  'public.messenger_call_webhooks', // 0342
  'public.mcp_calls', // 0345
  'public.oidc_signin_links', // 0349
  'public.oidc_login_state', // 0349
  'public.oidc_mode_state', // 0349
  'public.oidc_handoff_codes', // 0350
  'public.app_timers', // 0355
  'public.gateway_services', // 0358
  'public.gateway_calls', // 0358
  'public.pipeline_state', // 0373
  'public.ui_calls', // 0363
  'public.control_disables', // 0364
  'public.control_boxes', // 0364
  'public.control_bans', // 0364
  'public.control_results', // 0364
  'public.control_service', // 0364
  'public.control_broadcasts', // 0395
  'public.switchboard_link', // 0422
  'public.switchboard_people', // 0422
  'public.switchboard_outbox', // 0422
  'public.switchboard_boxes', // 0422
  'public.switchboard_queue', // 0422
  'public.service_state', // 0380
  'public.sync_items', // 0382
  'public.ai_answer_cache', // 0392
]);

/** The grants' column filter over the columns that exist (`present`, as
 *  `<schema>.<table>.<column>`): a missing late column is skipped and
 *  logged, any other missing one throws. */
export function grantColumnFilter(
  present: ReadonlySet<string>,
  log: (message: string) => void = console.warn,
): ColumnExists {
  const logged = new Set<string>();
  return (table, column) => {
    // '*': the table itself (a grant on the whole table).
    if (column === '*') {
      for (const k of present) if (k.startsWith(`${table}.`)) return true;
      if (!TABLES_ADDED_LATE.has(table)) {
        throw new Error(
          `the access matrix names ${table}, which this database lacks: migrate it first`,
        );
      }
      if (!logged.has(table)) {
        logged.add(table);
        log(`[access-matrix] ${table} is not in this database yet: its grant is skipped`);
      }
      return false;
    }
    if (present.has(`${table}.${column}`)) return true;
    const key = `${table}.${column}`;
    if (!(COLUMNS_ADDED_LATE[table] ?? []).includes(column)) {
      throw new Error(
        `the access matrix names ${key}, which this database lacks: migrate it first`,
      );
    }
    if (!logged.has(key)) {
      logged.add(key);
      log(`[access-matrix] ${key} is not in this database yet: its grant is skipped`);
    }
    return false;
  };
}

/** The GRANT statements for the workspace role (`mantle_view_user`). Pure. */

export function userGrantStatements(
  role: string = viewerRoleName('user'),
  has: ColumnExists = () => true,
): string[] {
  const out: string[] = [];
  for (const t of ACCESS_MATRIX) {
    const read = userReadFor(t);
    if (read === 'none') continue;
    // The table first, named columns or not: a late table not there yet is
    // skipped whole (TABLES_ADDED_LATE), before any column of it is asked.
    if (!has(t.table, '*')) continue;
    const named = read === 'all' ? null : read.filter((c) => has(t.table, c));
    if (named && named.length === 0) continue;
    const cols = named === null ? '' : ` (${named.map((c) => `"${c}"`).join(', ')})`;
    out.push(`GRANT SELECT${cols} ON ${quoteTable(t.table)} TO "${role}"`);
  }
  return out;
}

/**
 * Whether the write role (`mantle_write_user`) writes `t`: a `content` table that the workspace role reads, so it
 * has a read rule. The write role's row rules ARE that read rule (migration
 * 0278): a row the scope cannot read matches no row. What reading does not
 * decide (edit, manage) is the table's `writeCheck`. A content table with
 * no read rule stays on the system pool and its definer triggers
 * (WRITE_ROLE_SYSTEM_ONLY).
 */
export function writeRoleWrites(t: TableAccess): boolean {
  return t.writer === 'content' && userReadFor(t) !== 'none';
}

/** The tables the write role may INSERT, UPDATE and DELETE. */
export const WRITE_ROLE_TABLES: readonly string[] = ACCESS_MATRIX.filter(writeRoleWrites).map(
  (t) => t.table,
);

/** Content tables the write role may not touch: no read rule, so login
 *  writes to them stay on the system pool (docs/actors.md, "The three
 *  routes to Postgres"). */
export const WRITE_ROLE_SYSTEM_ONLY: readonly string[] = ACCESS_MATRIX.filter(
  (t) => t.writer === 'content' && !writeRoleWrites(t),
).map((t) => t.table);

/**
 * The tables whose scoped typed writes stay on the system pool, each with
 * its reason (TableAccess.scopedSystemWrite): every other scoped typed
 * write to a table the write role does not hold is refused. Never a
 * write-role table (access-matrix.test.ts).
 */
export const SCOPED_SYSTEM_WRITE: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(
    ACCESS_MATRIX.filter((t) => t.scopedSystemWrite !== undefined).map((t) => [
      t.table,
      t.scopedSystemWrite ?? '',
    ]),
  ),
);

/**
 * A role nothing runs as: applyViewerGrants keeps it holding no right at
 * all (syncGapWriterRights), so a rollback to an image that still uses it
 * finds it (docs/actors.md, "Known limits").
 */
export const GAP_WRITER_ROLE = 'mantle_gap_writer';

/**
 * The functions the write role may run beyond the workspace role's (whose
 * rights it mirrors: its policies call them), each with its reason.
 * applyViewerGrants makes the role's rights exactly this, revoking the rest.
 */
export const WRITE_ROLE_FUNCTIONS: Readonly<Record<string, string>> = {
  'public.mantle_is_brain_space(uuid)':
    'notify_node_ingested runs with the caller rights on nodes and calls it',
  'public.mantle_lock_heads(uuid[],text)': 'the heads lock the app takes before a write',
  'public.mantle_lock_heads_more(uuid[])': 'more heads inside a transaction that holds some',
  'public.mantle_lock_heads_nested(uuid[],text)':
    'the nested heads lock (gateway/heads.ts, withHeads)',
  'public.mantle_lock_subtree_heads(uuid,uuid[])':
    'a folder’s heads lock (gateway/heads.ts, withSubtreeHeads): a move, a folder’s grant change',
  'public.mantle_grant_change(text,uuid,uuid,boolean,uuid)':
    'a grant row by the grants panel’s rules (0279): the role never writes the derived columns',
  'public.mantle_grant_move_home(uuid,uuid,boolean,uuid)':
    'a home move in one call (0279): manage of the old home, a Moderator of the new one',
  'public.mantle_workspace_event(uuid,uuid,text,jsonb)':
    'a grant’s audit row (0279): the role holds no right on workspace_events',
  'public.mantle_recall_retarget(uuid,text,text)':
    'a renamed Recall map’s cross-map options in every map (0281): the memory core’s references',
  'public.mantle_secret_put(uuid,bytea,integer)':
    'a secret’s sealed value, made or replaced (0281, 0400): the role holds no right on secrets',
  'public.mantle_subtree_rewrite(uuid,ltree,ltree)':
    'a folder’s rename or move (0282): every row below it, those the scope does not read too',
  'public.mantle_subtree_refuse_hidden(uuid,ltree)':
    'a folder move or delete refused when it holds rows the scope does not read (0282, the 409)',
  'public.mantle_read_cursor_mark(uuid,uuid,uuid,timestamp with time zone)':
    'the login’s own chat read cursor (0293): the role holds no right on assistant_read_cursors',
  'public.mantle_access_key_revoke(uuid,uuid)':
    'the login’s own API key revoked, any for an Admin user (0293): the role holds no right on access_keys',
  'public.mantle_ws_create(uuid,uuid,text,text)':
    'a workspace the login makes, its only user a Moderator (0293): the role holds no right on workspaces',
  'public.mantle_ws_add_user(uuid,uuid,uuid,boolean)':
    'a user added to a workspace by the acting login (0307, S2a a1): the role holds no right on workspace_users',
  'public.mantle_ws_set_moderator(uuid,uuid,uuid,boolean,text)':
    'a Moderator tick set or cleared by the acting login (0307, S2a a1)',
  'public.mantle_ws_remove_user(uuid,uuid,uuid)':
    'a user removed from a workspace, or leaving it, by the acting login (0307, S2a a1)',
  'public.mantle_ws_resource_add(uuid,uuid,text,text,boolean)':
    'a connector or the assistant added by the acting login (0307, S2a a2): the role holds no right on workspace_resources',
  'public.mantle_ws_resource_set_write(uuid,uuid,text,text,boolean)':
    'a connector’s Write tick set by the acting login (0307, S2a a2)',
  'public.mantle_ws_resource_remove(uuid,uuid,text,text)':
    'a connector or the assistant taken off by the acting login (0307, S2a a2)',
  'public.mantle_ws_set_assistant(uuid,uuid,uuid)':
    'the workspace’s assistant set or cleared by the acting login (0307, S2a a2)',
  'public.mantle_ws_update_about(uuid,uuid,jsonb)':
    'a workspace’s name, description and look changed by the acting login (0309, S2b): the role holds no right on workspaces',
  'public.mantle_ws_set_contact(uuid,uuid,uuid)':
    'a workspace’s contact set or cleared by the acting login (0309, S2b)',
  'public.mantle_ws_set_landing(uuid,uuid,uuid)':
    'a workspace’s landing app set or cleared by the acting login (0309, S2b)',
  'public.mantle_ws_set_bulletin(uuid,uuid,jsonb)':
    'a workspace’s Bulletin set by the acting login, a Moderator of it (0420)',
  'public.mantle_ws_set_kb(uuid,uuid,jsonb)':
    'a workspace’s knowledge base layout set by the acting login, a Moderator of it (0423)',
  'public.mantle_tg_chat_set(uuid,uuid,uuid,text,uuid)':
    'a Telegram chat blocked or unpaired by its own login, a Moderator of its bot’s workspace or an Admin user with the users area (0313): the role holds no right on telegram_chats',
  'public.mantle_canvas_data_put(uuid,text,text,text)':
    'a canvas data entry saved by the scope’s own login, on the canvas’s rights and under its caps (0338): the role holds no right on canvas_data',
  'public.mantle_canvas_data_delete(uuid,text,text,uuid)':
    'a canvas data entry removed, or the canvas’s data cleared, by the scope’s own login, on the canvas’s rights (0338)',
};

/** The GRANT statements for the write role. Pure. It reads exactly what the
 *  workspace role reads (its policies name both roles, 0278), and writes the
 *  WRITE_ROLE_TABLES: INSERT and UPDATE on the columns it reads less the
 *  derived ones (writeColumnsFor), DELETE. Sequences: see
 *  applyViewerGrants. */
export function writeGrantStatements(
  role: string = viewerRoleName('write'),
  has: ColumnExists = () => true,
): string[] {
  const out = userGrantStatements(role, has);
  for (const t of ACCESS_MATRIX.filter(writeRoleWrites)) {
    const write = writeColumnsFor(t);
    if (write === 'none') continue;
    if (!has(t.table, '*')) continue;
    const named = write === 'all' ? null : write.filter((c) => has(t.table, c));
    if (named && named.length === 0) continue;
    const cols = named === null ? '' : ` (${named.map((c) => `"${c}"`).join(', ')})`;
    out.push(`GRANT INSERT${cols}, UPDATE${cols}, DELETE ON ${quoteTable(t.table)} TO "${role}"`);
  }
  return out;
}

/** The write role's write rule key for `t` (TableAccess.writeRule), or
 *  null for its read rule. */
export function writeRuleArg(t: TableAccess): string | null {
  return writeRoleWrites(t) ? (t.writeRule ?? null) : null;
}

/** The write check's arguments for `t` (mantle_write_check_trg), or null. */
export function writeCheckArgs(t: TableAccess): string[] | null {
  if (!writeRoleWrites(t) || !t.writeCheck) return null;
  return t.writeCheck.kind === 'self' ? ['self'] : [t.writeCheck.kind, t.writeCheck.item];
}

/** One trigger of a table's edit checks: its name and its CREATE statement. */
export type EditCheckTrigger = { name: string; ddl: string };

/** The read-only refusal (0280): one per item table, made by its migration,
 *  never by editCheckTriggers. */
export const EDIT_CHECK_RO_TRIGGER = 'mantle_edit_check_ro';

/** The edit check's triggers of the family's name (so
 *  mantle_set_edit_check switches them with the rest) that the edit check
 *  sync does not make: the statement guard sync (syncStatementGuards) makes
 *  them, so syncEditChecks leaves them alone and editCheck may not use the
 *  names. */
export const EDIT_CHECK_MIGRATION_TRIGGERS: readonly string[] = [EDIT_CHECK_RO_TRIGGER];

const IDENT = /^[a-z_][a-z0-9_]*$/;
const EDIT_NEEDS: ReadonlySet<string> = new Set([
  'edit',
  'manage',
  'admin',
  'appdata',
  'link',
  'link_close',
  'system',
]);

function ident(c: string, where: string): string {
  if (!IDENT.test(c)) throw new Error(`${where}: not a column name: ${c}`);
  return `"${c}"`;
}

function safeLiteral(v: string | boolean | null): string {
  if (v === null) return 'NULL';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (!/^[a-z0-9_]{1,40}$/i.test(v)) throw new Error(`editCheck: not a safe value: ${v}`);
  return `'${v}'`;
}

/**
 * The triggers of `t`'s edit checks (TableAccess.editCheck), given the
 * table's columns as the catalog has them (not dropped, not generated) and
 * those whose type lives outside pg_catalog (`textCompare`: a vector, an
 * ltree), which the WHEN compares as text: a restore runs with an empty
 * search_path, where `vector = vector` is not found
 * (dump-restore.db.test.ts). Pure. Each fires for the write role only, BEFORE the row's write, and
 * calls mantle_edit_check_trg(need, item, via, mode):
 *  - mantle_edit_check_<need>: the operations that need it;
 *  - mantle_edit_check_cols_<need>: an UPDATE of one of its columns (the
 *    trigger's WHEN: a change, not to the column's safe value);
 *  - mantle_edit_check_ins_<need>: an INSERT that sets one of its columns
 *    to something other than the safe value (not for 'system');
 *  - mantle_edit_check_keys: an UPDATE of nodes.data (the derived keys).
 * The edit check's switch (mantle_set_edit_check) enables or disables every
 * trigger named mantle_edit_check_*.
 */
export function editCheckTriggers(
  t: TableAccess,
  columns: readonly string[],
  textCompare: ReadonlySet<string> = new Set(),
): EditCheckTrigger[] {
  const e = t.editCheck;
  if (!e || !writeRoleWrites(t)) return [];
  const where = `editCheck of ${t.table}`;
  if (e.item !== 'self') ident(e.item, where);
  const table = quoteTable(t.table);
  const when = `current_user = 'mantle_write_user'`;
  const fn = (need: string, mode = '') => {
    if (!EDIT_NEEDS.has(need)) throw new Error(`${where}: unknown need ${need}`);
    return `EXECUTE FUNCTION "public"."mantle_edit_check_trg"('${need}', '${e.item}', '${e.via ?? ''}', '${mode}')`;
  };
  const have = new Set(columns);
  const named = (c: string) => {
    if (!have.has(c)) throw new Error(`${where}: no column ${c} (or it is generated)`);
    return c;
  };
  // A late column (COLUMNS_ADDED_LATE) a database migrated part way lacks
  // is left out until the migrate that adds it syncs again; any other
  // missing column throws (named).
  const late = new Set(COLUMNS_ADDED_LATE[t.table] ?? []);
  const here = (c: string) => have.has(c) || !late.has(c);
  const out: EditCheckTrigger[] = [];

  // The operations, one trigger per need.
  const byNeed = new Map<string, string[]>();
  for (const op of ['insert', 'update', 'delete'] as const) {
    const need = e[op];
    if (need) byNeed.set(need, [...(byNeed.get(need) ?? []), op.toUpperCase()]);
  }
  for (const [need, ops] of byNeed) {
    out.push({
      name: `mantle_edit_check_${need}`,
      ddl:
        `CREATE TRIGGER "mantle_edit_check_${need}" BEFORE ${ops.join(' OR ')} ON ${table} ` +
        `FOR EACH ROW WHEN (${when}) ${fn(need)}`,
    });
  }

  // The column groups.
  const groups = Object.entries(e.columns ?? {}) as [string, readonly string[] | 'rest'][];
  const listed = new Set<string>([...(e.free ?? []).map(named)]);
  for (const [, cols] of groups) {
    if (cols !== 'rest') for (const c of cols.filter(here)) listed.add(named(c));
  }
  const safe = e.safe ?? {};
  for (const c of Object.keys(safe)) named(c);
  for (const [need, spec] of groups) {
    const cols =
      spec === 'rest'
        ? columns.filter((c) => !listed.has(c))
        : spec.filter(here).map((c) => named(c));
    if (cols.length === 0) continue;
    const changed = cols.map((c) => {
      const q = ident(c, where);
      const cast = textCompare.has(c) ? '::text' : '';
      const differs = `OLD.${q}${cast} IS DISTINCT FROM NEW.${q}${cast}`;
      if (!Object.hasOwn(safe, c)) return differs;
      // The safe value first, so a write that sets it (an embedding
      // cleared) never compares the old value.
      const v = safe[c]!;
      return v === null
        ? `(NEW.${q} IS NOT NULL AND ${differs})`
        : `(NEW.${q}${cast} IS DISTINCT FROM ${safeLiteral(v)} AND ${differs})`;
    });
    out.push({
      name: `mantle_edit_check_cols_${need}`,
      ddl:
        `CREATE TRIGGER "mantle_edit_check_cols_${need}" BEFORE UPDATE OF ` +
        `${cols.map((c) => ident(c, where)).join(', ')} ON ${table} ` +
        `FOR EACH ROW WHEN (${when} AND (${changed.join(' OR ')})) ${fn(need)}`,
    });
    const insertSafe = need === 'system' ? [] : cols.filter((c) => Object.hasOwn(safe, c));
    if (insertSafe.length > 0) {
      out.push({
        name: `mantle_edit_check_ins_${need}`,
        ddl:
          `CREATE TRIGGER "mantle_edit_check_ins_${need}" BEFORE INSERT ON ${table} ` +
          `FOR EACH ROW WHEN (${when} AND (${insertSafe
            .map((c) =>
              safe[c] === null
                ? `NEW.${ident(c, where)} IS NOT NULL`
                : `NEW.${ident(c, where)}${textCompare.has(c) ? '::text' : ''} IS DISTINCT FROM ${safeLiteral(safe[c]!)}`,
            )
            .join(' OR ')})) ${fn(need)}`,
      });
    }
  }

  if (e.derivedKeys) {
    if (e.item !== 'self') throw new Error(`${where}: derivedKeys is for nodes`);
    named('data');
    // A new node that carries values only the brain sets: the derived keys,
    // and the brain's columns whose safe value is null (an embedding). On,
    // they are dropped (the extractor writes them again); warn reports.
    const strip = Object.keys(safe).filter((c) => safe[c] === null);
    for (const c of strip) ident(c, where);
    out.push({
      name: 'mantle_edit_check_ins_keys',
      ddl:
        `CREATE TRIGGER "mantle_edit_check_ins_keys" BEFORE INSERT ON ${table} ` +
        `FOR EACH ROW WHEN (${when} AND (coalesce(NEW."data", '{}'::jsonb) ?| "public"."mantle_node_derived_keys"()` +
        `${strip.map((c) => ` OR NEW.${ident(c, where)} IS NOT NULL`).join('')})) ` +
        fn('edit', `strip:${strip.join(',')}`),
    });
    out.push({
      name: 'mantle_edit_check_keys',
      ddl:
        `CREATE TRIGGER "mantle_edit_check_keys" BEFORE UPDATE OF "data" ON ${table} ` +
        `FOR EACH ROW WHEN (${when} AND OLD."data" IS DISTINCT FROM NEW."data") ${fn('edit', 'keys')}`,
    });
  }
  for (const x of out) {
    if (EDIT_CHECK_MIGRATION_TRIGGERS.includes(x.name)) {
      throw new Error(`${where}: ${x.name} is reserved`);
    }
  }
  return out;
}

/** The note a matrix-made edit check trigger carries (COMMENT ON TRIGGER):
 *  its statement's hash, so a migrate that changes nothing changes no
 *  trigger. */
export function editCheckNote(ddl: string): string {
  return `mantle:edit-check:${createHash('sha256').update(ddl).digest('hex').slice(0, 24)}`;
}

/**
 * Bring one table's edit check triggers to the matrix (editCheckTriggers), inside
 * the caller's transaction (syncWriteRoleRules: lock_timeout 3 s): drop a
 * matrix-made trigger the matrix no longer wants or that changed, make the
 * missing ones, each disabled when the box's edit check is off (so off
 * costs nothing). A table whose triggers match takes no lock. A database
 * before 0281 is left as it is.
 */
async function syncEditChecks(
  tx: postgres.TransactionSql,
  table: string,
  t: TableAccess | undefined,
  write: boolean,
): Promise<void> {
  const [ready] = await tx<{ ok: boolean }[]>`
    select to_regprocedure('public.mantle_edit_check_trg()') is not null
       and to_regclass(${table}) is not null as ok`;
  if (!ready?.ok) return;
  const cols = await tx<{ c: string; text: boolean }[]>`
    select a.attname::text as c, tn.nspname <> 'pg_catalog' as text
      from pg_attribute a
      join pg_type ty on ty.oid = a.atttypid
      join pg_namespace tn on tn.oid = ty.typnamespace
     where a.attrelid = ${table}::regclass and a.attnum > 0 and not a.attisdropped
       and a.attgenerated = '' order by a.attnum`;
  const want =
    t && write
      ? editCheckTriggers(
          t,
          cols.map((r) => r.c),
          new Set(cols.filter((r) => r.text).map((r) => r.c)),
        )
      : [];
  const have = await tx<{ name: string; note: string }[]>`
    select tg.tgname::text as name, coalesce(obj_description(tg.oid, 'pg_trigger'), '') as note
      from pg_trigger tg
     where tg.tgrelid = ${table}::regclass and not tg.tgisinternal
       and (tg.tgname = 'mantle_edit_check' or tg.tgname like 'mantle\\_edit\\_check\\_%')
       and tg.tgname::text <> all(${[...EDIT_CHECK_MIGRATION_TRIGGERS]}::text[])`;
  const wanted = new Map(want.map((w) => [w.name, w]));
  const rel = quoteTable(table);
  let off: boolean | null = null;
  for (const h of have) {
    const w = wanted.get(h.name);
    if (w && h.note === editCheckNote(w.ddl)) {
      wanted.delete(h.name);
      continue;
    }
    await tx.unsafe(`DROP TRIGGER "${h.name}" ON ${rel}`);
  }
  for (const w of wanted.values()) {
    if (off === null) {
      const [m] = await tx<{ m: string }[]>`select mantle_check_box_mode('edit_check') as m`;
      off = m?.m === 'off';
    }
    await tx.unsafe(w.ddl);
    await tx.unsafe(`COMMENT ON TRIGGER "${w.name}" ON ${rel} IS '${editCheckNote(w.ddl)}'`);
    if (off) await tx.unsafe(`ALTER TABLE ${rel} DISABLE TRIGGER "${w.name}"`);
  }
}

/** The USING text of `t`'s made row rule (TableAccess.read), or null for
 *  a hand rule. Written so Postgres stores the text its migration wrote
 *  (the access snapshot pins it): the same plans. Pure. */
export function readRuleSql(t: TableAccess): string | null {
  const r = t.read;
  if (!r) return null;
  const where = `read rule of ${t.table}`;
  const [schema, name] = t.table.split('.');
  if (schema !== 'public' || !name) throw new Error(`${where}: only public tables`);
  const row = (c: string) => `${ident(name, where)}.${ident(c, where)}`;
  if (r === 'admin') return '(SELECT "public"."mantle_scope_is_admin"())';
  if ('item' in r) {
    return `EXISTS (SELECT 1 FROM "public"."nodes" n WHERE n."id" = ${row(r.item)})`;
  }
  if ('map' in r) {
    return `EXISTS (SELECT 1 FROM "public"."recall_maps" m WHERE m."id" = ${row(r.map)})`;
  }
  return (
    `EXISTS (SELECT 1 FROM "public"."nodes" a WHERE a."id" = ${row(r.manage)} ` +
    'AND "public"."mantle_may_manage_home"(a."home_ws", a."read_ws"))'
  );
}

/** The note a made row rule carries (COMMENT ON POLICY): its text's hash,
 *  so a migrate that changes nothing changes no rule. */
export function readRuleNote(using: string): string {
  return `mantle:read-rule:${createHash('sha256').update(using).digest('hex').slice(0, 24)}`;
}

/**
 * Bring every made row rule to the matrix (readRuleSql): a table whose
 * read rule for the workspace role is not the one `<table>_user_read`
 * policy carrying the rule's note gets it, in one transaction: row
 * security on, every SELECT rule of the workspace role dropped, the rule
 * made for the workspace and write roles, its note set. A table that
 * matches takes no lock. One table per transaction, each lock waited for at
 * most 3 s and tried again (8 times), as syncWriteRoleRules, which runs
 * after it and copies the rule into the write role's write rules. A table
 * the database lacks is skipped, and a database migrated part way (before
 * 0383) keeps its migrations' rules. A later migration that drops a made
 * rule and makes it again by hand (its note is gone) is put back by the
 * next migrate: the matrix line is the rule. A RESTRICTIVE rule is left
 * as it is (it only narrows).
 */
export async function syncReadRules(sql: ReturnType<typeof postgres>): Promise<void> {
  const made = ACCESS_MATRIX.flatMap((t) => {
    const using = readRuleSql(t);
    return using ? [{ table: t.table, using, note: readRuleNote(using) }] : [];
  });
  // The rules name mantle_may_manage_home(home, read_ws) (0383): a
  // database migrated part way (a test's) keeps its migrations' rules.
  const [ready] = await sql<{ ok: boolean }[]>`
    select to_regprocedure('public.mantle_may_manage_home(uuid,uuid[])') is not null as ok`;
  if (made.length === 0 || !ready?.ok) return;
  const have = await sql<{ t: string; name: string; note: string | null }[]>`
    select p.schemaname || '.' || p.tablename as t, p.policyname as name,
           obj_description(pl.oid, 'pg_policy') as note
      from pg_policies p
      join pg_policy pl on pl.polname = p.policyname
       and pl.polrelid = (quote_ident(p.schemaname) || '.' || quote_ident(p.tablename))::regclass
     where p.cmd in ('SELECT', 'ALL') and p.permissive = 'PERMISSIVE'
       and 'mantle_view_user'::name = any(p.roles)
       and p.schemaname || '.' || p.tablename = any(${made.map((m) => m.table)}::text[])`;
  const present = new Set(
    (
      await sql<{ t: string }[]>`
        select t from unnest(${made.map((m) => m.table)}::text[]) t where to_regclass(t) is not null`
    ).map((r) => r.t),
  );
  for (const m of made) {
    if (!present.has(m.table)) continue;
    const name = `${m.table.split('.')[1]}_user_read`;
    const mine = have.filter((h) => h.t === m.table);
    if (mine.length === 1 && mine[0]!.name === name && mine[0]!.note === m.note) continue;
    const rel = quoteTable(m.table);
    await tableTx(sql, async (tx) => {
      await tx.unsafe(`ALTER TABLE ${rel} ENABLE ROW LEVEL SECURITY`);
      for (const h of mine) {
        await tx.unsafe(`DROP POLICY "${h.name.replace(/"/g, '""')}" ON ${rel}`);
      }
      const to = '"mantle_view_user", "mantle_write_user"';
      await tx.unsafe(
        `CREATE POLICY "${name}" ON ${rel} AS PERMISSIVE FOR SELECT TO ${to} USING (${m.using})`,
      );
      await tx.unsafe(`COMMENT ON POLICY "${name}" ON ${rel} IS '${m.note}'`);
    });
  }
}

/** The statement guards of `t` (TableAccess.guard): 'all' for a content
 *  table unless its line says otherwise, none for any other. */
export function guardFor(t: TableAccess): 'all' | 'actor' | null {
  return t.guard ?? (t.writer === 'content' ? 'all' : null);
}

/** The actor check's statement trigger (0275): its switch is
 *  mantle_set_actor_check (mantle_actor_check_triggers, by this name). */
export const ACTOR_CHECK_TRIGGER = 'mantle_actor_check';

/** One statement guard: its trigger name, the box mode that disables it
 *  when off, and its CREATE statement's text after the table (its WHEN and
 *  its function). Each fires BEFORE each INSERT, UPDATE or DELETE
 *  statement. */
type StatementGuard = {
  name: string;
  mode: 'actor_check' | 'edit_check';
  body: string;
};

/** The two statement guards, as 0275 and 0280 made them by hand. */
export const STATEMENT_GUARDS: readonly StatementGuard[] = [
  {
    name: ACTOR_CHECK_TRIGGER,
    mode: 'actor_check',
    body: 'FOR EACH STATEMENT EXECUTE FUNCTION "public"."mantle_actor_check_stmt"()',
  },
  {
    name: EDIT_CHECK_RO_TRIGGER,
    mode: 'edit_check',
    body:
      "FOR EACH STATEMENT WHEN (current_setting('mantle.write_mode', true) = 'ro') " +
      'EXECUTE FUNCTION "public"."mantle_edit_ro_stmt"()',
  },
];

/** The statement guards `t` wants, by trigger name. Pure. */
export function statementGuardsFor(t: TableAccess | undefined): readonly StatementGuard[] {
  const g = t ? guardFor(t) : null;
  if (g === 'all') return STATEMENT_GUARDS;
  if (g === 'actor') return STATEMENT_GUARDS.filter((x) => x.name === ACTOR_CHECK_TRIGGER);
  return [];
}

/**
 * Bring every table's statement guards to the matrix (statementGuardsFor):
 * a guard a table wants and lacks (or holds in another shape: its
 * function, BEFORE each statement on INSERT, UPDATE and DELETE, its WHEN)
 * is made, disabled when its check's box mode is off, as the switch would
 * leave it; one it holds and does not want is dropped. One table per
 * transaction, each lock waited for at most 3 s and tried again (8 times),
 * as syncWriteRoleRules. A table whose guards match takes no lock. A table
 * the matrix lists that a database migrated part way lacks is skipped.
 */
export async function syncStatementGuards(sql: ReturnType<typeof postgres>): Promise<void> {
  const [ready] = await sql<{ ok: boolean }[]>`
    select to_regprocedure('public.mantle_actor_check_stmt()') is not null
       and to_regprocedure('public.mantle_edit_ro_stmt()') is not null as ok`;
  if (!ready?.ok) return;
  const byTable = new Map(ACCESS_MATRIX.map((t) => [t.table, t]));
  const names = STATEMENT_GUARDS.map((g) => g.name);
  // BEFORE (2) and FOR EACH STATEMENT (row bit 1 clear), INSERT (4),
  // DELETE (8), UPDATE (16).
  const have = await sql<{ t: string; name: string; ok: boolean }[]>`
    select n.nspname || '.' || c.relname as t, tg.tgname::text as name,
           tg.tgtype = 30 and tg.tgnargs = 0 and tg.tgattr = ''::int2vector
             and tg.tgfoid = case tg.tgname
                               when ${ACTOR_CHECK_TRIGGER} then 'public.mantle_actor_check_stmt()'::regprocedure
                               else 'public.mantle_edit_ro_stmt()'::regprocedure end
             and (tg.tgqual is not null) = (tg.tgname <> ${ACTOR_CHECK_TRIGGER}) as ok
      from pg_trigger tg
      join pg_class c on c.oid = tg.tgrelid join pg_namespace n on n.oid = c.relnamespace
     where not tg.tgisinternal and tg.tgname = any(${names}::text[])
       and n.nspname in ('public', 'auth')`;
  const present = new Set(
    (
      await sql<{ t: string }[]>`
        select t from unnest(${ACCESS_MATRIX.map((t) => t.table)}::text[]) t
         where to_regclass(t) is not null`
    ).map((r) => r.t),
  );
  const held = new Map<string, Map<string, boolean>>();
  for (const h of have) held.set(h.t, (held.get(h.t) ?? new Map()).set(h.name, h.ok));
  const tables = [...new Set([...present, ...held.keys()])].sort();
  let modes: Record<string, boolean> | null = null;
  for (const table of tables) {
    const want = present.has(table) ? statementGuardsFor(byTable.get(table)) : [];
    const mine = held.get(table) ?? new Map<string, boolean>();
    const drop = [...mine.entries()]
      .filter(([name, ok]) => !ok || !want.some((g) => g.name === name))
      .map(([name]) => name);
    const make = want.filter((g) => !mine.get(g.name));
    if (drop.length === 0 && make.length === 0) continue;
    if (modes === null) {
      const [m] = await sql<{ actor: string; edit: string }[]>`
        select mantle_check_box_mode('actor_check') as actor,
               mantle_check_box_mode('edit_check') as edit`;
      modes = { actor_check: m?.actor === 'off', edit_check: m?.edit === 'off' };
    }
    const off = modes;
    const rel = quoteTable(table);
    await tableTx(sql, async (tx) => {
      for (const name of drop) await tx.unsafe(`DROP TRIGGER "${name}" ON ${rel}`);
      for (const g of make) {
        await tx.unsafe(
          `CREATE TRIGGER "${g.name}" BEFORE INSERT OR UPDATE OR DELETE ON ${rel} ${g.body}`,
        );
        if (off[g.mode]) await tx.unsafe(`ALTER TABLE ${rel} DISABLE TRIGGER "${g.name}"`);
      }
    });
  }
}

/**
 * Make the live grants equal the matrix: revoke everything the workspace
 * role and the write role hold on every table (and the write role on every
 * sequence), then grant what the matrix lists. The write role's function
 * rights become exactly the workspace role's plus WRITE_ROLE_FUNCTIONS. The
 * retired roles (RETIRED_POOL_ROLES) lose every table, sequence and function
 * right and their schema usage, so an old migration run on a fresh install
 * (its grants to the level roles) leaves them nothing. One transaction,
 * idempotent; migrate runs it after the migrations. Then the write role's
 * row rules, table by table (syncWriteRoleRules).
 */
export async function applyViewerGrants(sql: ReturnType<typeof postgres>): Promise<void> {
  const live = POOL_ROLES.map((r) => `"${viewerRoleName(r)}"`).join(', ');
  const retired = RETIRED_POOL_ROLES.map((r) => `"${viewerRoleName(r)}"`).join(', ');
  const writer = `"${viewerRoleName('write')}"`;
  // Retried on a catalog race (withRoleRetry): two processes granting on the
  // same objects at once (parallel test files do).
  await withRoleRetry(() =>
    sql.begin(async (tx) => {
      await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${live}, ${retired}`);
      await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM ${live}, ${retired}`);
      await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, auth FROM ${retired}`);
      await tx.unsafe(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public, auth FROM ${retired}`);
      await tx.unsafe(`REVOKE ALL ON SCHEMA public, auth FROM ${retired}`);
      await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, auth FROM ${writer}`);
      await tx.unsafe(`GRANT USAGE ON SCHEMA public, auth TO ${live}`);
      // The columns that exist now: a database migrated up to an older
      // migration (a test's) lacks a newer column the matrix names.
      const cols = (await tx.unsafe(
        `select table_schema || '.' || table_name as t, column_name as c
           from information_schema.columns where table_schema in ('public', 'auth')`,
      )) as unknown as { t: string; c: string }[];
      const has = grantColumnFilter(new Set(cols.map((r) => `${r.t}.${r.c}`)));
      for (const stmt of userGrantStatements(undefined, has)) await tx.unsafe(stmt);
      for (const stmt of writeGrantStatements(undefined, has)) await tx.unsafe(stmt);
      // The sequences a write to those tables draws from (a serial or
      // identity column), read from the catalog.
      const seqs = await tx<{ seq: string }[]>`
      select distinct quote_ident(sn.nspname) || '.' || quote_ident(s.relname) as seq
        from pg_depend d
        join pg_class s on s.oid = d.objid and s.relkind = 'S'
        join pg_namespace sn on sn.oid = s.relnamespace
        join pg_class t on t.oid = d.refobjid
        join pg_namespace tn on tn.oid = t.relnamespace
       where d.deptype in ('a', 'i')
         and tn.nspname || '.' || t.relname = any(${WRITE_ROLE_TABLES as string[]}::text[])
       order by 1`;
      for (const { seq } of seqs) await tx.unsafe(`GRANT USAGE ON SEQUENCE ${seq} TO ${writer}`);
      // Function rights: the workspace role's and WRITE_ROLE_FUNCTIONS,
      // exactly (a right no longer wanted is revoked). Functions that do not
      // exist yet (a database migrated part way) are left out.
      const fns = await tx<{ fn: string; has: boolean; want: boolean }[]>`
      with named as (
        select to_regprocedure(n) as oid from unnest(${Object.keys(WRITE_ROLE_FUNCTIONS)}::text[]) n
      ),
      viewer as (
        select p.oid from pg_proc p cross join lateral aclexplode(p.proacl) a
         where a.grantee = to_regrole('mantle_view_user') and a.privilege_type = 'EXECUTE'
      ),
      writer as (
        select p.oid from pg_proc p cross join lateral aclexplode(p.proacl) a
         where a.grantee = to_regrole('mantle_write_user') and a.privilege_type = 'EXECUTE'
      ),
      every as (
        select oid from named where oid is not null
        union select oid from viewer union select oid from writer
      )
      select e.oid::regprocedure::text as fn,
             e.oid in (select oid from writer) as has,
             e.oid in (select oid from viewer union select oid from named) as want
        from every e`;
      for (const f of fns) {
        if (f.want && !f.has) await tx.unsafe(`GRANT EXECUTE ON FUNCTION ${f.fn} TO ${writer}`);
        if (!f.want && f.has) await tx.unsafe(`REVOKE EXECUTE ON FUNCTION ${f.fn} FROM ${writer}`);
      }
    }),
  );
  await syncReadRules(sql);
  await syncWriteRoleRules(sql);
  await syncStatementGuards(sql);
  await syncGapWriterRights(sql);
}

/** The statement that brings GAP_WRITER_ROLE to its wanted state, every
 *  pass: made when missing, its attributes set again
 *  when it exists, as viewerRoleStatements does the viewer roles'. Pure. */
export function gapWriterRoleStatement(exists: boolean): string {
  return `${exists ? 'ALTER' : 'CREATE'} ROLE "${GAP_WRITER_ROLE}" WITH NOLOGIN ${LOCK_ATTRS} PASSWORD NULL`;
}

/** The error a gap writer row rule change gives after its last try: what
 *  happened and what to do. */
export function gapWriterRuleLockError(table: string, cause: unknown): Error {
  return new Error(
    `migrate: could not take the lock to change the mantle_gap_writer row rule on ${table} ` +
      '(8 tries of 3 s each: the table was busy). The migrations are committed (0279 too); ' +
      'run migrate again: it is idempotent and picks up here.',
    { cause },
  );
}

/**
 * GAP_WRITER_ROLE, holding nothing: made when missing and its
 * lock attributes set again on every pass (gapWriterRoleStatement; a
 * cluster object, like the viewer roles), every table and sequence right
 * revoked, and every row rule that names it dropped, each in its own short
 * transaction (lock_timeout 3 s, with retries), as syncWriteRoleRules.
 */
export async function syncGapWriterRights(sql: ReturnType<typeof postgres>): Promise<void> {
  const role = `"${GAP_WRITER_ROLE}"`;
  await withRoleRetry(() =>
    sql.begin(async (tx) => {
      const [has] = await tx<{ ok: boolean }[]>`
        select exists (select 1 from pg_roles where rolname = ${GAP_WRITER_ROLE}) as ok`;
      // Every pass: a role someone changed by hand gets its lock back.
      await tx.unsafe(gapWriterRoleStatement(!!has?.ok));
      await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA public, auth FROM ${role}`);
      await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, auth FROM ${role}`);
    }),
  );
  const rules = await sql<{ t: string; name: string }[]>`
    select quote_ident(p.schemaname) || '.' || quote_ident(p.tablename) as t,
           p.policyname as name
      from pg_policies p
     where p.schemaname in ('public', 'auth') and ${GAP_WRITER_ROLE}::name = any(p.roles)`;
  for (const r of rules) {
    const stmt = `DROP POLICY "${r.name.replace(/"/g, '""')}" ON ${r.t}`;
    for (let attempt = 1; ; attempt++) {
      try {
        await withRoleRetry(
          () =>
            sql.begin(async (tx) => {
              await tx.unsafe(`SET LOCAL lock_timeout = '3s'`);
              await tx.unsafe(stmt);
            }),
          { leaveDeadlocks: true },
        );
        break;
      } catch (err) {
        const code = (err as { code?: string }).code ?? '';
        if (!RETRY_CODES.has(code)) throw err;
        if (attempt >= 8) throw gapWriterRuleLockError(r.t, err);
        await new Promise((res) => setTimeout(res, 1000));
      }
    }
  }
}

/** Errors a short policy change may meet on a busy box: a lock it waited
 *  for too long (lock_timeout) or a deadlock with live traffic. */
const RETRY_CODES = new Set(['55P03', '40P01']);

/** One table's rule or trigger change, in its own transaction: each lock
 *  waited for at most 3 s (a policy or trigger change takes the table's
 *  lock, so it must be short) and the whole tried again on a lock timeout
 *  or a deadlock, 8 times 1 s apart. */
async function tableTx(
  sql: ReturnType<typeof postgres>,
  fn: (tx: postgres.TransactionSql) => Promise<void>,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await withRoleRetry(
        () =>
          sql.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL lock_timeout = '3s'`);
            await fn(tx);
          }),
        { leaveDeadlocks: true },
      );
      return;
    } catch (err) {
      const code = (err as { code?: string }).code ?? '';
      if (attempt >= 8 || !RETRY_CODES.has(code)) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

/**
 * The write role's row rules and write checks (mantle_write_role_sync_table,
 * 0278) and its edit checks (syncEditChecks), one table per transaction:
 * every write table, every table with a read rule of the workspace role,
 * and every table that still carries a rule or check of the write role (the
 * matrix's schemas, public and auth). Each waits at most 3 s for its lock and
 * is tried again (8 times, 1 s apart): a policy change takes its table's
 * ACCESS EXCLUSIVE lock, so it must be short. A table whose rules match
 * takes no lock. A database migrated part way (no sync function yet) is
 * left as it is.
 */
export async function syncWriteRoleRules(sql: ReturnType<typeof postgres>): Promise<void> {
  const [ready] = await sql<{ ok: boolean }[]>`
    select to_regprocedure('public.mantle_write_role_sync_table(text,boolean,text[],text)') is not null as ok`;
  if (!ready?.ok) return;
  const byTable = new Map(ACCESS_MATRIX.map((t) => [t.table, t]));
  const others = await sql<{ t: string }[]>`
    select distinct schemaname || '.' || tablename as t from pg_policies
     where roles && array['mantle_view_user', 'mantle_write_user']::name[]
       and schemaname in ('public', 'auth')
    union
    select distinct n.nspname || '.' || c.relname from pg_trigger tg
      join pg_class c on c.oid = tg.tgrelid join pg_namespace n on n.oid = c.relnamespace
     where (tg.tgname = 'mantle_write_check' or tg.tgname = 'mantle_edit_check'
            or tg.tgname like 'mantle\\_edit\\_check\\_%')
       and tg.tgname::text <> all(${[...EDIT_CHECK_MIGRATION_TRIGGERS]}::text[])
       and n.nspname in ('public', 'auth')`;
  const wanted = [...new Set([...WRITE_ROLE_TABLES, ...others.map((r) => r.t)])].sort();
  // A table added late (TABLES_ADDED_LATE) that a database migrated part
  // way lacks has nothing to sync yet.
  const missing = new Set(
    (
      await sql<{ t: string }[]>`
        select t from unnest(${wanted}::text[]) t where to_regclass(t) is null`
    ).map((r) => r.t),
  );
  const tables = wanted.filter((t) => !(missing.has(t) && TABLES_ADDED_LATE.has(t)));
  for (const table of tables) {
    const t = byTable.get(table);
    const write = t ? writeRoleWrites(t) : false;
    const args = t ? writeCheckArgs(t) : null;
    const rule = t ? writeRuleArg(t) : null;
    await tableTx(sql, async (tx) => {
      await tx`select mantle_write_role_sync_table(${table}, ${write}, ${args}::text[], ${rule}::text)`;
      await syncEditChecks(tx, table, t, write);
    });
  }
}
