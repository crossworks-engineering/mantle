/**
 * W7a fix round 1: the lists the Admin gate and the item edit check run on
 * stay true to the builtins they name.
 *
 *  - H1: a tool that runs WHOLE on the system pool (`systemWhole`) is an
 *    Admin-area tool that names no item: no node precondition, no item
 *    write target, no item id argument. Every other area tool runs in the
 *    caller's scope.
 *  - M2: every item write target names a real builtin and one of its
 *    arguments; every builtin that writes and declares a node precondition
 *    on an id it changes is listed (or named here as one that does not
 *    change the item it reads).
 */
import { describe, expect, it, vi } from 'vitest';

// The drawing readers and tools are Enterprise Edition code (switch `cad`,
// LICENSE-EE.md): on for this file, before any module reads the switch.
vi.hoisted(() => {
  process.env.MANTLE_EDITION_FEATURES = 'cad=on';
});

const area = vi.hoisted(() => ({ users: false, scope: true }));
vi.mock('./admin-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./admin-gate')>()),
  callerHasArea: vi.fn(async (a: string) => a === 'users' && area.users),
  callerScope: vi.fn(() => (area.scope ? { kind: 'user', loginId: 'l', ws: [], modWs: [] } : null)),
}));

import { gateLists, type GateCaller } from '@mantle/db';
// The gate's narrowers and the `tool` source (gateLists reads them).
import './gate-narrowers';
import { getBuiltin, listBuiltins } from './registry';
import { builtinToolGatePolicy, builtinToolRef } from './tool-gate-policy';
import { policyAdminOnly, policyArea, policySystemWhole } from './tool-policy';

// Read from each builtin's policy (A5 step 6a deleted the list views).
/** The builtins that run whole on the system pool. */
const systemWhole = () => listBuiltins().filter((d) => policySystemWhole(d.policy));
/** A builtin's Admin area, or null. */
const areaOf = (slug: string) => {
  const def = getBuiltin(slug);
  return def ? policyArea(def.policy) : null;
};
/** Writes whose node precondition names an item they only READ (a source
 *  they copy, convert, import, show or send), or a folder they create in
 *  (the database's create check). */
const READS_ITS_ITEM: ReadonlySet<string> = new Set([
  'present_export',
  'drawing_redraw',
  'file_copy',
  'folder_copy',
  'note_from_file',
  'note_from_page',
  'page_from_file',
  'page_from_note',
  'page_from_notes',
  'page_from_journal',
  'page_create',
  'table_from_file',
  'tree_folder_create',
  'show_image',
  'video_ingest',
  'export_node',
  'pdf_render',
  'screenshot_render',
  'sandbox_import',
  'peer_file_copy',
  'email_page',
  'app_import',
  'translate',
]);

/**
 * Writes that take an item-like id but are not on the item write list, each
 * with why (W7 integration fix 2, hardening): the id names something that is
 * not an item the scope edits, a source the tool only reads, or a folder a
 * create lands in (the database's create check), or the handler checks it.
 */
