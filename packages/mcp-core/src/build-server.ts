/**
 * Mantle MCP server builder — the single source of truth for the MCP tool
 * surface, shared by BOTH transports:
 *   - the stdio entry (`server/mcp/src/server.ts`), spawned by Claude Desktop /
 *     Code over JSON-RPC on a trusted local machine;
 *   - the remote HTTP endpoint (`server/web/app/api/mcp/route.ts`), reached as a
 *     claude.ai custom connector behind OAuth.
 *
 * `registerMantleTools(server, ownerId, opts)` registers every tool onto a given
 * `McpServer`, scoped to `ownerId`; `buildMantleMcpServer(ownerId)` creates a
 * fresh server and registers them. The owner is a TRUSTED input here — each
 * transport authenticates and resolves it (stdio: the single local owner; HTTP:
 * the OAuth bearer) BEFORE calling in.
 *
 * FULL PARITY is the rule: every tool an in-brain agent can be granted is on
 * this surface. A desktop client is not a lesser citizen than an agent running
 * inside the brain — it is the owner, authenticated, driving their own data.
 * The surface used to be a hand-picked subset, and every gap read to the client
 * as a missing capability it could not even name (the CLI sandboxes were
 * enabled on a box and the client still reported it had no such tool).
 *
 * ONE tool is transport-dependent: `run_terminal` runs a shell in the brain's
 * OWN container — postgres, the object store, the file store, the master key. Over stdio
 * that is no escalation at all (spawning the process already grants the owner's
 * full data access on a machine you control), so it ships. Over HTTP the
 * surface is reachable from the network and a stolen OAuth token would become a
 * root shell on the box, so it is OFF unless the operator sets
 * MANTLE_MCP_TERMINAL=1. `sandbox_exec` — the contained shell, in a container
 * with no route to any of that — is unconditional on both.
 */
import { McpServer } from '@modelcontextprotocol/server';
import {} from '@mantle/files';
import {
  CONTACT_TOOLS,
  WORKER_DELEGATION_TOOLS,
  TRANSLATE_TOOLS,
  TRANSLATOR_SETTINGS_TOOLS,
  SEARCH_LANGUAGES_TOOLS,
  EXPORT_TOOLS,
  DOCUMENT_TOOLS,
  ACCESS_TOOLS,
  SHEET_TOOLS,
  DRAW_TOOLS,
  APP_TOOLS,
  APP_GUIDE_TOOLS,
  CODE_TOOLS,
  DIAGRAM_TOOLS,
  CIRCUIT_TOOLS,
  DRAWING_REDRAW_TOOLS,
  FILE_SQL_TOOLS,
  FILE_PROCESSING_TOOLS,
  FILE_REINDEX_TOOLS,
  FILE_EXTRACT_TOOLS,
  DIAGRAM_RENDER_TOOLS,
  PRESENT_TOOLS,
  CANVAS_LIBRARY_TOOLS,
  DESIGN_GUIDE_TOOLS,
  MESSENGER_TOOLS,
  WORKSPACE_TOOLS,
  USERS_TOOLS,
  LOGIN_APP_DATA_TOOLS,
  TOOLSMITH_TOOLS,
  VAULT_KEY_TOOLS,
  GATEWAY_SERVICE_TOOLS,
  SERVICE_TOOLS,
  EXTRACTION_TOOLS,
  AI_WORKER_TOOLS,
  MODEL_CHECK_TOOLS,
  SYNC_TOOLS,
  PIPELINE_TOOLS,
  NOTE_TOOLS,
  TREE_TOOLS,
  TREE_OPERATOR_TOOLS,
  TASK_TOOLS,
  EVENT_TOOLS,
  JOURNAL_TOOLS,
  PEER_TOOLS,
  EMAIL_TOOLS,
  RECALL_TOOLS,
  RECALL_WRITE_TOOLS,
  RECALL_OWNER_TOOLS,
  SANDBOX_TOOLS,
  NODE_READ_TOOLS,
  SEARCH_TOOLS,
  ENTITY_TOOLS,
  FILE_TOOLS,
  TELEGRAM_TOOLS,
  TELEGRAM_OPERATOR_TOOLS,
  NOTE_OPERATOR_TOOLS,
  PENDING_TOOLS,
  WORKER_GROUP_TOOLS,
  FILE_CREATE_TOOLS,
  CONTENT_CURATION_TOOLS,
  INGEST_TOOLS,
  SECRET_TOOLS,
  DELEGATION_TOOLS,
  CALCULATE_TOOLS,
  FORMULA_TOOLS,
  APP_DATA_TOOLS,
  REPLAY_TOOLS,
  IMAGE_TOOLS,
  RESEARCH_TOOLS,
  CURATION_TOOLS,
  CRAWL_TOOLS,
  VIDEO_TOOLS,
  LOCATION_TOOLS,
  PERSONA_TOOLS,
  PROFILE_TOOLS,
  SHARE_TOOLS,
  RUN_TOOLS,
  TOOL_RESULT_TOOLS,
  EVAL_TOOLS,
  FLEET_STATUS_TOOLS,
  UPDATE_NOTICE_TOOLS,
  controlTools,
  editionTools,
  STATUS_PEER_TOOL_SLUGS,
  TERMINAL_TOOLS,
} from '@mantle/tools';
import { FILE_HISTORY_TOOLS } from '@mantle/tools';
import {} from '@mantle/content';
import { feature, telegramAllowed } from '@mantle/config';
import { makeRegisterContext } from './register/context';
import type { LoginMcpChannel, OwnerSurfaceVia } from '@mantle/tools';
import { registerSearchTools } from './register/search';
import { registerFileTools } from './register/files';
import { registerPageTools } from './register/pages';
import { registerTableTools } from './register/tables';
import { registerResponderTools } from './register/responder';
import { listBuiltins } from '@mantle/tools';
import { CIRCUIT_STEPS_POINTER } from '@mantle/tools/circuit-workflow';
import { defaultMcpGate } from './gate-policy';
import type { McpGate } from './gated-tools';
import { MCP_MAP_INSTRUCTIONS, McpToolMap } from './map-surface';
import { KEEPS_WHAT_YOU_SAVE } from './brain-brief';

