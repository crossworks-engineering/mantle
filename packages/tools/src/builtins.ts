/**
 * Built-in tool handlers — wrappers around existing workspace functions so
 * the agent runtime can call them via the same dispatch path as user-defined
 * tools. Every entry maps 1:1 to a row that gets upserted into the `tools`
 * table on agent boot.
 *
 * Slug convention: snake_case, matching the MCP tool name where one exists,
 * so the same name surfaces to Claude Code and to in-app agents.
 */

import { type BuiltinToolDef } from './types';
import { withPolicyFlags } from './tool-policy';
import { WORKER_DELEGATION_TOOLS } from './builtins-workers';
import { TRANSLATE_TOOLS, TRANSLATOR_SETTINGS_TOOLS } from './builtins-translate';
import { SEARCH_LANGUAGES_TOOLS } from './builtins-search-languages';
import { VIDEO_TOOLS } from './builtins-video';
import { IMAGE_TOOLS } from './builtins-images';
import { EVENT_TOOLS } from './builtins-events';
import { PROFILE_TOOLS } from './builtins-profile';
import { TASK_TOOLS } from './builtins-tasks';
import { LOGIN_APP_DATA_TOOLS } from './builtins-app-data';
import { WORKSPACE_TOOLS } from './builtins-workspaces';
import { BULLETIN_TOOLS } from './bulletin/tools';
import { USERS_TOOLS } from './builtins-users';
import { PERSONA_TOOLS } from './builtins-persona';
import { TERMINAL_TOOLS } from './builtins-terminal';
import { SANDBOX_TOOLS } from './builtins-sandbox';
import { RECALL_TOOLS } from './builtins-recall';
import { RECALL_WRITE_TOOLS } from './builtins-recall-write';
import { RECALL_OWNER_TOOLS } from './builtins-recall-owner';
import { REPLAY_TOOLS } from './builtins-replay';
import { RESEARCH_TOOLS } from './builtins-research';
import { CRAWL_TOOLS } from './builtins-crawl';
import { CURATION_TOOLS } from './builtins-curation';
import { NOTE_TOOLS } from './builtins-notes';
import { TREE_OPERATOR_TOOLS, TREE_TOOLS } from './builtins-tree';
import { EMAIL_TOOLS } from './builtins-email';
import { PAGE_TOOLS } from './builtins-pages';
import { DRAW_TOOLS } from './builtins-draws';
import { SHARE_TOOLS } from './builtins-share';
import { APP_TOOLS, APP_DATA_TOOLS } from './builtins-apps';
import { CODE_TOOLS } from './code/tools';
import { APP_GUIDE_TOOLS } from './builtins-app-guide';
import { TABLE_TOOLS } from './builtins-tables';
import { TOOL_RESULT_TOOLS } from './builtins-tool-results';
import { CONTACT_TOOLS } from './builtins-contacts';
import { JOURNAL_TOOLS } from './builtins-journal';
import { FORMULA_TOOLS } from './builtins-formulas';
import { CALCULATE_TOOLS } from './builtins-calculate';
import { DIAGRAM_TOOLS } from './builtins-diagrams';
import { FILE_SQL_TOOLS } from './builtins-file-sql';
import { PRESENT_TOOLS, DIAGRAM_RENDER_TOOLS } from './builtins-presents';
import { MESSENGER_TOOLS } from './builtins-messenger';
import { CANVAS_LIBRARY_TOOLS } from './builtins-canvas-library';
import { DESIGN_GUIDE_TOOLS } from './builtins-design-guide';
import { PEER_TOOLS } from './builtins-peers';
import { SHARED_TOOLS } from './builtins-shared';
import { KB_TOOLS } from './kb/tools';
import { EVAL_TOOLS } from './builtins-eval';
import { FLEET_STATUS_TOOLS } from './builtins-box-status';
import { UPDATE_NOTICE_TOOLS } from './builtins-update-notice';
import { RUN_TOOLS } from './builtins-runs';
import { TOOLSMITH_TOOLS } from './builtins-toolsmith';
import { VAULT_KEY_TOOLS } from './toolsmith/vault-keys';
import { GATEWAY_SERVICE_TOOLS } from './toolsmith/gateway-services';
import { SERVICE_TOOLS } from './builtins-services';
import { EXTRACTION_TOOLS } from './builtins-extraction';
import { AI_WORKER_TOOLS } from './builtins-ai-workers';
import { MODEL_CHECK_TOOLS } from './builtins-model-check';
import { SYNC_TOOLS } from './builtins-sync';
import { PIPELINE_TOOLS } from './pipelines';
import { LOCATION_TOOLS } from './builtins-locations';
import { EXPORT_TOOLS } from './builtins-export';
import { DOCUMENT_TOOLS, registerDocumentToolServices } from './builtins-documents';
import { registerToolService } from '@mantle/config';
import { ACCESS_TOOLS } from './builtins-access';
import { SHEET_TOOLS } from './builtins-sheets';
import { read_section, search_chunks, search_nodes, tree_list } from './builtins-search';
import {
  entity_facts,
  entity_mentions,
  entity_neighbors,
  entity_search,
  graph_path,
} from './builtins-entities';
import { brain_capacity, content_supersede, node_read, process_extraction } from './builtins-nodes';
import {
  file_copy,
  file_create,
  file_get,
  file_list,
  file_move,
  file_read,
  file_rename,
  file_set_indexing,
  folder_copy,
  folder_describe,
  folder_get_by_path,
  folder_list,
  folder_move,
  folder_rename,
  folder_set_indexing,
} from './builtins-files';
import { secret_create } from './builtins-secrets';
import { telegram_send } from './builtins-telegram';
import { TELEGRAM_OPERATOR_TOOLS } from './builtins-telegram';
import { PENDING_TOOLS, WORKER_GROUP_TOOLS } from './builtins-pending';
import { FILE_OPERATOR_TOOLS, FILE_PROCESSING_TOOLS } from './builtins-files';
import { FILE_HISTORY_TOOLS } from './builtins-files';
import { FILE_REINDEX_TOOLS } from './builtins-files';
import { FILE_EXTRACT_TOOLS } from './builtins-files';
import { NOTE_OPERATOR_TOOLS } from './builtins-notes';
import { invoke_agent } from './builtins-delegation';