const NOT_AN_ITEM_WRITE: ReadonlyMap<string, string> = new Map([
  // The Sync service's accounts (Sync plan M3): each id names an outside
  // account, a drive or a feed in the Sync service's own state, not an item.
  ...[
    'sync_drive_set',
    'sync_feed_set',
    'sync_mailbox_set',
    'sync_microsoft_app_set',
    'sync_microsoft_set',
    'sync_remove',
    'sync_run',
  ].map((slug): [string, string] => [
    slug,
    "an outside account in the Sync service's state, not an item",
  ]),
  // The AI workers (docs/route-tool-bridge.md): the id names an ai_workers
  // row, an admin setting of the settings area, not an item.
  ...['ai_worker_set', 'ai_worker_delete'].map((slug): [string, string] => [
    slug,
    'an AI worker row of the settings area, not an item',
  ]),
  ['app_data_write', "the app's MCP access switch and the login's Write switch, in the handler"],
  ['app_import', 'reads the file it imports; the new app is a create'],
  ['app_undelete', "a deleted app: its home's Moderators only, in the handler (app-trash)"],
  ['export_node', 'reads the item it exports; the file it saves is a create'],
  [
    'pdf_render',
    'reads the page or drawing it prints (the render cookie) and its input files; the PDF is a create',
  ],
  [
    'screenshot_render',
    'reads the page or drawing it pictures and its input files; the picture is a create',
  ],
  ['office_to_pdf', 'reads the files it converts; the PDF is a create'],
  ['pdf_tools', 'reads the PDFs it works on; the result is a create'],
  ['file_copy', 'reads the source; the copy is a create'],
  ['folder_copy', 'reads the source; the copy is a create'],
  ['generate_image', 'reads its input images; the image is a create'],
  ['invoke_agent', "hands item ids to a child turn that runs in the caller's scope"],
  [
    'messenger_send',
    "client_msg_id is the sender's retry key, not an item: a chat the caller is in",
  ],
  ['note_from_file', 'reads the source; the note is a create'],
  ['note_from_page', 'reads the source; the note is a create'],
  ['translate', 'reads the source; a saved copy is a create'],
  ['page_create', "a create: the folder's create check is the database's"],
  ['page_from_journal', 'reads the entries; the page is a create'],
  ['present_export', 'reads the canvas it exports; the file it saves is a create'],
  ['peer_file_copy', "reads a linked memory core's file; the copy is a create"],
  ['pending_reject', "a pending call, not an item: the caller's own (rejectPendingCall)"],
  [
    'pipeline_reread',
    "a built-in pipeline id, not an item: the settings area; it queues the box's older files",
  ],
  ['pipeline_set', 'a built-in pipeline id, not an item: the settings area (a box setting)'],
  ['pipeline_remove', 'a pipeline id, not an item: the settings area (a box setting)'],
  ['run_append', 'a run, not an item: the runs scope check'],
  ['run_audit', 'a run, not an item: the runs scope check'],
  ['run_cancel', 'a run, not an item: the runs scope check'],
  ['sandbox_create', 'only the memory core owner mounts a folder (the sandbox mount rule)'],
  ['sandbox_import', 'reads the file it imports into a sandbox'],
  ['show_image', 'reads the image it shows'],
  ['table_from_file', 'reads the source; the table is a create'],
  ['telegram_edit', "the anchor's Telegram chat and message ids: the anchor only"],
  ['telegram_mark_processed', "the anchor's Telegram inbox row: the anchor only"],
  ['telegram_react', "the anchor's Telegram chat and message ids: the anchor only"],
  ['telegram_send', "the anchor's Telegram chat id: allowlisted chats only"],
  ['tree_folder_create', "a create: the parent's create check is the database's"],
  ['video_ingest', 'reads the video file; the transcript is a create'],
]);

/**
 * The builtins whose item pre-check went in the pre-check removal: the
 * database refuses the same write itself, with both checks on, on the write
 * role where the pre-check ran (server/web/server/precheck-removal.db.test.ts
 * proves each). For each: the argument that names the item (null for one
 * named another way: a Recall map by its slug, a revision), what the write
 * needs of it, and the database's check that refuses it.
 */
type DatabaseChecked = Readonly<{
  param: string | null;
  need: 'read' | 'edit' | 'manage';
  check: string;
}>;

const WRITE = 'the write check (0278): edit of the item';
const DELETE = 'the delete check (0266): manage of the item';
const MOVE = 'the move check (0245, 0279): manage of the item';
const RECALL = 'the Recall edit checks (0280): edit of the map';
const TABLES = "the write check (0278) at the tables broker's checked statement";
const SNAPSHOTS = 'the node_snapshots edit check (0280)';
const APP_CODE =
  "the apps edit check (0280, D4): manage of the app's home; lockAppRow asks it first (F4 round 3, M3)";
const SUBTREE = 'the write check (0278); a rename, mantle_subtree_rewrite (0282)';

/** A library's own item check (assertItemRight), asked before anything is
 *  written (pre-check removal Part 3). */
const lib = (where: string) => `the library asks it first (assertItemRight): ${where}`;