/** Mutating Toolsmith tools, gated behind MANTLE_MCP_TOOLSMITH_WRITE (default
 *  ON): the builtins whose definition opts in by `toolsmithWrite`
 *  (registration reads each definition's `optIn`; only a builtin declares
 *  one, so the builtin's definition is the one copy that decides). The env is
 *  read at module scope (process-stable) so the gate is evaluated once, not
 *  per build: for the HTTP transport a server is built per request. */
const toolsmithWriteEnabled = feature('mcpToolsmithWrite');
if (!toolsmithWriteEnabled) {
  console.error(
    '[mantle-mcp] MANTLE_MCP_TOOLSMITH_WRITE is off — exposing Toolsmith read-only ' +
      `(skipping ${listBuiltins()
        .filter((d) => d.optIn === 'toolsmithWrite')
        .map((d) => d.slug)
        .join(', ')}).`,
  );
}

/** The guard and reply types of the one registration (gated-tools.ts). */
export type { ToolCallGuard, ToolCallResult } from './gated-tools';

/** Which transport is registering. Only `run_terminal` reads it (see the file
 *  header); everything else is identical on both. */
export type MantleMcpTransport = 'stdio' | 'http';

/** Register every Mantle MCP tool onto `server`, scoped to `ownerId`. Both the
 *  stdio entry and the HTTP route call this; `ownerId` is already authenticated
 *  by the caller. `transport` defaults to the SAFER of the two: a caller that
 *  forgets to say gets the network posture, never the trusted-local one.
 *
 *  Every tool registers through the one gate (gated-tools.ts):
 *  listed when the connection's gate lists it, each call through enterCall.
 *  Without `gate`, the anchor's own (stdio: login(owner), every call in the
 *  anchor's scope). */
