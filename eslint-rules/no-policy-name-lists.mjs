/**
 * no-policy-name-lists: access policy is not a list of tool slugs or route
 * patterns. Tools get a ToolPolicy on their definition, routes one
 * ROUTE_POLICY row.
 *
 * Pinned-count mode: each file that holds such lists today is listed with
 * how many tool lists (and their slug entries) and route lists it has.
 * eslint-rules/arch-lints.test.ts fails on any other count, so a pin only
 * goes down. No editor rule: a tool list needs the slug set of the repo.
 */
/** @type {Record<string, { lists: number, entries: number }>} A list of
 *  definition objects is not counted (RUN_TOOLS), nor the deferred
 *  selection's core (selection/core.ts; arch-counts.mjs toolPolicySwept).
 *  The one pin: TEAM_PRIVATE_READ_SLUGS, kept in the published
 *  content-core contract for the client (its consumers here read the
 *  policy's `privateCorpus`). */
export const TOOL_LIST_PINS = {
  'packages/content-core/src/profile-projections.ts': { lists: 1, entries: 4 },
  // The owner's one list: what a person alone may do (2026-11-07). 3 to 4
  // (2026-11-10): control_ban.archive, a permanent disable (Control Center).
  // 4 to 5 (2026-11-21): control_broadcast.send, one message to every
  // person in the fleet (the CC broadcast). 5 to 3 (2026-12-16): the
  // Control Center's tools went to an edition, and their two rows with
  // them (person-only-acts.edition.ts, an edition's stub).
  // 4 to 5 (2026-12-24): peer_update.enabled, a link turned on again.
  'packages/tools/src/person-only-acts.ts': { lists: 1, entries: 5 },
  // Shared workspaces (docs/federation.md): the other box's reads a
  // receiving box may call (SHARED_READ_TOOLS): core reads, and an
  // edition's bulletin_read. A list of another box's
  // tools, so no flag on our own builtins can say it.
  'packages/tools/src/shared-read.ts': { lists: 1, entries: 14 },
};

/** @type {Record<string, number>} route lists per file. Each route file's
 *  declaration is the one source. Out of the count by name: the session
 *  sweep's test data (arch-counts.mjs ROUTE_LISTS_NOT_POLICY) and
 *  body-limit.ts's three ceiling lists (sizes, not who may call:
 *  ROUTE_LIST_NAMES_NOT_POLICY; the rest of the file is counted). The one
 *  pin: PUBLIC_PATHS, the gate's answer for a request no row answers
 *  (gate.ts gateRouteView). */
export const ROUTE_LIST_PINS = {
  'server/web/lib/auth-constants.ts': 1,
};
