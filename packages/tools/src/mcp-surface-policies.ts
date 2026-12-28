/**
 * The policies of the hand-written MCP tools. Their definitions
 * (name, group, schema, body) are @mantle/mcp-core mcp-defs.ts, and each
 * takes its policy from here by its name: one policy per tool, declared
 * once, as on a builtin.
 *
 * Here and not in mcp-core: tool-policy.ts loads this table as the surface
 * table in EVERY process, so a check that names a hand-written tool answers
 * the same with or without the MCP surface loaded (the Admin step holds the
 * two responder writes in server/api too).
 * A leaf: type imports only, so tool-policy.ts imports it with no cycle.
 *
 * Eleven share a builtin's name and carry that builtin's policy (mcp-core
 * mcp-defs.test.ts pins it; a view reads the builtin's for that name). The
 * other nine are MCP's own: `search` (the surface's name for search_nodes),
 * `screenshots`, the four responder tools, and the three that keep an MCP
 * client's talk (plan 8a2019f2, P0 and P1): `brain_brief`, `chat_record`
 * and `skill_get`.
 */
import type { ToolPolicy } from './tool-policy';

const POLICIES = {
  // ── search ──
  tree_list: { effect: 'read', spends: 'none', scope: 'any' },
  search: {
    effect: 'read',
    spends: 'none',
    scope: 'any',
    keyArea: 'search',
    outside: { via: 'peer' },
  },
  // ── files and folders ──
  folder_describe: {
    effect: 'write',
    matrix: { action: 'edit', param: 'folder_id', kinds: ['branch'] },
    spends: 'none',
    scope: 'any',
    itemArgs: [{ param: 'folder_id' }],
    keyArea: 'files',
    clientSourced: { kind: 'write', nodes: ['folder_id'] },
  },
  folder_rename: {
    effect: 'write',
    matrix: { action: 'edit', param: 'folder_id', kinds: ['branch'] },
    spends: 'none',
    scope: 'any',
    itemArgs: [{ param: 'folder_id' }],
    keyArea: 'files',
    clientSourced: { kind: 'write', nodes: ['folder_id'] },
  },
  file_read: {
    effect: 'read',
    matrix: { action: 'read', param: 'file_id', kinds: ['file'] },
    spends: 'none',
    scope: 'any',
    keyArea: 'files',
  },
  file_get: {
    effect: 'read',
    matrix: { action: 'read', param: 'file_id', kinds: ['file'] },
    spends: 'none',
    scope: 'any',
    keyArea: 'files',
  },
  file_rename: {
    effect: 'write',
    matrix: { action: 'edit', param: 'file_id', kinds: ['file'] },
    spends: 'none',
    scope: 'any',
    itemArgs: [{ param: 'file_id' }],
    keyArea: 'files',
    clientSourced: { kind: 'write', nodes: ['file_id'] },
    memberApp: 'files',
  },
  // The area screenshots the caller reads (docs/files.md, "Screenshots"):
  // files, read in its scope as file_read reads them, so a key needs the
  // Files area. No matrix: like `search`, an MCP tool of its own is planned
  // without its schema (a8-tools.list.ts), and its one id is optional.
  // Pictures of what people had on their screens: a key or a linked brain
  // reads them only when the owner named the tool (peer-risky, as
  // telegram_pending's inbound is).
  screenshots: {
    effect: 'read',
    spends: 'none',
    scope: 'any',
    keyArea: 'files',
    peerRisky: true,
  },
  // ── pages ──
  page_list: { effect: 'read', spends: 'none', scope: 'any', keyArea: 'pages', keyEmail: true },
  page_get: {
    effect: 'read',
    matrix: { action: 'read', param: 'id', kinds: ['page'] },
    spends: 'none',
    scope: 'any',
    keyArea: 'pages',
  },
  // ── tables (read only) ──
  table_list: {
    reachesTables: true,
    effect: 'read',
    spends: 'none',
    scope: 'any',
    keyArea: 'tables',
    keyEmail: true,
  },
  table_get: {
    reachesTables: true,
    effect: 'read',
    matrix: { action: 'read', param: 'id', kinds: ['table'] },
    spends: 'none',
    scope: 'any',
    keyArea: 'tables',
  },
  table_rows_list: {
    reachesTables: true,
    effect: 'read',
    matrix: { action: 'read', param: 'table_id', kinds: ['table'] },
    spends: 'none',
    scope: 'any',
    keyArea: 'tables',
  },
  // ── responder ──
  // A turn of the responder, on the owner's keys; it writes into the owner's
  // tools' world (its tools execute), so a key or a peer needs it named.
  ask_responder: {
    effect: 'write',
    matrix: { none: 'names no item' },
    spends: 'ownerKey',
    startsModelWork: true,
    scope: 'any',
    peerRisky: true,
  },
  ask_as_responder: {
    effect: 'write',
    matrix: { none: 'names no item' },
    spends: 'ownerKey',
    scope: 'any',
    peerRisky: true,
  },
  // It reads the owner's conversation and writes a trace: Admin only.
  responder_turn_input: {
    effect: 'write',
    matrix: { none: 'names no item' },
    spends: 'none',
    scope: 'admin',
    peerRisky: true,
  },
  // Writes into the owner's conversation as one of their agents: Admin only.
  responder_turn_record: {
    effect: 'write',
    matrix: { none: 'names no item' },
    spends: 'none',
    scope: 'admin',
    peerRisky: true,
  },
  // ── the client's talk (plan 8a2019f2) ──
  // The context an in-app turn gets, for the caller's own login, read in its
  // own scope; no model call. It carries the owner's Journal on the
  // owner's own login, so a key or a peer needs it named.
  brain_brief: { effect: 'read', spends: 'none', scope: 'any', peerRisky: true },
  // Any login records into its OWN thread only (Q1, Jason 2026-12-01: a
  // member writes its own chat by hand); its facts note goes through
  // note_create, nested, under that tool's own policy. A key or a peer
  // needs it named. `spends: 'none'` for the call itself; its rows wake the
  // existing summarizer and its note the extractor, as any chat turn and
  // note do (no new trigger).
  chat_record: {
    effect: 'write',
    matrix: { none: "names no item: the caller's own thread, and a note by the create home rule" },
    spends: 'none',
    scope: 'any',
    peerRisky: true,
  },
  // A skill's text: brain-authored policy, read in the caller's scope. The
  // whole text of the brain's procedures, so a key or a peer needs it named,
  // as brain_brief (which lists the slugs) does.
  skill_get: { effect: 'read', spends: 'none', scope: 'any', peerRisky: true },
} satisfies Record<string, ToolPolicy>;

for (const p of Object.values(POLICIES) as ToolPolicy[]) {
  Object.freeze(p);
}

/** The name of a hand-written MCP tool. */
export type McpSurfaceSlug = keyof typeof POLICIES;

/** Each hand-written MCP tool's policy, by its name (frozen). */
export const MCP_SURFACE_POLICIES: Readonly<Record<McpSurfaceSlug, ToolPolicy>> =
  Object.freeze(POLICIES);