const entry = (param: string | null, need: DatabaseChecked['need'], check: string) =>
  Object.freeze({ param, need, check });

const DATABASE_CHECKED: ReadonlyMap<string, DatabaseChecked> = new Map([
  ['note_update', entry('id', 'edit', WRITE)],
  ['task_update', entry('id', 'edit', WRITE)],
  // Written as the system step 'task-files' (the folder is Auto-filed's):
  // the library asks edit of the task first, not the write check (0278).
  [
    'task_file_add',
    entry('id', 'edit', lib('addTaskFile: systemStep task-files, before any write')),
  ],
  [
    'task_file_remove',
    entry('id', 'edit', lib('removeTaskFile: systemStep task-files, before the delete')),
  ],
  // Written as the system step 'submissions' (the copy in Admin and the
  // other side's task are not the caller's): edit of the task first.
  ['task_submit', entry('id', 'edit', lib('submitTask: systemStep submissions, before any write'))],
  [
    'task_reply',
    entry('id', 'edit', lib('replyToSubmission: systemStep submissions, before any write')),
  ],
  ['event_update', entry('id', 'edit', WRITE)],
  ['formula_update', entry('id', 'edit', WRITE)],
  ['contact_update', entry('id', 'edit', WRITE)],
  ['journal_update', entry('id', 'edit', WRITE)],
  ['note_delete', entry('id', 'manage', DELETE)],
  ['task_delete', entry('id', 'manage', DELETE)],
  ['event_delete', entry('id', 'manage', DELETE)],
  ['formula_delete', entry('id', 'manage', DELETE)],
  ['present_delete', entry('id', 'manage', DELETE)],
  ['present_update', entry('id', 'edit', lib('savePresentSource, before the save'))],
  // Its file_id is only read (file_sql's read); canvas_id, when given, is
  // saved as present_update saves a whole source.
  [
    'drawing_redraw',
    entry('canvas_id', 'edit', lib('savePresentSource (saveBuiltCanvas), before the save')),
  ],
  ['present_restore', entry('id', 'edit', lib('savePresentSource, before the save'))],
  ['contact_delete', entry('id', 'manage', DELETE)],
  ['journal_delete', entry('id', 'manage', DELETE)],
  ['page_update', entry('id', 'edit', WRITE)],
  ['page_update_draft', entry('id', 'edit', WRITE)],
  ['page_commit', entry('id', 'edit', WRITE)],
  [
    'page_history_restore',
    entry('id', 'edit', lib('restorePageVersion: assertItemRight, before the draft write')),
  ],
  ['page_discard_draft', entry('id', 'edit', WRITE)],
  ['page_replace_from_file', entry('page_id', 'edit', WRITE)],
  ['page_mention', entry('page_id', 'edit', WRITE)],
  ['page_delete', entry('id', 'manage', DELETE)],
  ['page_move', entry('id', 'manage', MOVE)],
  [
    'process_extraction',
    entry('node_id', 'edit', 'the handler asks edit first (itemWriteRefusal), before the signal'),
  ],
  // The file or the folder: the handler asks edit of the one it names
  // (assertItemRight), before any notify.
  ['pipeline_run', entry('file_id', 'edit', lib('the pipeline_run handler, before any notify'))],
  // The file: the handler asks edit of it (assertItemRight), before an
  // answer is kept or the run is queued.
  [
    'pipeline_answer',
    entry('file_id', 'edit', lib('pipelineAnswer, before any answer is kept or any notify')),
  ],
  // Each file: the handler asks edit of all of them at once
  // (itemWriteVerdicts), before anything is dropped or queued.
  ['file_reindex', entry('file_ids', 'edit', lib('reindexFiles, before any write or notify'))],
  // The archive: the handler asks its edit (itemWriteVerdicts) before the
  // stamp, the folder or the notify; the folder's create is the database's.
  [
    'file_extract_archive',
    entry('file_id', 'edit', lib('startArchiveExtract, before any write or notify')),
  ],
  // The Grant Access panel's own functions (@mantle/content grants.ts),
  // which ask their rules first; then the grant definer (0279) again.
  [
    'access_grant_add',
    entry(
      'node_id',
      'manage',
      "the grants panel's rules, then mantle_grant_change (0279): manage of the item, and a Moderator of the workspace",
    ),
  ],
  [
    'access_grant_remove',
    entry(
      'node_id',
      'read',
      "the grants panel's rules, then mantle_grant_change (0279): manage of the item, or a Moderator of the workspace",
    ),
  ],
  [
    'node_unshare',
    entry('id', 'edit', "the handler's own rule (closeLink), and link_close (0280)"),
  ],
  [
    'page_unshare',
    entry('id', 'edit', "the handler's own rule (closeLink), and link_close (0280)"),
  ],
  ['tree_folder_update', entry('folder_id', 'edit', SUBTREE)],
  ...(
    [
      'recall_card_put',
      'recall_card_delete',
      'recall_map_update',
      'recall_cards_reorder',
      'recall_map_set_slug',
      'recall_card_set_slug',
    ] as const
  ).map((slug) => [slug, entry(null, 'edit', RECALL)] as const),
  ['recall_map_delete', entry(null, 'manage', 'the delete check (0266): manage of the map')],
  ...(
    [
      'table_column_add',
      'table_column_update',
      'table_column_delete',
      'table_set_aggregate',
      'table_set_view',
      'table_row_add',
      'table_rows_add',
      'table_rows_upsert',
      'table_row_update',
      'table_row_delete',
      'table_cell_set',
      'table_tab_add',
      'table_tab_rename',
      'table_tab_delete',
    ] as const
  ).map((slug) => [slug, entry('table_id', 'edit', TABLES)] as const),
  ['table_commit', entry('id', 'edit', TABLES)],
  ['table_snapshot_restore', entry('id', 'edit', TABLES)],
  ['table_update', entry('id', 'edit', WRITE)],
  ['table_delete', entry('id', 'manage', DELETE)],
  ['table_snapshot_create', entry('id', 'edit', SNAPSHOTS)],
  ['table_snapshot_delete', entry('id', 'manage', SNAPSHOTS)],
  ['file_rename', entry('file_id', 'edit', WRITE)],
  // File history: a Moderator's (manage, or a Moderator of a workspace that
  // holds the file), asked before anything is read or written; then the
  // overwrite's own edit check, and the node_snapshots edit check (0280).
  [
    'file_history_restore',
    entry('file_id', 'edit', lib('restoreFileVersion: assertMayModerateFile, before the copy')),
  ],
  [
    'file_history_delete',
    entry('file_id', 'edit', lib('deleteFileVersion: assertMayModerateFile, before the delete')),
  ],
  ['file_set_indexing', entry('file_id', 'edit', WRITE)],
  ['folder_rename', entry('folder_id', 'edit', SUBTREE)],
  ['folder_describe', entry('folder_id', 'edit', WRITE)],
  [
    'folder_set_indexing',
    entry('folder_id', 'manage', 'setIndexingMode asks it first (assertItemRight, F4 round 3, M1)'),
  ],
  ['file_move', entry('file_id', 'manage', MOVE)],
  ['folder_move', entry('folder_id', 'manage', 'mantle_subtree_rewrite (0282), the move check')],
  ['folder_delete', entry('folder_id', 'manage', 'the delete check (0266), hidden rows (0282)')],
  ...(
    [
      'app_file_write',
      'app_file_delete',
      'app_source_set',
      'app_source_from_bundle',
      'app_adopt_update',
      'app_tools_set',
    ] as const
  ).map((slug) => [slug, entry('id', 'manage', APP_CODE)] as const),
  // The code tools' writes name the app by their target (`app:<id>`).
  ...(['code_edit', 'code_insert', 'code_write', 'code_undo'] as const).map(
    (slug) => [slug, entry('target', 'manage', APP_CODE)] as const,
  ),
  // The app timers (0355): the handler asks manage of the app first
  // (assertItemRight), and the write check on app_timers asks it again.
  ...(['app_timer_set', 'app_timer_delete', 'app_timer_run'] as const).map(
    (slug) =>
      [
        slug,
        entry(
          'app_id',
          'manage',
          lib('the handler, before the timer row; the write check (0278) on app_timers'),
        ),
      ] as const,
  ),
  ['app_snapshot_create', entry('id', 'edit', SNAPSHOTS)],
  ['app_snapshot_delete', entry('id', 'manage', SNAPSHOTS)],
  // Part 3: the last 29. Each library asks the item first (assertItemRight,
  // the one gateway), before any side effect, in every mode; the database's
  // check backs it where there is one.
  ['app_build', entry('id', 'manage', lib('buildAndStageApp, setDraftBuild (F4 round 3)'))],
  ['app_db_seed', entry('id', 'edit', lib('appDbSeed'))],
  ['app_db_schema_set', entry('id', 'manage', lib('the handler, before the trial and snapshot'))],
  ['app_delete', entry('id', 'manage', lib('deleteApp, before the pre_delete snapshot'))],
  ['app_snapshot_restore', entry('id', 'manage', lib('restoreAppSnapshot (data alone: edit)'))],
  ['app_update', entry('id', 'edit', lib('updateAppMeta (a description: manage)'))],
  ['file_delete', entry('file_id', 'manage', lib('deleteFileWithDerived; else the delete check'))],
  ['journal_resolve_gap', entry('id', 'edit', lib('resolveGapEntry, before the answer'))],
  ['page_split', entry('page_id', 'edit', lib('splitPage, before the children'))],
  ['page_extract_section', entry('page_id', 'edit', lib('extractSectionToPage'))],
  ['tree_folder_delete', entry('folder_id', 'manage', lib('deleteTreeFolder, before the lift'))],
  ['tree_item_move', entry('item_ids', 'manage', lib('moveTreeItems: the whole list first'))],
  [
    'tree_item_place',
    entry(
      'item_id',
      'edit',
      lib('placeTreeItem: Write on its folder, Admin at the top; the db: edit of item or folder'),
    ),
  ],
  ['app_table_export_set', entry('id', 'edit', lib('createAppTableExport'))],
  ['app_table_export_remove', entry('id', 'edit', lib('removeAppTableExport'))],
  ['content_supersede', entry('node_id', 'edit', lib('assertMaySupersede (supersede.ts)'))],
  ['app_duplicate', entry('id', 'read', lib('assertMayCopyApp: read; the data an edit'))],
  ['app_export', entry('id', 'read', lib('assertMayCopyApp: read; the data an edit'))],
  ['app_publish', entry('id', 'manage', lib('lockAppRow (F4 round 3, M3)'))],
  ['node_share', entry('id', 'edit', lib("assertMayLink: the login's and the scope's"))],
  ['page_share', entry('id', 'edit', lib("assertMayLink: the login's and the scope's"))],
  ...(
    [
      'page_block_append',
      'page_block_delete',
      'page_block_insert_after',
      'page_block_insert_before',
      'page_block_update',
      'page_blocks_apply',
    ] as const
  ).map((slug) => [slug, entry('page_id', 'edit', lib('saveDraft, before the rev'))] as const),
  ['page_from_file', entry('file_id', 'edit', lib('assertMaySupersede, before the page'))],
  ['page_from_note', entry('note_id', 'edit', lib('assertMaySupersede, before the page'))],
  ['page_from_notes', entry('note_ids', 'edit', lib('assertMaySupersede, before the page'))],
]);