export const BUILTIN_TOOLS: BuiltinToolDef[] = [
  search_nodes,
  search_chunks,
  read_section,
  tree_list,
  entity_search,
  entity_neighbors,
  graph_path,
  entity_facts,
  entity_mentions,
  brain_capacity,
  folder_list,
  folder_get_by_path,
  file_list,
  file_get,
  file_read,
  node_read,
  content_supersede,
  secret_create,
  file_create,
  file_rename,
  folder_rename,
  folder_describe,
  file_set_indexing,
  folder_set_indexing,
  file_move,
  file_copy,
  folder_move,
  folder_copy,
  telegram_send,
  process_extraction,
  invoke_agent,
  // Worker-delegation tools live in builtins-workers.ts so they can
  // share helpers without bloating this file. Each one bridges
  // Saskia's agency to a configured ai_workers row — TTS, vision,
  // summarizer.
  ...WORKER_DELEGATION_TOOLS,
  // translate: the Translator worker's one tool (builtins-translate.ts).
  ...TRANSLATE_TOOLS,
  // video_ingest: an uploaded video or audio file (its file id) to a
  // timestamped transcript page; the parser service takes the audio out,
  // speech to text does the rest. Uploads only, no links. Owner-only
  // (`video-ingest` tool group).
  ...VIDEO_TOOLS,
  // Showing a stored image back to the user — the one image tool that turns
  // pixels into pixels rather than into words. The display half of the
  // extracted-document-images feature.
  ...IMAGE_TOOLS,
  // Event CRUD — mirrors the MCP event tools so Saskia can schedule
  // and manage calendar items from chat. None require_confirm by
  // operator choice; flip per-row in the tools table if you want
  // approval gates.
  ...EVENT_TOOLS,
  // Task CRUD — mirrors the MCP task tools so Saskia can capture and
  // manage tasks from chat. None require_confirm (trivially reversible).
  ...TASK_TOOLS,
  // App data on a login's own MCP connection (every login). In no agent's
  // group: only MCP offers them.
  ...LOGIN_APP_DATA_TOOLS,
  // The caller's workspaces: where a create may land. mcpOnly.
  ...WORKSPACE_TOOLS,
  // A workspace's front page (docs/bulletin.md): MCP only, as the caller.
  ...BULLETIN_TOOLS,
  ...USERS_TOOLS,
  // Persona self-edit — lets Saskia adjust her own style/relationship
  // notes when the user explicitly asks ("be more professional").
  // Scoped resolution + soft-retire; pure logic in @mantle/db.
  ...PERSONA_TOOLS,
  // Free-form terminal — UNRESTRICTED shell access for a power-user's
  // dedicated coder/ops agent (not for the untrusted-inbound responder).
  // See builtins-terminal.ts for the safety rationale.
  ...TERMINAL_TOOLS,
  // CLI sandboxes — isolated persistent containers for untrusted/project
  // work, run_terminal's contained sibling. See builtins-sandbox.ts.
  ...SANDBOX_TOOLS,
  // Recall — time-windowed replay of past conversations from the
  // permanent message archive. The toolset for the `remy` recall agent
  // (find_window locates via digests, replay_window pulls raw turns).
  ...RECALL_TOOLS,
  ...RECALL_WRITE_TOOLS,
  ...RECALL_OWNER_TOOLS,
  ...REPLAY_TOOLS,
  // Research — outward to the live internet via Perplexity Sonar. The
  // raw-search primitive for the `researcher` agent; the smart layer is
  // the agent that wraps it (plan → search → cross-check → synthesise).
  ...RESEARCH_TOOLS,
  // Crawl — whole-site ingestion via the Firecrawl CLOUD API (map = discover
  // URLs, crawl = fetch pages as markdown → documentation collection at
  // retrieval depth). Owner-only (`crawl` tool group); spends the operator's
  // Firecrawl credits, so never wired to a cron/trigger.
  ...CRAWL_TOOLS,
  // Model curation — OpenRouter Data API reads (rankings/benchmarks/task
  // classes/catalog) + the curated_models pool store behind /models/pools.
  // The Curator specialist's kit; advisory only, never touches live routing.
  ...CURATION_TOOLS,
  // Notes — persist a markdown note (auto-indexed into the brain). Lets
  // Saskia keep research findings she's decided are worth saving.
  ...NOTE_TOOLS,
  ...TREE_TOOLS,
  // Email — send mail from the user's own mailbox via provider SMTP. Pairs
  // with web_search/researcher ("research X and email it to me").
  ...EMAIL_TOOLS,
  // Pages — author rich documents (CRUD). Saskia writes the rich-markdown
  // dialect; markdownToDoc converts it to the ProseMirror JSON pages store.
  // page_delete is requires_confirm (irreversible).
  ...PAGE_TOOLS,
  // Draw — READ-ONLY access to the whiteboard workspace: list + read the
  // committed scene as text. Authoring stays on the canvas (see
  // docs/draw.md).
  ...DRAW_TOOLS,
  // Generic sharing — mint/revoke a viewable link for ANY shareable item
  // (note/task/event/file/app/table/folder); the type-agnostic counterpart
  // of page_share. node_share is requires_confirm (publishes outward).
  ...SHARE_TOOLS,
  // Apps — Appsmith authors mini apps (TSX), builds them with esbuild, and
  // declares the api_tools/sqlite they use. app_delete + app_publish are the
  // admin subset; the broker enforces the per-app tool allowlist at runtime.
  ...APP_TOOLS,
  // Code: view, search and edit a source tree in place (an app's draft;
  // code/tools.ts), the text editor tool's verbs over MCP and in the brain.
  ...CODE_TOOLS,
  // App-data reads for the responder — query a mini app's SQLite (read-only).
  ...APP_DATA_TOOLS,
  // Tables — author + operate typed database grids (CRUD + row/column/cell
  // edits + totals + saved views). Stable row/column ids make "do row X" /
  // "total column Y" addressable; structural edits write to draft_data.
  ...TABLE_TOOLS,
  // read_result — dereference a spilled (oversized) tool result by handle:
  // page / grep / semantic query. The tool-loop always offers this so a
  // stored handle is never a dead end. Read-only.
  ...TOOL_RESULT_TOOLS,
  // Contacts — the index of people/orgs Saskia may email (and later SMS).
  // Contacts list IS the email allowlist; adding a contact extends reach.
  // Saskia adds/edits only when explicitly asked (tool descriptions emphasise).
  ...CONTACT_TOOLS,
  // Journal — the user's first-person self-knowledge (who they are, work,
  // family, feelings). Source of the always-on identity context. Saskia can
  // add/refine entries when the user shares something durable about themselves.
  ...JOURNAL_TOOLS,
  ...FORMULA_TOOLS,
  ...CALCULATE_TOOLS,
  // Diagram guides: the design system's type list and per-type drawing
  // instructions, read from the guide files baked into the image.
  ...DIAGRAM_TOOLS,
  ...FILE_SQL_TOOLS,
  // What the brain did with one file, and the items made from it.
  ...FILE_PROCESSING_TOOLS,
  // Read files again, and the files that need it.
  ...FILE_REINDEX_TOOLS,
  // An archive's contents, extracted on a person's ask.
  ...FILE_EXTRACT_TOOLS,
  ...DIAGRAM_RENDER_TOOLS,
  ...PRESENT_TOOLS,
  ...CANVAS_LIBRARY_TOOLS,
  // The design guide (Impeccable, adapted): what builders read before a
  // mini app, a deck or a dashboard (docs/design-guide/).
  ...DESIGN_GUIDE_TOOLS,
  // The messenger (Messenger V1): MCP only, as the caller, no spend.
  ...MESSENGER_TOOLS,
  // Federation — query other people's Mantles for data they've shared with
  // you. Outbound half of docs/federation.md; reads only what a peer granted.
  ...PEER_TOOLS,
  ...SHARED_TOOLS,
  // A workspace's knowledge base, a view of its pages, files and presents
  // (docs/knowledge-base.md): MCP only, as the caller.
  ...KB_TOOLS,
  // Retrieval-quality self-check (recall_eval) — heartbeat-driven monitoring.
  ...EVAL_TOOLS,
  // The fleet monitor: this box's status as numbers (box_status), and the
  // watched linked brains' (peer_status, box_status over their link only).
  // docs/federation.md "Status links".
  ...FLEET_STATUS_TOOLS,
  // The "Update In Progress" notice every login sees while the box updates
  // (update_notice_on / update_notice_off; the settings area).
  ...UPDATE_NOTICE_TOOLS,
  // Toolsmith — author/test/group/grant templated HTTP API tools (+ web_fetch
  // for reading API docs). Granted to the Toolsmith specialist; mirrored over
  // MCP so Claude Code can drive the same flow. http-only by design.
  ...TOOLSMITH_TOOLS,
  // Profile — adjust time-aware preferences (timezone) in-conversation, so a
  // travelling user's "Current time" stays right without a trip to Settings.
  ...PROFILE_TOOLS,
  // Locations — the local half of geo awareness: save a resolved place, find
  // saved places nearby (cache reader), haversine distance, and route_map (the
  // one that calls Mapbox — renders a route polyline to an inline PNG artifact).
  // Reverse-geocoding / search / directions are seeded Mapbox HTTP tools.
  ...LOCATION_TOOLS,
  // Export — render a page/note to Word (.docx) or a table to Excel (.xlsx) and
  // save it where an export lands (Auto-filed / Exports when the caller may change it, else
  // the top of Files: saveExport). Shares @mantle/content's resolveExport with
  // the web download button, so the assistant and the UI emit identical files.
  ...EXPORT_TOOLS,
  // The documents engine (Gotenberg): PDF and picture renders, Office to
  // PDF, the PDF tools. Hidden while the `documents` service is off
  // (registered with the config's gate right below).
  ...DOCUMENT_TOOLS,
  ...ACCESS_TOOLS,
  ...SHEET_TOOLS,
  // Runner queues — durable, inspectable execution plans (docs/runs.md).
  // Responder-only via the `runs` tool group; creation gated by MANTLE_RUNS.
  ...RUN_TOOLS,
  // Owner-only operator surface: the approval queue, the runner's worker
  // panels, and the Telegram inbox controls. Every def is `mcpOnly`, so these
  // are registered here (one implementation, one dispatch path) but never
  // seeded into `tools` and never nameable by a manifest group — no agent can
  // hold them. See BuiltinToolDef.mcpOnly.
  ...PENDING_TOOLS,
  ...WORKER_GROUP_TOOLS,
  ...TELEGRAM_OPERATOR_TOOLS,
  // The vault's write tools (api_key_set/test/delete/import): an owner's
  // client puts a secret in; no agent is ever granted a vault write.
  ...VAULT_KEY_TOOLS,
  ...GATEWAY_SERVICE_TOOLS,
  ...SERVICE_TOOLS,
  // The extractor's lane settings (extraction_get / extraction_set): an
  // Admin user's client reads and sets them as the settings screen does.
  ...EXTRACTION_TOOLS,
  // The AI workers (ai_worker_list / ai_worker_set / ai_worker_delete): an
  // Admin user's client runs the AI workers screen's saves (mcpOnly).
  ...AI_WORKER_TOOLS,
  ...MODEL_CHECK_TOOLS,
  // The Translator's models, set over MCP (mcpOnly).
  ...TRANSLATOR_SETTINGS_TOOLS,
  // The brain's search languages, set over MCP (mcpOnly).
  ...SEARCH_LANGUAGES_TOOLS,
  // The Sync service's accounts (sync_*): an Admin user's client runs them
  // as the account screens do.
  ...SYNC_TOOLS,
  // The pipelines list (docs/pipelines.md): an Admin user's client reads it.
  ...PIPELINE_TOOLS,
  ...FILE_OPERATOR_TOOLS,
  // A file's kept versions (file history): list, restore, delete.
  ...FILE_HISTORY_TOOLS,
  ...NOTE_OPERATOR_TOOLS,
  ...TREE_OPERATOR_TOOLS,
  // The mini-app authoring guide for an MCP client (in-app agents carry the
  // app_authoring skill instead).
  ...APP_GUIDE_TOOLS,
];

