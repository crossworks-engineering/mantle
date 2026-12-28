/**
 * The owner-only gate (client logins C4, plan section 8, tests 15).
 *
 * Before C4 each owner-only tool refused `surface.kind === 'team'` inline and
 * let everything else through, so a client, or any caller that forgot its
 * surface, was treated as the owner. The check is now an allowlist
 * (`isOwnerSurface`), enforced centrally in dispatchTool for every builtin
 * marked `ownerOnly`, and still inline in each handler (the MCP server calls
 * `def.handler` directly). These pin:
 *   - the exact ownerOnly set, so dropping a flag fails;
 *   - dispatchTool refuses client, team and a missing surface with
 *     OWNER_ONLY_ERROR before preconditions and the handler;
 *   - web, telegram and every `owner` path pass the gate;
 *   - each handler refuses on its own too (the MCP path);
 *   - a recipe's steps inherit the recipe's surface;
 *   - no owner check in the package still tests for `kind === 'team'`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  pre: vi.fn(async () => null),
  resolveTool: vi.fn(),
}));
vi.mock('./preconditions', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkToolPreconditions: h.pre,
}));
vi.mock('./resolve', () => ({ resolveTool: h.resolveTool, resolveTools: vi.fn() }));
// A spending builtin's handler runs in a tool_call trace of its own
// (dispatch.ts withSpendTrace), whose row this database-less test cannot
// write: the trace runs the handler as is.
vi.mock('@mantle/tracing', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  startTrace: (_init: unknown, fn: () => Promise<unknown>) => fn(),
}));

import type { Tool } from '@mantle/db';
import { dispatchTool } from './dispatch';
import { runCaller } from './gate-callers';
import { ensureGateReady } from './gate-narrowers';
import { getBuiltin, listBuiltins, registerBuiltin } from './registry';
import { PAGE_TOOLS } from './builtins-pages';
import { isOwnerSurface, OWNER_ONLY_ERROR } from './surface';
import type { BuiltinToolDef, OwnerSurfaceVia, ToolHandlerContext } from './types';

type Surface = ToolHandlerContext['surface'];

/** Every builtin that runs only for the owner. Adding a flag means adding it
 *  here; dropping one fails the first test. */
const EXPECTED_OWNER_ONLY = [
  // The app write tools (client tier audit I8).
  'app_adopt',
  'app_adopt_update',
  'app_build',
  'app_create',
  'app_db_schema_set',
  'app_db_seed',
  'app_delete',
  'app_deleted_list',
  'app_duplicate',
  'app_errors',
  'app_export',
  'app_file_delete',
  'app_file_write',
  'app_import',
  // The history line for an audit: app_snapshot_list's gate.
  'app_log',
  'app_publish',
  // A picture of an app, drawn as the caller (app-render/tool.ts).
  'app_render',
  'app_snapshot_create',
  'app_snapshot_delete',
  'app_snapshot_list',
  'app_snapshot_restore',
  'app_source_from_bundle',
  'app_source_set',
  'app_table_export_remove',
  'app_table_export_set',
  // The app timers' writes (builtins-app-timers.ts): app_tools_set's gate.
  'app_timer_delete',
  'app_timer_run',
  'app_timer_set',
  'app_tools_set',
  'app_undelete',
  'app_update',
  // The code tools' writes (code/tools.ts): app_file_write's gate; and
  // code_diff (code/history.ts), which reads the history: app_snapshot_list's.
  'code_diff',
  'code_edit',
  'code_insert',
  'code_undo',
  'code_write',
  'content_supersede',
  'model_catalog',
  'model_pool_remove',
  'model_pool_set',
  'openrouter_benchmarks',
  'openrouter_rankings',
  'openrouter_task_classes',
  // The owner's Recall acts on MCP (builtins-recall-owner.ts).
  // A page's folder is the tree's (folder phase 7): the owner files it,
  // like tree_item_move.
  'page_move',
  'recall_card_set_slug',
  'recall_cards_reorder',
  'recall_map_delete',
  'recall_map_get',
  'recall_map_set_slug',
  'recall_pending',
  'recall_revisions',
  'table_history',
  'table_snapshot_create',
  'table_snapshot_delete',
  'table_snapshot_restore',
  // The item tree's folders (builtins-tree.ts): members and clients browse a
  // pruned tree from phase 4; until then only the owner reorganises it.
  'tree_folder_create',
  'tree_folder_delete',
  'tree_folder_items',
  'tree_folder_update',
  'tree_folders',
  'tree_item_move',
  'tree_item_place',
  'video_ingest',
  'web_crawl',
  'web_map',
];

const OWNER_VIAS: OwnerSurfaceVia[] = [
  'mcp',
  'run',
  'delegate',
  'pending',
  'app',
  'recipe-test',
  'federation',
  'heartbeat',
];

const NOT_OWNER: Array<[string, Surface]> = [
  ['team (member login)', { kind: 'team', loginId: '00000000-0000-4000-8000-000000000002' }],
  ['team (contact)', { kind: 'team', contactId: 'c1', privateReads: true }],
  ['missing', undefined],
];