describe('the writes the database checks (the pre-check removal)', () => {
  it('each is a builtin that declares no items now, its item argument one of its own', () => {
    // 72 entries went in Part 1 (69 builtins), the last 29 in Part 3; the
    // tree's custom order added tree_item_place; the code tools four;
    // app_source_from_bundle; app_adopt_update; the three app timer writes; less the three Recall
    // acts that are a person's (person-only-acts.ts); the two task file writes;
    // the two submission acts; drawing_redraw; pipeline_run; the two file
    // history acts (restore, delete a version); file_reindex;
    // file_extract_archive; the two grant tools; less access_set, gone;
    // pipeline_answer; page_history_restore.
    expect(DATABASE_CHECKED.size).toBe(121);
    for (const slug of DATABASE_CHECKED.keys()) {
      const def = getBuiltin(slug);
      expect(def, `${slug} is no builtin now: drop it`).not.toBeNull();
      const param = DATABASE_CHECKED.get(slug)!.param;
      const props = Object.keys(
        ((def!.inputSchema as { properties?: Record<string, unknown> }).properties ?? {}) as object,
      );
      if (param) expect(props, `${slug}.${param}`).toContain(param);
    }
  });
});

/**
 * The writes a workspace turn reaches (scope `any`, an owner-side tool on
 * the web and Telegram too) that name no item and create none, each with
 * why (the A8 fix round 1, L6): since F2 such a turn writes with its
 * user's rights, so every other one declares the items it changes
 * (`items`, read by the item pre-check) or what it creates.
 */