// The documents tools need the documents service: say so to the config's
// gate here, where every process that lists builtins passes.
registerDocumentToolServices();

// The email and contact tools need the Sync service (outside accounts: mail,
// contacts, calendar feeds, Microsoft). Off, an agent's list and MCP leave
// them out (docs/services.md, "Sync").
for (const t of [...EMAIL_TOOLS, ...CONTACT_TOOLS, ...SYNC_TOOLS]) {
  registerToolService(t.slug, 'sync');
}

// Each definition's `readOnly` and `spends` read its policy.
for (const def of BUILTIN_TOOLS) withPolicyFlags(def);

// There is no flat "default assistant grant": a generalist persona's
// capability is the union of its granted tool GROUPS (the manifest persona's
// `toolGroupSlugs`; see server/web/lib/system-manifest/manifest.ts). The
// specialist/destructive split lives in the group taxonomy (terminal /
// research / federation / replay-search groups + the `*-admin` delete groups).

// The group constants live with their tools; index.ts and mcp-core import
// them from here.
export { SEARCH_TOOLS } from './builtins-search';
export { ENTITY_TOOLS } from './builtins-entities';
export { NODE_READ_TOOLS, CONTENT_CURATION_TOOLS, INGEST_TOOLS } from './builtins-nodes';
export { SECRET_TOOLS } from './builtins-secrets';
export {
  FILE_CREATE_TOOLS,
  FILE_MANAGE_TOOLS,
  FILE_OPERATOR_TOOLS,
  FILE_PROCESSING_TOOLS,
  FILE_TOOLS,
} from './builtins-files';
export { FILE_HISTORY_TOOLS } from './builtins-files';
export { FILE_REINDEX_TOOLS } from './builtins-files';
export { FILE_EXTRACT_TOOLS } from './builtins-files';
export { TELEGRAM_TOOLS, TELEGRAM_OPERATOR_TOOLS } from './builtins-telegram';
export { PENDING_TOOLS, WORKER_GROUP_TOOLS } from './builtins-pending';
export { DELEGATION_TOOLS } from './builtins-delegation';