const OWNER: Array<[string, Surface]> = [
  ['web', { kind: 'web' }],
  ['telegram', { kind: 'telegram', telegramChatId: '42' }],
  ...OWNER_VIAS.map((via): [string, Surface] => [`owner/${via}`, { kind: 'owner', via }]),
];

const row = (slug: string) =>
  ({ slug, handler: { kind: 'builtin', ref: slug }, requiresConfirm: false }) as unknown as Tool;

/** Every entry names its caller since A5 step 3b: a run item's here (the
 *  surface, not the caller, is what the owner-only check reads). */
beforeAll(() => ensureGateReady());

const ctxFor = (surface: Surface): ToolHandlerContext => ({
  ownerId: 'o1',
  caller: runCaller(),
  ...(surface ? { surface } : {}),
});

describe('the ownerOnly set', () => {
  it('is exactly the pinned list', () => {
    const flagged = listBuiltins()
      .filter((d) => d.ownerOnly)
      .map((d) => d.slug)
      .sort();
    expect(flagged).toEqual(EXPECTED_OWNER_ONLY);
  });

  it('a login’s workspace turn runs the app tools alone of them (`loginTurns`, 2026-10-26)', () => {
    // The app tools run in a login's own scope on every surface of its own
    // (W7b): its MCP connection, its chats, and since workspace delegation
    // its workspace turn (a team surface naming the login its turn scope
    // answers), where the database decides. The code tools' writes are app
    // tools (an app's draft). No other owner-only tool.
    const turns = listBuiltins()
      .filter((d) => d.loginTurns)
      .map((d) => d.slug)
      .sort();
    expect(turns).toEqual(
      EXPECTED_OWNER_ONLY.filter((s) => s.startsWith('app_') || s.startsWith('code_')),
    );
    for (const d of listBuiltins().filter((b) => b.loginTurns)) expect(d.ownerOnly).toBe(true);
  });

  it('isOwnerSurface is an allowlist', () => {
    for (const [, s] of OWNER) expect(isOwnerSurface(s)).toBe(true);
    for (const [, s] of NOT_OWNER) expect(isOwnerSurface(s)).toBe(false);
  });
});

describe('dispatchTool gates every ownerOnly builtin', () => {
  // Swap each def's handler for a spy (same slug, same flags, same
  // preconditions), restoring the real def afterwards.
  const originals = new Map<string, BuiltinToolDef>();
  const spy = vi.fn(async () => ({ ok: true as const, output: 'ran' }));

  beforeEach(() => {
    spy.mockClear();
    h.pre.mockClear();
    for (const slug of EXPECTED_OWNER_ONLY) {
      const def = getBuiltin(slug)!;
      originals.set(slug, def);
      registerBuiltin({ ...def, handler: spy });
    }
  });
  afterEach(() => {
    for (const def of originals.values()) registerBuiltin(def);
  });

  for (const slug of EXPECTED_OWNER_ONLY) {
    describe(slug, () => {
      it.each(NOT_OWNER)(
        'refuses a %s surface before preconditions and the handler',
        async (_n, s) => {
          const res = await dispatchTool(row(slug), { node_id: 'x' }, ctxFor(s));
          expect(res).toEqual({ ok: false, error: OWNER_ONLY_ERROR, code: 'forbidden' });
          expect(spy).not.toHaveBeenCalled();
          expect(h.pre).not.toHaveBeenCalled();
        },
      );

      it.each(OWNER)('lets a %s surface through to the handler', async (_n, s) => {
        const res = await dispatchTool(row(slug), {}, ctxFor(s));
        expect(res).toEqual({ ok: true, output: 'ran' });
        expect(spy).toHaveBeenCalledOnce();
      });
    });
  }

  it('leaves a builtin without the flag alone on every surface', async () => {
    const def = getBuiltin('calculate')!;
    expect(def.ownerOnly).toBeUndefined();
    for (const [, s] of NOT_OWNER) {
      const res = await dispatchTool(row('calculate'), { expression: '1+1' }, ctxFor(s));
      expect(res.ok).toBe(true);
    }
  });
});

describe('each ownerOnly handler refuses on its own (the MCP path skips dispatch)', () => {
  for (const slug of EXPECTED_OWNER_ONLY) {
    it.each(NOT_OWNER)(`${slug} refuses a %s surface`, async (_n, s) => {
      const res = await getBuiltin(slug)!.handler({ node_id: 'x', url: 'x' }, ctxFor(s));
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toMatch(/owner-side/);
    });
  }
});

describe('a recipe runs its steps for the recipe caller', () => {
  const spy = vi.fn(async () => ({ ok: true as const, output: 'ran' }));
  let original: BuiltinToolDef;
  beforeEach(() => {
    spy.mockClear();
    original = getBuiltin('model_catalog')!;
    registerBuiltin({ ...original, handler: spy });
    h.resolveTool.mockResolvedValue(row('model_catalog'));
  });
  afterEach(() => registerBuiltin(original));

  const recipe = {
    slug: 'r',
    handler: { kind: 'recipe', steps: [{ tool: 'model_catalog', input: {} }] },
  } as unknown as Tool;

  it.each(OWNER)('an owner (%s) recipe runs an owner-only step', async (_n, s) => {
    const res = await dispatchTool(recipe, {}, ctxFor(s));
    expect(res.ok).toBe(true);
    const calls = spy.mock.calls as unknown as Array<[unknown, ToolHandlerContext]>;
    expect(calls[0]![1].surface).toEqual(s);
  });

  it.each(NOT_OWNER)('a %s recipe cannot reach an owner-only step', async (_n, s) => {
    const res = await dispatchTool(recipe, {}, ctxFor(s));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain(OWNER_ONLY_ERROR);
    expect(spy).not.toHaveBeenCalled();
  });
});