const WORKSPACE_TURN_NO_ITEMS: ReadonlyMap<string, string> = new Map([
  [
    'app_data_write',
    "an app's data: the app's MCP switch and the login's Write switch, in the handler",
  ],
  ['app_undelete', "a deleted app: its home's Moderators only, in the handler (app-trash)"],
  [
    'bulletin_set',
    "a workspace's own front page, not an item: its Moderators only, asked in the database (MCP only)",
  ],
  ['invoke_agent', "hands item ids to a child turn that runs in the caller's scope"],
  [
    'circuit_verify',
    'names a circuit, not an item: it writes only its answers on a drawing file the caller may edit (assertItemRight asks) and crop files in Auto-filed',
  ],
  ['route_map', 'draws a map for the reply; it changes no item'],
  ['kb_set', "a workspace's own setting: its definer asks for a Moderator (0423)"],
  ['messenger_create', "a chat, not an item: with people in the caller's directory (MCP only)"],
  ['messenger_send', 'a message as the caller in a chat it is in, not an item (MCP only)'],
  ['messenger_mark_read', "the caller's own read cursor, not an item (MCP only)"],
  ['messenger_update', "a chat's settings, set as its group admin by hand, not an item (MCP only)"],
  ['show_image', 'reads the image it shows'],
  ['synthesize_speech', 'makes audio for the reply; it changes no item'],
  ['telegram_pair', "pairs the caller's own Telegram chat with its login; no item"],
  ['web_fetch', 'reads a web page (a write by its outside reach); no item'],
  ['web_search', 'searches the web (a write by its outside reach); no item'],
  ['web_search_pro', 'searches the web (a write by its outside reach); no item'],
]);

