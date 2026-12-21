/**
 * page_history_list / page_history_get / page_history_restore: a page's
 * earlier published bodies (docs/pages.md, "History"). The store
 * (@mantle/content/pages history.ts) is stubbed; the tools' own branching is
 * real: a page not found, a version not found, and a restore refused over a
 * draft (nothing written; replace_draft goes ahead).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@mantle/content/pages', () => ({
  listPageVersions: vi.fn(),
  getPageVersion: vi.fn(),
  restorePageVersion: vi.fn(),
}));
vi.mock('@mantle/content', () => ({ nodeUrl: (id: string) => `https://brain.test/n/${id}` }));

import { getPageVersion, listPageVersions, restorePageVersion } from '@mantle/content/pages';
import { PAGE_HISTORY_TOOLS } from './pages/history';
import type { ToolHandlerContext } from './types';

const tool = (slug: string) => PAGE_HISTORY_TOOLS.find((t) => t.slug === slug)!;
const ctx: ToolHandlerContext = { ownerId: 'o1' };
const V = {
  id: 'v1',
  seq: 1,
  pageVersion: 3,
  createdAt: '2026-12-21T00:00:00.000Z',
  actor: 'owner',
  actorLoginId: null,
};

beforeEach(() => vi.clearAllMocks());

describe('page_history_list', () => {
  it('lists the versions and whether the caller may restore', async () => {
    vi.mocked(listPageVersions).mockResolvedValue({ versions: [V], mayRestore: false });
    const res = await tool('page_history_list').handler({ id: 'p1' }, ctx);
    expect(res).toEqual({ ok: true, output: { id: 'p1', versions: [V], mayRestore: false } });
  });

  it('a page the caller does not read is not found, with the lookup named', async () => {
    vi.mocked(listPageVersions).mockResolvedValue(null);
    const res = await tool('page_history_list').handler({ id: 'p1' }, ctx);
    expect(res.ok).toBe(false);
    expect(!res.ok && res.error).toMatch(/page_list/);
  });
});

describe('page_history_get', () => {
  it('returns the version as plain text', async () => {
    vi.mocked(getPageVersion).mockResolvedValue({ version: V, doc: {}, text: 'old words' });
    const res = await tool('page_history_get').handler({ id: 'p1', version_id: 'v1' }, ctx);
    expect(res).toEqual({ ok: true, output: { id: 'p1', version: V, content: 'old words' } });
  });

  it('a version not on the page names page_history_list', async () => {
    vi.mocked(getPageVersion).mockResolvedValue(null);
    const res = await tool('page_history_get').handler({ id: 'p1', version_id: 'v9' }, ctx);
    expect(!res.ok && res.error).toMatch(/page_history_list/);
  });
});

describe('page_history_restore', () => {
  const restore = tool('page_history_restore');

  it('puts the version in the draft and says to commit', async () => {
    vi.mocked(restorePageVersion).mockResolvedValue({ ok: true, restored: V, draftRev: 4 });
    const res = await restore.handler({ id: 'p1', version_id: 'v1' }, ctx);
    expect(restorePageVersion).toHaveBeenCalledWith('o1', 'p1', 'v1', { replaceDraft: false });
    expect(res.ok && res.output).toMatchObject({ restored: V, draft: true });
  });

  it('a draft in the way: refused, the user asked first; replace_draft goes ahead', async () => {
    vi.mocked(restorePageVersion).mockResolvedValueOnce({
      ok: false,
      draftExists: true,
      rev: 3,
    });
    const refused = await restore.handler({ id: 'p1', version_id: 'v1' }, ctx);
    expect(!refused.ok && refused.error).toMatch(/replace_draft: true/);
    vi.mocked(restorePageVersion).mockResolvedValueOnce({ ok: true, restored: V, draftRev: 5 });
    await restore.handler({ id: 'p1', version_id: 'v1', replace_draft: true }, ctx);
    expect(restorePageVersion).toHaveBeenLastCalledWith('o1', 'p1', 'v1', { replaceDraft: true });
  });

  it('is a destructive write on the page (edit), as page_discard_draft is', () => {
    expect(restore.policy).toMatchObject({
      destructive: true,
      effect: 'write',
      matrix: { action: 'edit', param: 'id', kinds: ['page'] },
    });
  });
});