// ── static: no owner check still keys on the team kind ──────────────────────

/** The only places in packages/tools/src allowed to compare a surface kind to
 *  'team', each for a reason other than "is this the owner". */
const TEAM_KIND_ALLOWED: Record<string, string[]> = {
  // The hidden-types team branch: privateReads applies to a team surface only.
  'team-visibility.ts': ["if (surface?.kind === 'team') {"],
  // Team-level apps for a team surface; client and missing reach none.
  'builtins-apps.ts': [
    "if (ctx.surface?.kind === 'team') return listTeamLevelAppIds(ctx.ownerId);",
  ],
  // App data on a login's own MCP (team apps Phase 1): a member on a team
  // surface, only with the MCP connection stamped.
  'builtins-app-data.ts': ["if (s?.kind === 'team' && s.loginId && s.mcp) {"],
  // A connector call below the owner runs for whom its surface names (a
  // login or a link; the level helpers went in arch A7); a member's call by
  // the login's workspace rule (W5b2).
  'dispatch.ts': [
    "return s?.kind === 'team' ? 'login' : null;",
    "if (s?.kind === 'team' && s.loginId) {",
  ],
  // read_result binds a member's turn to its own spills.
  'builtins-tool-results.ts': ["if (kind !== 'team') return undefined;"],
  // run_plan's origin channel: a workspace assistant's Telegram turn carries
  // its chat on the team surface (W7d+e).
  // and the login a run is for: a member's turn names it (A0 fix round 2, L-1).
  'builtins-runs.ts': [
    "if (surface?.kind === 'team') return surface.loginId ?? null;",
    "if (surface?.kind === 'team') return surface.originTelegramChatId;",
  ],
  // draw_get: a team surface that reaches the system pool gets no image,
  // never every image of the owner's (W8 integration, D-L4).
  'builtins-draws.ts': ["const readFor = { teamSurface: ctx.surface?.kind === 'team' };"],
  // WHICH login a member's workspace turn names, never "is this the owner"
  // (loginTurnSurfaceId): a link is opened as that login (A0 fix round,
  // M2), an app tool runs for it (`loginTurns`), a delegation reads it. The
  // owner test is isOwnerSurface, and a team surface with no login names
  // none.
  'surface.ts': [
    "return surface?.kind === 'team' && typeof surface.loginId === 'string' && surface.loginId !== ''",
    // The budget a workspace turn's user had left:
    // only a team surface carries it.
    "return surface?.kind === 'team' && typeof surface.tokensLeft === 'number'",
  ],
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

describe('owner checks are allowlists', () => {
  it("no non-test source compares a surface kind to 'team' outside the allowlist", () => {
    const found: Record<string, string[]> = {};
    for (const file of sourceFiles(__dirname)) {
      const rel = relative(__dirname, file);
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        const t = line.trim();
        if (t.startsWith('*') || t.startsWith('//')) continue;
        if (/kind\s*[!=]==?\s*['"]team['"]/.test(t)) (found[rel] ??= []).push(t);
      }
    }
    expect(found).toEqual(TEAM_KIND_ALLOWED);
  });
});

describe("filing a page in a folder is the owner's (folder phase 7)", () => {
  // These tools are not ownerOnly (a member's turn may make a page at the
  // top level), but folder_id and parent_id are refused on any surface that
  // is not the owner's, before any store call. A `confirm` is ignored (a new
  // page asks none, owner's word 2026-11-12), so it is no filing.
  const FOLDER = '00000000-0000-4000-8000-000000000009';
  const placed: Array<[string, Record<string, unknown>]> = [
    ['page_create', { title: 'x', folder_id: FOLDER }],
    ['page_create', { title: 'x', parent_id: FOLDER }],
    ['page_from_note', { note_id: FOLDER, folder_id: FOLDER }],
    ['page_from_notes', { note_ids: [FOLDER], folder_id: FOLDER }],
    ['page_from_journal', { entry_ids: [FOLDER], folder_id: FOLDER }],
    ['page_from_file', { file_id: FOLDER, folder_id: FOLDER }],
  ];
  for (const [slug, input] of placed) {
    for (const [name, surface] of NOT_OWNER) {
      it(`${slug} refuses ${JSON.stringify(input)} on a ${name} surface`, async () => {
        const def = (PAGE_TOOLS as readonly BuiltinToolDef[]).find((t) => t.slug === slug)!;
        const res = await def.handler(input, ctxFor(surface));
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.error).toMatch(/owner's/);
      });
    }
  }
});
