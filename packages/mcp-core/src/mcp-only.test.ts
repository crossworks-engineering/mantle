/**
 * `mcpOnly` builtins: on the MCP surface, off every agent's.
 *
 * These are operator controls: the approval queue, the runner panels, the
 * Telegram inbox. Before tier 3 of the 2026-09-02 audit they were hand-written
 * `server.tool(...)` calls, which is why they had no test at all. Promoting
 * them to builtins gave them one implementation; the risk that created is the
 * opposite one: a builtin is the thing agents get granted, and an in-app agent
 * has no business holding these. (A person's act is no tool's at all: see
 * person-only-acts.test.ts.)
 *
 * So this pins BOTH halves: every mcpOnly def is registered on the MCP surface,
 * and none of them is seedable or nameable by a manifest tool group.
 */

import { describe, expect, it } from 'vitest';

import { BUILTIN_TOOLS, listSeedableBuiltins } from '@mantle/tools';

import { registerMantleTools } from './build-server';

type Handler = (args: Record<string, unknown>) => Promise<unknown>;

function registeredSlugs(): Set<string> {
  const out = new Set<string>();
  const fakeServer = {
    registerTool: (name: string, _config: unknown, _h: Handler) => {
      out.add(name);
    },
  };
  registerMantleTools(fakeServer as never, 'owner-1', { transport: 'stdio' });
  return out;
}

const MCP_ONLY = BUILTIN_TOOLS.filter((t) => t.mcpOnly)
  .map((t) => t.slug)
  .sort();

describe('mcpOnly builtins', () => {
  it('is exactly the owner-operator set — a new entry is a deliberate act', () => {
    expect(MCP_ONLY).toEqual(
      [
        // The AI workers (docs/route-tool-bridge.md): an Admin user's client
        // reads and saves them through the routes' own saves.
        'ai_worker_delete',
        'ai_worker_list',
        'ai_worker_set',
        // The vault's writes (vault v2 part 1): an owner's client puts a
        // secret in; no agent is granted a vault write.
        'api_key_delete',
        'api_key_import',
        'api_key_set',
        'api_key_test',
        'app_authoring_guide',
        // The model check (docs/models.md): an Admin user's client
        // reads whether the box runs the default models; read-only.
        'config_models_check',
        // The extractor's lane settings (docs/embeddings.md, the lanes): an
        // Admin user's client reads and sets them, as the settings screen.
        'extraction_get',
        'extraction_set',
        'file_delete',
        // A file's kept version deleted for good (file history): an owner's
        // client only, as file_delete.
        'file_history_delete',
        // Reading files again (docs/files.md 8d): a member's own client and
        // MCP connection; no tool group holds it, as pipeline_run.
        'file_reindex',
        // file_upload is no longer here (2026-11-03): seeded so a mini app
        // can declare it, held by the `app-files` group and no agent.
        'folder_create',
        'folder_delete',
        // The service gateway's registry (docs/gateway.md): an Admin user's
        // client registers a box service; no agent decides where calls go.
        'gateway_service_list',
        'gateway_service_set',
        // The messenger (Messenger V1): every login's chats, MCP only until
        // the agent tool group of Phase 6.
        'kb_read',
        'kb_set',
        'messenger_attachment_save',
        'messenger_create',
        'messenger_directory',
        'messenger_list',
        'messenger_mark_read',
        'messenger_open',
        'messenger_send',
        'messenger_update',
        'messenger_wait',
        'note_delete',
        'pending_get',
        'pending_list',
        'pending_reject',
        // The pipelines (docs/pipelines.md): an Admin user's client reads
        // the list, sets and tests a pipeline and reads its older files
        // again, and a member's runs one on a file or folder; no tool group
        // holds them in phase 2.
        'pipeline_answer',
        'pipeline_asks',
        'pipeline_get',
        'pipeline_install',
        'pipeline_list',
        'pipeline_remove',
        'pipeline_reread',
        'pipeline_run',
        'pipeline_set',
        'pipeline_test',
        'pipeline_waiting',
        'recall_card_set_slug',
        'recall_cards_reorder',
        'recall_map_delete',
        'recall_map_get',
        'recall_map_set_slug',
        'recall_pending',
        'recall_revisions',
        // Linking boxes (Settings > Linked memory cores), and the boxes a
        // workspace reads: a System user's client, never an in-brain agent.
        'peer_link',
        'peer_rotate',
        'peer_unlink',
        'peer_update',
        'workspace_resource_set',
        // The brain's search languages (Settings): an Admin user's client
        // reads and sets them as the settings screen does.
        'search_languages',
        // Settings > Services (docs/services.md): an Admin user's client
        // reads and switches the box's optional services.
        'service_list',
        'service_set',
        // The Sync service's accounts (docs/services.md "Sync", plan M3): an
        // Admin user's client runs the account screens' actions.
        'sync_drive_browse',
        'sync_drive_set',
        'sync_feed_set',
        'sync_mailbox_set',
        'sync_microsoft_app_set',
        'sync_microsoft_set',
        'sync_remove',
        'sync_run',
        'sync_status',
        'telegram_edit',
        'telegram_mark_processed',
        'telegram_pair',
        'telegram_pending',
        'telegram_react',
        'translator_settings',
        'tree_folder_delete',
        // A folder's items as its screen lists them: a linked box draws a
        // shared workspace with it.
        'tree_folder_items',
        'worker_group_ensure',
        'worker_group_list',
        'workspaces_list',
        // A workspace's front page (docs/bulletin.md), read and set.
        'bulletin_read',
        'bulletin_set',
        'users_list',
        'workspace_user_set',
        // The users area's audit trail (Settings > Audit): who did what.
        'audit_list',
        // A login's own sign-in (Settings > Users): its email and its
        // company sign-in link, by the routes' own functions.
        'user_email_set',
        'user_sso_list',
        'user_sso_set',
      ].sort(),
    );
  });

  it('every one of them is registered on the MCP surface', () => {
    const registered = registeredSlugs();
    const missing = MCP_ONLY.filter((slug) => !registered.has(slug));
    expect(missing, `mcpOnly builtins absent from the MCP surface: ${missing.join(', ')}`).toEqual(
      [],
    );
  });

  it("none of them is seeded into the owner's tools table", () => {
    const seeded = new Set(listSeedableBuiltins().map((d) => d.slug));
    const leaked = MCP_ONLY.filter((slug) => seeded.has(slug));
    expect(leaked, `mcpOnly builtins that would be seeded: ${leaked.join(', ')}`).toEqual([]);
  });

  // The other half of the invariant — that no manifest tool group can NAME one
  // of these — is pinned where the manifest lives:
  // server/web/lib/system-manifest/manifest.test.ts.
});