describe('every write a workspace turn reaches declares its items (A8 fix round 1, L6)', () => {
  it('an item list, a create, or a reason here', () => {
    const reached = listBuiltins().filter(
      (d) => !d.readOnly && d.policy.effect === 'write' && d.policy.scope === 'any',
    );
    expect(reached.length).toBeGreaterThan(50);
    const missing = reached
      .filter((d) => !d.policy.creates && !d.policy.createsIn)
      .map((d) => d.slug)
      .filter((slug) => !WORKSPACE_TURN_NO_ITEMS.has(slug) && !DATABASE_CHECKED.has(slug));
    expect(missing).toEqual([]);
    // A reason for a tool that now declares its items, or is gone, goes.
    for (const slug of WORKSPACE_TURN_NO_ITEMS.keys()) {
      const def = getBuiltin(slug);
      expect(def, `${slug} is no builtin now: drop it`).not.toBeNull();
      expect(!!def!.policy.creates, `${slug} declares now: drop it`).toBe(false);
    }
  });
});

describe('the Admin gate lists (W7a fix round 1)', () => {
  it('every whole-system area tool is an area tool that names no item', () => {
    for (const def of systemWhole()) {
      const slug = def.slug;
      expect(areaOf(slug), slug).not.toBeNull();
      // A contact is an Admin-only kind: a scope that passed the area check
      // holds Admin and reads every contact, so its precondition reads
      // nothing more on the system pool.
      const pre = (def.preconditions ?? []).filter(
        (p) => !(p.kind === 'node_exists' && p.nodeType === 'contact'),
      );
      expect(pre, slug).toEqual([]);
      const props = Object.keys(
        ((def.inputSchema as { properties?: Record<string, unknown> }).properties ?? {}) as object,
      );
      // A peer tool's ids name the PEER's items, read over its link.
      if (slug.startsWith('peer_')) continue;
      for (const p of props) {
        expect(/^(node|file|page|folder|note|table|item)_?ids?$/i.test(p), `${slug}.${p}`).toBe(
          false,
        );
      }
    }
  });

  it('the area tools that touch items run in the scope', () => {
    for (const slug of [
      'sandbox_create',
      'sandbox_import',
      'sandbox_export',
      'peer_file_copy',
      'recipe_tool_test',
      'email_send',
      'email_page',
      'email_list',
      'email_get',
      'run_terminal',
      // W7a fix round 2: each reads, writes or runs something in the scope.
      // (heartbeat_fire too: its policy is on its definition in
      // @mantle/runtime, pinned by packages/runtime/src/tool-policy-snapshot.test.ts.)
      'api_docs_set',
      'api_docs_get',
      'update_persona',
      'api_tool_test',
      'secret_create',
      'brain_capacity',
      // Its count of the file rows on the system pool, numbers only.
      'pipeline_list',
      // Its file is read in the scope; it writes nothing.
      'pipeline_test',
      // Its walk of the file rows on the system pool; it queues the older
      // files' runs in the scope.
      'pipeline_reread',
    ]) {
      expect(areaOf(slug), slug).not.toBeNull();
      expect(policySystemWhole(getBuiltin(slug)!.policy), slug).toBe(false);
    }
  });

  it('run_terminal is adminOnly and needs the settings area (M3)', () => {
    expect(policyAdminOnly(getBuiltin('run_terminal')!.policy)).toBe(true);
    expect(areaOf('run_terminal')).toBe('settings');
    // For a member's scope too (W7b fix round 1, H1): never listed without
    // Admin, nor without the settings area (the gate's Admin step).
    const ref = builtinToolRef('run_terminal', 'run_terminal');
    expect(builtinToolGatePolicy(ref)?.scope).toEqual({ area: 'settings' });
    const lists = (holdsAdmin: boolean, areas: string[]) =>
      gateLists(
        { actor: null, via: 'turn', admin: { holdsAdmin, areas: new Set(areas) } } as GateCaller,
        ref,
      );
    expect(lists(false, ['settings'])).toBe(false);
    expect(lists(true, [])).toBe(false);
    expect(lists(true, ['settings'])).toBe(true);
  });

  it('every write that declares a node precondition on an item is checked or reads it', () => {
    const missing = listBuiltins()
      .filter((d) => !d.readOnly)
      .filter((d) => (d.preconditions ?? []).some((p) => p.kind === 'node_exists'))
      .map((d) => d.slug)
      .filter((slug) => !READS_ITS_ITEM.has(slug) && !DATABASE_CHECKED.has(slug));
    expect(missing).toEqual([]);
  });

  it('every write with an id argument is on the item write list or says why not', () => {
    const missing = listBuiltins()
      .filter((d) => !d.readOnly)
      .filter((d) =>
        Object.keys(
          ((d.inputSchema as { properties?: Record<string, unknown> }).properties ?? {}) as object,
        ).some((p) => p === 'id' || /_ids?$/.test(p)),
      )
      .map((d) => d.slug)
      .filter((slug) => !NOT_AN_ITEM_WRITE.has(slug) && !DATABASE_CHECKED.has(slug));
    expect(missing).toEqual([]);
    for (const slug of NOT_AN_ITEM_WRITE.keys()) {
      expect(getBuiltin(slug), `${slug} is no builtin now: drop it from the list`).not.toBeNull();
    }
  });

  it('a link needs edit to open (A0); the handler and the database close one', () => {
    for (const slug of ['page_share', 'node_share', 'page_unshare', 'node_unshare']) {
      expect(DATABASE_CHECKED.get(slug)?.need, slug).toBe('edit');
    }
  });
});