export function registerMantleTools(
  server: McpServer,
  ownerId: string,
  opts: {
    transport?: MantleMcpTransport;
    /** Which owner path the bridged builtins name (default 'mcp'). */
    via?: OwnerSurfaceVia;
    /** The login of this connection, handed to the builtins on their owner
     *  surface. Absent on stdio. */
    loginId?: string;
    /** The login's own MCP connection, stamped on the builtins' surface
     *  (the app_data_* tools read it). */
    mcp?: LoginMcpChannel;
    /** The connection's side of the gate: what it lists and who each call
     *  runs as (login-surface.ts builds it from the prepared connection). */
    gate?: McpGate;
    /** The connection's tool map (map-surface.ts), or its full list when
     *  the caller registers more after these (the connectors): every tool
     *  goes there, and the caller puts it on the server when all are in.
     *  Without it the tools go to a full list of this call's own, put on
     *  the server at its end. */
    map?: McpToolMap;
    /** A status-only linked brain (login-surface.ts McpCaller.statusOnly):
     *  the status tools only (STATUS_PEER_TOOL_SLUGS), nothing else. */
    statusOnly?: true;
  } = {},
): void {
  // Every tool through a list, so tools/list shows the writes, deletes
  // and sends before the reads (map-surface.ts LIST_ORDER).
  const map = opts.map ?? McpToolMap.fullList();
  const transport = opts.transport ?? 'http';
  const gate =
    opts.gate ??
    defaultMcpGate(opts.loginId ?? ownerId, {
      transport,
      ...(opts.via ? { via: opts.via } : {}),
    });
  const ctx = makeRegisterContext(
    server,
    ownerId,
    transport,
    opts.via,
    opts.loginId,
    opts.mcp,
    { toolsmithWrite: toolsmithWriteEnabled },
    gate,
    map,
  );
  const { registerBuiltinTools } = ctx;

  // A status-only linked brain: this box's numbers and nothing more, through
  // the same gate (whose peer narrower refuses any other tool for it too).
  if (opts.statusOnly) {
    registerBuiltinTools([...FLEET_STATUS_TOOLS, ...NODE_READ_TOOLS], {
      only: STATUS_PEER_TOOL_SLUGS,
    });
    if (!opts.map) map.register(server);
    return;
  }

  registerSearchTools(ctx);
  registerFileTools(ctx);

  // ─── operator surface: the approval queue, panels, the Telegram inbox ─────
  // Bridged from `mcpOnly` builtins, so they share the tested in-app
  // implementation. `mcpOnly` keeps them here only: registered here, never
  // seeded, never grantable. An MCP client is the person's agent, not the
  // person, so it reads the approval queue and may reject from it; it never
  // approves. A person approves in the app or on a Telegram card
  // (builtins-pending.ts).
  registerBuiltinTools(PENDING_TOOLS);
  registerBuiltinTools(WORKER_GROUP_TOOLS);
  // Not while the box policy switches Telegram off (docs/policy.md).
  if (telegramAllowed()) registerBuiltinTools(TELEGRAM_OPERATOR_TOOLS);

  // ─── Notes / Tasks / Events / Journal / Email / Peers ──────────────────────
  //
  // Content surfaces the assistant can drive. Notes, tasks, events and journal
  // entries are all jsonb on `nodes` (no dedicated tables) and all flow through
  // the extractor for summary + embedding, so semantic search ("what notes do I
  // have about X?") works without explicit indexing here. The journal is the
  // owner's first-person self-knowledge, which feeds the always-on "who you
  // are" context injected into every agent turn — so logging from an MCP client
  // teaches the in-app assistant who the user is.
  //
  // Bridged from the in-app groups rather than hand-wired, so both surfaces run
  // one implementation. That is what gets MCP the things the hand-written
  // twins had drifted away from: ingest provenance on create (the node's
  // biography says an agent made it, instead of "appeared from nowhere"),
  // permalinks and teaching errors on read, and `isError` actually set on a
  // failure rather than a bare "not found" the client reads as success.
  //
  // These groups were once restricted with `only` to the slugs MCP already had,
  // so that bridging stayed a deduplication rather than a widening. The widening
  // has since been made deliberately (see "Full parity" above), so the whole
  // group goes out: note_from_file / note_from_page here, peer_search_chunks and
  // email_send / email_page below.
  registerBuiltinTools(NOTE_TOOLS);
  registerBuiltinTools(NOTE_OPERATOR_TOOLS);
  registerBuiltinTools(TASK_TOOLS);
  registerBuiltinTools(EVENT_TOOLS);
  // Folders for every row-only tree kind (docs/folder-tree.md); Files keeps
  // its own folder_* tools above.
  registerBuiltinTools(TREE_TOOLS);
  registerBuiltinTools(TREE_OPERATOR_TOOLS);

  // ─── Recall — the memory-map system (docs/recall.md) ─────────────────────
  // The tier-1 hook for external agents: these four read-only tools plus the
  // server instructions (MANTLE_MCP_INSTRUCTIONS) are the only surfaces an
  // MCP client auto-loads, so their descriptions carry the "enter the map /
  // match your task" nudge. Every read here is one indexed row.
  registerBuiltinTools(RECALL_TOOLS);
  // And the v2 authoring tools, so an external agent can keep a map current
  // rather than only read it. ALWAYS registered here, deliberately: an MCP
  // client holds the owner's token, like for every other owner tool on this
  // surface. Inside the app they stay the
  // `recall-write` grant, in no default. Either way they run as an AGENT, so
  // nothing they send publishes a map or confirms a prompt: those are a person's.
  registerBuiltinTools(RECALL_WRITE_TOOLS);
  // And the OWNER's Recall acts (builtins-recall-owner.ts): delete a map,
  // reorder, change a slug, and the owner's own reads of what waits. mcpOnly:
  // no in-app agent holds them. Confirming a prompt, publishing a map and
  // restoring a revision are a person's, and no tool's (person-only-acts.ts).
  registerBuiltinTools(RECALL_OWNER_TOOLS);
  registerBuiltinTools(JOURNAL_TOOLS);
  registerBuiltinTools(PEER_TOOLS);
  // Outbound email included: email_send is gated by the contacts allowlist the
  // same way it is for the responder, so the allowlist stays the boundary on
  // every surface rather than the surface being its own second boundary.
  // While the box policy switches email sending off (docs/policy.md) the send
  // tools leave the list (registerBuiltinTools asks toolPolicyAllows); the
  // reads stay.
  registerBuiltinTools(EMAIL_TOOLS);

  // The one exception: there is no note_delete builtin — the in-app agent
  // cannot delete notes — so MCP's own registration is not a duplicate and
  // stays hand-written.
  registerPageTools(ctx);

  // ─── Draw (read-only) ──────────────────────────────────────────────────────
  // Whiteboard scenes (type='draw'). Read-only over MCP — drawings are
  // authored on the canvas; agents read the committed scene as text (frame
  // headings, shape labels, `A -> B: label` relations). Bridged from the
  // in-app DRAW_TOOLS: same tested handlers, plaintext read shape.
  registerBuiltinTools(DRAW_TOOLS);
  registerTableTools(ctx);

  // ── Federation: query other people's Mantles for data they've shared ─────────

  // ─── Contacts ────────────────────────────────────────────────────────────────
  // The email allowlist (nodes of type='contact'). Exposing these closes the gap
  // where an MCP client could read the brain but not extend which senders' mail
  // it keeps. Bridged from the in-app CONTACT_TOOLS so both surfaces share one
  // tested handler.
  registerBuiltinTools(CONTACT_TOOLS);

  // ─── Workers (modality delegation) ───────────────────────────────────────────
  // extract_from_image / summarize_text / generate_image run headless: they read
  // from the file store or take inline text and return text (or, for image gen, a
  // file node whose id is in the output — the base64 artifact is dropped over MCP
  // but the saved /files node is retrievable via file_read). synthesize_speech is
  // omitted: it structurally needs a live delivery surface (Telegram chat / web
  // reply stream) the MCP bridge can't supply, so it would only ever error here.
  registerBuiltinTools(WORKER_DELEGATION_TOOLS, {
    skip: (def) => def.slug === 'synthesize_speech',
  });
  // translate: text or an item into a language, the copy saved with `save`
  // (builtins-translate.ts). Headless like summarize_text.
  registerBuiltinTools(TRANSLATE_TOOLS);
  // Its models, an Admin setting (the settings area): MCP only.
  registerBuiltinTools(TRANSLATOR_SETTINGS_TOOLS);
  // The brain's search languages (the Settings screen's field): MCP only.
  registerBuiltinTools(SEARCH_LANGUAGES_TOOLS);
  registerResponderTools(ctx);

  // ─── Export (Word / Excel) ───────────────────────────────────────────────────
  // Renders a page/note → .docx or a table → .xlsx where an export lands (saveExport) and returns
  // the new file's id/path. Pure (no surface, no artifact) — bridges as-is.
  registerBuiltinTools(EXPORT_TOOLS);
  // The documents engine (Gotenberg): listed only while the service is on
  // (registerBuiltinTools skips a tool whose service is off).
  registerBuiltinTools(DOCUMENT_TOOLS);
  // Who reads an item (its grants), and the grant changes.
  registerBuiltinTools(ACCESS_TOOLS);

  // ─── Spreadsheet authoring ───────────────────────────────────────────────────
  // `sheet_build` composes a formatted .xlsx from data the client already holds
  // and saves it under /files. Belongs on this surface for the same reason
  // `export_node` does: an MCP client is often the one holding the numbers (a
  // Claude Desktop session working through a costing) and wants a file back.
  // Pure — writes one file node, no surface, no artifact.
  registerBuiltinTools(SHEET_TOOLS);

  // ─── Apps (mini-app builder) ──────────────────────────────────────────────────
  // Author Mantle mini-apps end-to-end from an MCP client: create, write the TSX
  // source tree (app_file_write per file or app_source_set for the whole tree at
  // once), declare the data tools the app may broker (app_tools_set) + per-app
  // SQLite schema (app_db_schema_set), compile server-side via esbuild (app_build
  // returns file/line/column diagnostics to iterate on), preview, and publish.
  // The app reaches owner data only through its declared tool allowlist — pair
  // this with the Toolsmith tools below to mint the data-access tools an app needs.
  registerBuiltinTools(APP_TOOLS);
  // The authoring guide (docs/app-authoring-guide.md) on demand. In the app,
  // Appsmith carries the app_authoring skill; an outside Claude had only the
  // tool descriptions and could not learn host.me(), the :host_me_* SQL
  // parameters or the level rules. mcpOnly, read-only.
  registerBuiltinTools(APP_GUIDE_TOOLS);
  // Edit an app's source in place (code_view / _search / _edit / _insert /
  // _write / _undo): one file, a range of lines, an exact-match edit with a
  // diff and a revision check, instead of app_get(include_source) and a whole
  // file back. Same access as the app tools: the reads app_get's, the writes
  // app_file_write's.
  registerBuiltinTools(CODE_TOOLS);

  // ─── CLI sandboxes ────────────────────────────────────────────────────────────
  // Isolated Ubuntu containers the client can work in: clone a repo and explain
  // it, evaluate a package, build and run a small service. This is the ONE place
  // an MCP client gets command execution, and it is deliberately the contained
  // one: `run_terminal` (the brain's own shell) stays off this surface, while
  // `sandbox_exec` runs inside a container on an egress-only network with no
  // route to postgres, the object store or the web tier (docs/sandboxes.md).
  //
  // Listed only while the `sandboxes` service is on, exactly as the in-app
  // coder agent holds them (one rule for every optional service:
  // registerBuiltinTools skips a tool whose service is off). A call that
  // races a switch still gets the handlers' "sandboxes are not enabled".
  registerBuiltinTools(SANDBOX_TOOLS);

  // ─── Full parity: the rest of the in-app catalog ─────────────────────────────
  // Everything below was agent-only until the parity rule above. Grouped by what
  // it does, with a note only where the exposure is worth a second thought.

  // Reads. node_read fetches any node by id (the typed getters cover one type
  // each); brain_capacity is the corpus-vs-split-policy self-check.
  registerBuiltinTools(NODE_READ_TOOLS);
  // The fleet monitor: this box's numbers (box_status) and the watched
  // linked brains' (peer_status). docs/federation.md "Status links".
  registerBuiltinTools(FLEET_STATUS_TOOLS);
  // The "Update In Progress" notice (update_notice_on / update_notice_off),
  // so an operator's agent switches it around work on this box.
  registerBuiltinTools(UPDATE_NOTICE_TOOLS);
  // The Control Center's tools: registered on a Control Center only
  // (MANTLE_IS_CONTROL_CENTER; @mantle/tools registry.ts), so off a CC
  // this lists none.
  registerBuiltinTools(controlTools());
  // The edition's tools (docs/editions.md): none in base.
  registerBuiltinTools(editionTools());
  // The search / entity / file-read / telegram groups are bridged from the
  // one tested @mantle/tools handler each. Deliberately hand-written (read-shape divergence, or a schema MCP
  // clients already depend on): tree_list, file_get/file_read/file_rename (id
  // vs file_id), folder_describe/folder_rename (accept a path as well as an
  // id): definitions in mcp-defs.ts, and registerBuiltinTools skips a builtin
  // a definition names. `search_nodes` is skipped here because MCP registers it
  // under its shipped name `search` (mcp-defs.ts): a REGISTRATION alias,
  // not a second implementation: it runs this same def through
  // callBuiltin.
  registerBuiltinTools(SEARCH_TOOLS, {
    skip: (def) => def.slug === 'search_nodes',
  });
  registerBuiltinTools(ENTITY_TOOLS);
  registerBuiltinTools(FILE_TOOLS, { only: new Set(['folder_list', 'file_list']) });
  // Not while the box policy switches Telegram off (MANTLE_POLICY_TELEGRAM,
  // docs/policy.md): the tools leave the list, as they leave the agent's.
  if (telegramAllowed()) registerBuiltinTools(TELEGRAM_TOOLS);
  registerBuiltinTools(TOOL_RESULT_TOOLS);
  registerBuiltinTools(IMAGE_TOOLS);
  registerBuiltinTools(APP_DATA_TOOLS);
  // The caller's workspaces: where a create may land (`workspace`).
  registerBuiltinTools(WORKSPACE_TOOLS);
  // The logins and their workspaces (the users area: the dispatch gate
  // refuses a caller without it).
  registerBuiltinTools(USERS_TOOLS);
  // App data on the login's own connection: every login, on the apps its
  // scope holds with MCP access on.
  registerBuiltinTools(LOGIN_APP_DATA_TOOLS);

  // Pure computation — no I/O, no spend.
  registerBuiltinTools(CALCULATE_TOOLS);
  registerBuiltinTools(FORMULA_TOOLS);
  // The diagram design system: the type list and one type's drawing guide,
  // read from the guide files in the image, so an outside agent draws to the
  // same rules as the Draftsman. Static reads, no spend.
  registerBuiltinTools(DIAGRAM_TOOLS);
  // A piping circuit traced across the uploaded DWG, DXF and DGN drawings, in the
  // caller's scope (the table reads of table_sql). Read only, no spend.
  registerBuiltinTools(CIRCUIT_TOOLS);
  // One drawing rebuilt as a Present canvas from its own file database, in
  // the caller's scope (file_sql's read); saved as present_create saves.
  registerBuiltinTools(DRAWING_REDRAW_TOOLS);
  // One read-only SELECT over a table-type file's own database, in the
  // caller's scope. Read only, no spend.
  registerBuiltinTools(FILE_SQL_TOOLS);
  // What the brain did with one file and where its content went (the
  // Details panel's answer), in the caller's scope. Read only, no spend.
  registerBuiltinTools(FILE_PROCESSING_TOOLS);
  // Read files again through the whole pipeline (the edit of each file;
  // spends under the box caps), and the files that need it (read only).
  registerBuiltinTools(FILE_REINDEX_TOOLS);
  // An archive's contents into a new folder beside it, only on the
  // person's ask (the edit of the archive; each file is read as an upload).
  registerBuiltinTools(FILE_EXTRACT_TOOLS);
  // Present canvases and the template look. The pictures need the browser
  // sidecar's renderer, which the host process registers (the web process,
  // and server/mcp for stdio): a host without it still lands a save and
  // says it was not drawn.
  registerBuiltinTools(DIAGRAM_RENDER_TOOLS);
  registerBuiltinTools(PRESENT_TOOLS);
  registerBuiltinTools(CANVAS_LIBRARY_TOOLS);
  // The design guide builders read before a build (docs/design-guide/).
  registerBuiltinTools(DESIGN_GUIDE_TOOLS);
  // The messenger: every
  // login's chats, as the caller; messenger_wait long-polls up to 60 s.
  registerBuiltinTools(MESSENGER_TOOLS);

  // Files: create-from-text and resolve-a-folder-by-path, the two the
  // hand-written file surface never had.
  registerBuiltinTools(FILE_CREATE_TOOLS);
  // A file's kept versions (file history): list for whoever reads the
  // file; restore and delete for its Moderators, as by hand.
  registerBuiltinTools(FILE_HISTORY_TOOLS);

  // Content lifecycle. content_supersede down-weights, never deletes;
  // process_extraction spends model budget, which is the point of asking for it.
  registerBuiltinTools(CONTENT_CURATION_TOOLS);
  registerBuiltinTools(INGEST_TOOLS);

  // Replay reads the owner's OWN past conversations. Private, but the caller is
  // the authenticated owner — the same person those conversations belong to.
  registerBuiltinTools(REPLAY_TOOLS);

  // Outbound and spend. web_search / web_map / web_crawl reach the open
  // internet, and they and video_ingest (an uploaded file's transcript: the
  // parser extracts the audio, a speech model transcribes it) bill the owner's
  // keys, so they are real actions rather than reads. Exposed because a
  // client asked to research something should be able to, and refusing
  // quietly is worse than spending on request.
  registerBuiltinTools(RESEARCH_TOOLS);
  registerBuiltinTools(VIDEO_TOOLS);
  registerBuiltinTools(CRAWL_TOOLS);
  registerBuiltinTools(LOCATION_TOOLS);

  // Owner state: persona calibration, timezone, stored credentials.
  registerBuiltinTools(PERSONA_TOOLS);
  registerBuiltinTools(PROFILE_TOOLS);
  registerBuiltinTools(SECRET_TOOLS);

  // node_share PUBLISHES outward (mints a public link). Its confirm flag holds
  // in-brain agents in the tool loop; an MCP client acts at once, by the rights
  // of its login, as a person with the same rights may by hand.
  registerBuiltinTools(SHARE_TOOLS);

  // Delegation + durable runs. invoke_agent hands work to an in-brain
  // specialist; the run tools plan and drive background queues (creation is
  // additionally gated by MANTLE_RUNS on the box, docs/runs.md).
  registerBuiltinTools(DELEGATION_TOOLS);
  registerBuiltinTools(RUN_TOOLS);

  // Model curation (OpenRouter reads + the curated pools) and the retrieval
  // eval. recall_eval embeds a query set, so it costs — advisory tools, none of
  // which change what any agent actually runs.
  registerBuiltinTools(CURATION_TOOLS);
  registerBuiltinTools(EVAL_TOOLS);

  // ─── The brain's own shell ────────────────────────────────────────────────────
  // The one transport-dependent tool on this surface. See the file header: over
  // stdio it grants nothing that spawning the process did not already grant;
  // over HTTP it turns a stolen bearer into a root shell on the box, so it needs
  // MANTLE_MCP_TERMINAL=1. `sandbox_exec` above is the contained alternative and
  // is always available. Its definition opts in by `terminal`: registered
  // only when the context exposes the terminal.
  registerBuiltinTools(TERMINAL_TOOLS);

  /* ───────────────────────── Toolsmith over MCP ──────────────────────────
   *
   * The api_tool_* / tool_group_* / agent_* / web_fetch / api_key_refs set
   * lets an MCP client (Claude Code, Claude Desktop) author, test, group,
   * and grant templated HTTP API tools — the same capability the in-app
   * Toolsmith agent has, on the user's own Claude subscription instead of
   * Mantle's metered API key. "Read these Mapbox docs and build me the
   * tool set" works end-to-end from Claude Code.
   *
   * Registered straight from TOOLSMITH_TOOLS (single source of truth) via
   * a JSON-Schema→zod shape bridge, so the two surfaces cannot drift. The
   * handlers run with the MCP process's ownerId — same trust model as
   * every other tool in this file.
   *
   * Scoping: the read-only set (list/get/test/api_key_refs/api_docs_get/
   * web_fetch) is always exposed. The mutating set — authoring
   * (create/update/delete), grouping (tool_group_ensure), the integration
   * writes (api_docs_set / api_skill_set), and granting
   * (agent_grant_tool_group) — is gated on MANTLE_MCP_TOOLSMITH_WRITE,
   * which defaults ON. Set it to
   * 0/false/off on a shared or headless deployment to expose Toolsmith
   * read-only while keeping tool authoring + granting to the in-app agent.
   */
  // ─── Toolsmith ───────────────────────────────────────────────────────────────
  // Writes gated behind MANTLE_MCP_TOOLSMITH_WRITE (see toolsmithWriteEnabled):
  // each opts in by its definition's `toolsmithWrite`.
  registerBuiltinTools(TOOLSMITH_TOOLS);

  // ─── The vault's writes ──────────────────────────────────────────────────────
  // api_key_set / api_key_test / api_key_delete / api_key_import, beside
  // api_key_refs: the owner's client adds, tests and removes a secret, never
  // reads one back. `mcpOnly` (no agent is granted them); each call goes
  // through the vault's one write gateway (@mantle/api-keys vault.ts: the
  // keys area gate, the audit row).
  registerBuiltinTools(VAULT_KEY_TOOLS);

  // ─── The service gateway's registry ──────────────────────────────────────────
  // gateway_service_list / gateway_service_set (docs/gateway.md): an Admin
  // user's client registers the box services the gateway may route to.
  // `mcpOnly` (a row decides where calls go; no agent is granted them), the
  // connectors area.
  registerBuiltinTools(GATEWAY_SERVICE_TOOLS);

  // ─── Settings > Services ─────────────────────────────────────────────────────
  // service_list / service_set (docs/services.md): an Admin user's client
  // reads and switches the box's optional services, as the screen does.
  // `mcpOnly`, the settings area.
  registerBuiltinTools(SERVICE_TOOLS);

  // ─── The extractor's lane settings ───────────────────────────────────────────
  // extraction_get / extraction_set (docs/embeddings.md, the lanes): an Admin
  // user's client reads and sets extractions at once, books at once and the
  // time budget, as GET and PATCH /api/embedding/extraction do. `mcpOnly`,
  // the settings area.
  registerBuiltinTools(EXTRACTION_TOOLS);

  // ─── The AI workers ──────────────────────────────────────────────────────────
  // ai_worker_list / ai_worker_set / ai_worker_delete (docs/route-tool-bridge.md):
  // an Admin user's client reads, makes, changes, defaults and deletes a
  // worker through the same saves GET, POST, PATCH and DELETE
  // /api/ai-workers and POST /api/ai-workers/:id/default call. `mcpOnly`,
  // the settings area. None runs a model.
  registerBuiltinTools(AI_WORKER_TOOLS);

  // ─── The model check ─────────────────────────────────────────────────────────
  // config_models_check: does this box run the shipped default model on
  // each worker and agent (read-only; GET /api/config/models). `mcpOnly`,
  // the settings area.
  registerBuiltinTools(MODEL_CHECK_TOOLS);

  // ─── The Sync service's accounts ─────────────────────────────────────────────
  // sync_status / sync_mailbox_set / sync_feed_set / sync_microsoft_app_set /
  // sync_microsoft_set / sync_drive_browse / sync_drive_set / sync_remove /
  // sync_run (docs/services.md "Sync"): an Admin user's client runs the
  // account screens' actions. `mcpOnly`, the connectors area; hidden while
  // Sync is off.
  registerBuiltinTools(SYNC_TOOLS);

  // ─── The pipelines ───────────────────────────────────────────────────────────
  // pipeline_list / pipeline_set / pipeline_test / pipeline_reread /
  // pipeline_install / pipeline_get / pipeline_remove (docs/pipelines.md):
  // the list of the Settings screen, the change of one pipeline, its test
  // on one file, the re-read of its older files, and an own pipeline's
  // install, package and remove, for an Admin user's client or agent.
  // `mcpOnly` (no tool group holds them), the settings area, as
  // GET /api/pipelines, PATCH /api/pipelines/:id, POST /api/pipelines/:id/test,
  // POST /api/pipelines/:id/reread, POST /api/pipelines,
  // GET /api/pipelines/:id/package and DELETE /api/pipelines/:id.
  registerBuiltinTools(PIPELINE_TOOLS);

  // A list of this call's own goes on the server now; the caller's, when
  // all its tools are in.
  if (!opts.map) map.register(server);
}

