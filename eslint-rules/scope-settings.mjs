/**
 * scope-settings: who sets a login's scope by hand, and who carries one onto
 * the system pool.
 *
 * The scope settings (mantle.ws, mantle.mod_ws, mantle.scope_login) decide
 * what a workspace definer takes as the acting login (0307). They are set in
 * the database gateway (packages/db/src/gateway/) only, each place a scope
 * mechanism of its own: writeScopeSettings (the system pool: systemPoolTx and
 * systemPoolTxInScope, gateway/system-tx.ts), the write role's settings
 * (gateway/write-route.ts), the turn scope's and withScope's
 * (gateway/scope.ts).
 * Anywhere else a quoted setting name is a hand-set scope and fails the pin.
 *
 * systemPoolTxInScope (a system-pool transaction in a login's scope set by
 * hand) and withSystemPoolInWriteScope (a request's write scope carried onto
 * the system pool) are ways onto the system pool that a definer reads as the
 * login: each call site is pinned, so a new caller fails the pin until it is
 * reviewed.
 *
 * Pinned-count mode, as system-work-allowlist.mjs: the rules flag a file
 * over its pin (an unlisted file: 0); eslint-rules/arch-lints.test.ts fails
 * on any other count, so a pin only goes down. Raising one is a review
 * decision.
 */
import { isCounted, pinnedRule, repoPathOf, stripComments } from './arch-counts.mjs';

const SETTING = /['"`]mantle\.(?:ws|mod_ws|scope_login)['"`]/g;
const CARRIER = /\b(?:systemPoolTxInScope|withSystemPoolInWriteScope)\s*(?:<[^>()]*>)?\(/g;

/** The quoted scope setting names in `text` (comments stripped). */
export function scopeSettingNames(text) {
  return stripComments(text).match(SETTING)?.length ?? 0;
}

/** The call sites of systemPoolTxInScope and withSystemPoolInWriteScope in
 *  `text` (comments stripped; their definitions are not calls). */
export function systemPoolScopeCalls(text) {
  const code = stripComments(text);
  let n = 0;
  for (const m of code.matchAll(CARRIER)) {
    if (/function\s+$/.test(code.slice(Math.max(0, m.index - 20), m.index))) continue;
    n += 1;
  }
  return n;
}

/** @type {Record<string, { count: number, why: string }>} */
export const SCOPE_SETTING_PINS = {
  'packages/db/src/gateway/system-tx.ts': {
    count: 3,
    why: 'writeScopeSettings (the system pool: systemPoolTx and systemPoolTxInScope)',
  },
  'packages/db/src/gateway/write-route.ts': {
    count: 2,
    why: 'the write role settings (writeRoleSettingsSql)',
  },
  'packages/db/src/gateway/scope.ts': {
    count: 4,
    why: 'the turn scope (2), withScope (2)',
  },
  'packages/db/src/matrix/test-support/a8-grid.ts': {
    count: 3,
    why: 'test support: the matrix fixtures set a caller scope as the superuser',
  },
  'packages/db/src/test-support/identity-sweep.ts': {
    count: 6,
    why: "test support: the identity gateway's forge (0322) sets every identity setting to the owner and the Admin workspace as the real narrow login (IDENTITY_FORGE_SQL, 3) and clears the scope for the unscoped forge (3), to prove the readers answer none there",
  },
};

/** @type {Record<string, { count: number, why: string }>} */
export const SYSTEM_POOL_SCOPE_PINS = {
  'packages/db/src/gateway/handles.ts': {
    count: 1,
    why: 'systemPoolProp (withSystemPoolInWriteScope transactions)',
  },
  'packages/db/src/login-definer.ts': {
    count: 1,
    why: "loginDefinerCall: one definer call that takes its login from the scope (an Admin act's, 0308 and 0310, in the login's live workspaces; the member turn ledger's, 0326 and 0327, the login only), the request's own login (or a Telegram chat's paired login), on the system pool",
  },
  'packages/db/src/gateway/viewer-scope.ts': {
    count: 1,
    why: 'createHomeFallback (the login only, for mantle_ws_private_workspace)',
  },
  'packages/tools/src/builtins-users.ts': {
    count: 1,
    why: "setWorkspaceUser (workspace_user_set, the users area): one workspace user definer (mantle_ws_add_user, _set_moderator or _remove_user) on the system pool, only with no workspace scope (the Control Center's admin channel): the box owner's own scope, so the definer checks the owner's seats under the workspace's lock; a login's own call runs in its own scope instead",
  },
  'server/web/lib/workspaces-migrate.ts': {
    count: 1,
    why: 'attachDefaultAssistants: the first owner and onboarding attach in the login scope',
  },
  'server/web/lib/workspaces.ts': {
    count: 4,
    why: "refuseBoxModerator: reads one login's address (the workspace role reads no email) to refuse a Moderator tick for a linked box's login, a read only; adminRoleChange: auth.users, sessions and push devices, with the user definer inside; systemExit: a leave or removal from System ends the login's sessions and keys, the same writes with the System user definer inside; archiveWorkspace (plan v3.2 S2b): mantle_ws_archive takes the heads of every item the workspace holds, and the write role's heads lock leaves out those its scope does not read (mantle_heads_scope_filter), so the definer runs on the system pool in the login's write scope and checks the acting login inside",
  },
};

const pins = (p) => Object.fromEntries(Object.entries(p).map(([f, v]) => [f, v.count]));

export const settingsRule = pinnedRule({
  description:
    'The scope settings are set in the database gateway (packages/db/src/gateway/) only (S2a, L1).',
  message:
    'mantle.ws, mantle.mod_ws and mantle.scope_login are set by the database gateway (packages/db/src/gateway/) only: use systemPoolTxInScope (packages/db), or pin the site with its reason in eslint-rules/scope-settings.mjs (review).',
  pins: pins(SCOPE_SETTING_PINS),
  swept: (path) => isCounted(path),
  count: scopeSettingNames,
  repoPath: repoPathOf,
});

export const carrierRule = pinnedRule({
  description: 'systemPoolTxInScope and withSystemPoolInWriteScope only at pinned sites (S2a, L7).',
  message:
    'A login scope on the system pool: pin the call site with its reason in eslint-rules/scope-settings.mjs (review), or run in the caller scope.',
  pins: pins(SYSTEM_POOL_SCOPE_PINS),
  swept: (path) => isCounted(path),
  count: systemPoolScopeCalls,
  repoPath: repoPathOf,
});

export default {
  rules: { 'scope-settings-in-client': settingsRule, 'system-pool-scope-sites': carrierRule },
};