/** The most characters of server instructions a client is known to keep
 *  (Claude desktop, 2026-12-02). */
export const MCP_INSTRUCTIONS_MAX = 2048;

/** What every connecting MCP client auto-loads alongside the tool list — the
 *  ONLY automatic surface the protocol gives a server, so it carries Recall's
 *  tier-1 hook (docs/recall.md §"Automatic, honestly bounded"). Static by
 *  design: the live catalog is one cheap `recall_index` call away, and a
 *  static string can never go stale against it.
 *
 *  Short on purpose: Claude desktop cuts a server's instructions at
 *  MCP_INSTRUCTIONS_MAX characters with no notice (seen 2026-12-02: the tool
 *  map's last sentences were lost). Every text a connection can get, with
 *  the workspace and the tool map sentences after this one, stays within it
 *  (instructions-length.test.ts). The first sentences matter most: a longer
 *  text loses its end. A read tool named here is listed in full on the tool
 *  map (map-surface.ts), so a tool's name stays when its sentence is cut. */
export const MANTLE_MCP_INSTRUCTIONS = [
  // The client's talk (plan 8a2019f2, P0): context first, then save. Named
  // here, brain_brief is listed in full on the tool map (map-surface.ts);
  // chat_record is a write, so the map reaches it through tool_write.
  'At the start of each conversation, call brain_brief with one line on what the person asked.',
  'When you answer a real question or find a fact worth keeping, save it with chat_record: the question, a short answer and the facts.',
  KEEPS_WHAT_YOU_SAVE,
  "This memory core carries Recall: the owner's memory maps and prompts for agents.",
  'Before another distinct task, call recall_match with one line on it and apply a strong match.',
  'In a domain the owner has mapped, recall_index lists the maps: recall_open one and follow its options instead of searching blind.',
  "Pass intent= (one line on why you came) on recall_go and the other recall calls, for the owner's recall log.",
  'Before building a mini app with the app_* tools, read app_authoring_guide: host.me() (who runs the app), host.db, host.tools.call, the team and client level rules.',
  // Files read at upload have a file database: named here so folder_list
  // and file_get are listed in full on the tool map too (map-surface.ts).
  "A sheet, plan or drawing read at upload has a file database: find files with search, folder_list or file_list (data: true lists those with one); file_get names its tabs. Read a drawing's words, tags and line numbers, or a sheet's rows, with file_sql (no model cost) before any vision call.",
  // Loaded on every connection, so a pointer: circuit_trace's result
  // carries the steps the internal agents' skills give (`workflow`, one
  // text: @mantle/tools circuit-trace/workflow.ts).
  CIRCUIT_STEPS_POINTER,
].join(' ');

/** Create a fresh `McpServer` with the full Mantle tool surface, scoped to
 *  `ownerId`. This is the STDIO entry's builder — no port, no token, spawned by
 *  a client on a machine the owner controls — so it registers the stdio
 *  posture. The HTTP route builds its own server per request and registers
 *  onto it with `transport: 'http'` (server/web/app/api/mcp/route.ts). */
export function buildMantleMcpServer(ownerId: string): McpServer {
  // The tool map unless the box turns it off (MANTLE_MCP_TOOL_MAP=0): a
  // stdio client has no URL to ask with.
  const onMap = feature('mcpToolMap');
  const instructions = onMap
    ? `${MANTLE_MCP_INSTRUCTIONS} ${MCP_MAP_INSTRUCTIONS}`
    : MANTLE_MCP_INSTRUCTIONS;
  const server = new McpServer({ name: 'mantle', version: '0.0.1' }, { instructions });
  const map = onMap ? new McpToolMap(instructions) : undefined;
  registerMantleTools(server, ownerId, { transport: 'stdio', ...(map ? { map } : {}) });
  // Last: a tool registered after the map's list is never listed.
  map?.register(server);
  return server;
}
