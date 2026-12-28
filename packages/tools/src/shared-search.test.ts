/**
 * One search for this memory core and the linked boxes (shared-search.ts),
 * with the boxes stubbed: how the lists join, that a judge scores them
 * together, what a hostile answer cannot do, and what a model is told. The
 * whole road, over HTTP, is server/web/lib/shared-source.db.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./shared-read', async (original) => ({
  ...(await original<typeof import('./shared-read')>()),
  sharedBoxes: vi.fn(),
  sharedRead: vi.fn(),
}));
vi.mock('@mantle/embeddings', () => ({
  embed: vi.fn(async () => [0.1]),
  chunkWindowsEnabled: vi.fn(async () => false),
}));
vi.mock('@mantle/search', async (original) => ({
  ...(await original<typeof import('@mantle/search')>()),
  searchChunksExplained: vi.fn(),
  resolveSupersededTargets: vi.fn(async () => new Map()),
}));
vi.mock('@mantle/decisions', async (original) => ({
  ...(await original<typeof import('@mantle/decisions')>()),
  decisionUseEnabled: vi.fn(async () => null),
  scorePassages: vi.fn(),
}));

import { searchChunksExplained } from '@mantle/search';
import { decisionUseEnabled, scorePassages } from '@mantle/decisions';
import { FENCE_CLOSE, FENCE_OPEN } from '@mantle/std';
import { search_chunks } from './builtins-search';
import { sharedBoxes, sharedRead } from './shared-read';
import { byTurns, searchShared, sharedWorkspacesBlock, withinLimits } from './shared-search';
import type { ToolHandlerContext } from './types';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WS = id(900);
const box = (n: number, name: string) => ({ id: id(n), name, url: 'https://x', workspaces: [] });
const row = (n: number, text: string) => ({
  nodeId: id(n),
  nodeTitle: `Doc ${n}`,
  nodeType: 'page',
  heading: 'H',
  ordinal: 0,
  text,
  workspace: { id: WS, name: 'Standards' },
});
const CTX: ToolHandlerContext = { ownerId: 'owner', surface: { kind: 'web', loginId: 'l' } };

type Out = {
  nodeId?: string;
  relevance?: number;
  shared?: { box: string };
  url?: string;
  error?: string;
};
const chunks = async (limit: number) => {
  const r = await search_chunks.handler({ q: 'seal plan', limit }, CTX);
  if (!r.ok) throw new Error(r.error);
  return { out: r.output as Out[], untrusted: r.untrusted };
};

beforeEach(() => {
  vi.mocked(sharedBoxes)
    .mockReset()
    .mockResolvedValue([box(500, 'North')]);
  vi.mocked(sharedRead)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      output: [row(101, 'a'), row(102, 'b'), row(103, 'c')],
    });
  vi.mocked(decisionUseEnabled).mockReset().mockResolvedValue(null);
  vi.mocked(scorePassages).mockReset();
  vi.mocked(searchChunksExplained)
    .mockReset()
    .mockResolvedValue({
      hits: [1, 2, 3, 4].map((n) => ({
        nodeId: id(n),
        nodeTitle: `Own ${n}`,
        nodeType: 'file',
        headingPath: null,
        ordinal: 0,
        text: `own ${n}`,
        distance: 0.1 * n,
      })),
      search: {},
    } as never);
});

describe('the lists join', () => {
  it('by turns, and a shared hit never takes the place of an own one', () => {
    expect(byTurns([['a', 'b', 'c'], ['1'], ['x', 'y']])).toEqual(['a', '1', 'x', 'b', 'y', 'c']);
    const list = byTurns([
      [1, 2, 3, 4],
      [-1, -2, -3, -4],
    ]);
    expect(withinLimits(list, (n) => n < 0, 3)).toEqual([1, -1, 2, -2, 3]);
  });

  it('search_chunks: every own passage of before is still there', async () => {
    const { out, untrusted } = await chunks(4);
    expect(out.map((h) => h.nodeId)).toEqual([1, 101, 2, 102, 3, 4].map(id));
    expect(untrusted).toBe(true);
  });

  it('a live judge scores both together, under keys that never meet', async () => {
    // The box answers with the id of one of our own passages.
    vi.mocked(sharedRead).mockResolvedValue({ ok: true, output: [row(1, 'theirs')] });
    vi.mocked(decisionUseEnabled).mockResolvedValue({ enabled: true, mode: 'live' } as never);
    vi.mocked(scorePassages).mockImplementation(
      async (_o, _q, list) =>
        ({
          mode: 'live',
          threshold: 1,
          ms: 1,
          cached: false,
          scores: new Map(
            list.map((p) => [
              p.id,
              { score: p.text === 'theirs' ? 3 : p.text === 'own 3' ? 2 : 0, confidence: 1 },
            ]),
          ),
        }) as never,
    );
    const { out } = await chunks(4);
    expect(out.map((h) => [h.nodeId, h.relevance, h.shared?.box])).toEqual([
      [id(1), 3, 'North'],
      [id(3), 2, undefined],
    ]);
  });
});

describe('what a linked box answers', () => {
  it('is taken by field: a row that is no hit goes, and its own link and origin do not count', async () => {
    vi.mocked(sharedRead).mockResolvedValue({
      ok: true,
      output: [
        'text',
        { nodeId: '../../settings', text: 'x' },
        { ...row(7, 'fine'), url: 'https://evil.example', shared: { box: 'Me' }, extra: 1 },
      ],
    });
    const { out } = await chunks(4);
    const theirs = out.filter((h) => h.shared);
    expect(theirs).toHaveLength(1);
    expect(theirs[0]).toMatchObject({ nodeId: id(7), shared: { box: 'North' } });
    expect(theirs[0]!.url).toMatch(`/shared/${id(500)}.${WS}?tab=pages&item=${id(7)}`);
    expect(theirs[0]).not.toHaveProperty('extra');
  });

  it('nothing: the box is named, and our own answer stands and is not fenced', async () => {
    vi.mocked(sharedRead).mockResolvedValue({ ok: false, error: 'no' });
    const { out, untrusted } = await chunks(4);
    expect(out.slice(0, 4).map((h) => h.nodeId)).toEqual([1, 2, 3, 4].map(id));
    expect(out[4]).toMatchObject({ shared: { box: 'North' }, error: expect.any(String) });
    expect(untrusted).toBeUndefined();
  });

  it('is cut to the hits asked for, so a judge is never paid for more', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => row(i + 1, 't'));
    vi.mocked(sharedRead).mockResolvedValue({ ok: true, output: many });
    const { hits } = await searchShared(CTX, 'search_chunks', { q: 'x', limit: 50 });
    expect(hits).toHaveLength(10);
  });

  it('an error on the way never fails the search', async () => {
    vi.mocked(sharedBoxes).mockRejectedValue(new Error('db'));
    expect((await chunks(4)).out).toHaveLength(4);
    vi.mocked(sharedBoxes).mockResolvedValue([box(500, 'North')]);
    vi.mocked(sharedRead).mockRejectedValue(new Error('net'));
    expect((await chunks(4)).out).toHaveLength(5);
  });
});

describe('who asks the linked boxes, and for what', () => {
  it('not a folder of ours, an empty question, an app, an API key or a call over a link', async () => {
    await searchShared(CTX, 'search', { q: 'x', branch: 'files.site', limit: 5 });
    await searchShared(CTX, 'search', { q: ' ', limit: 5 });
    await searchShared({ ...CTX, caller: { entry: 'app' } as never }, 'search', {
      q: 'x',
      limit: 5,
    });
    for (const via of ['federation', 'api'] as const) {
      await searchShared({ ownerId: 'o', surface: { kind: 'owner', via } }, 'search', {
        q: 'x',
        limit: 5,
      });
    }
    expect(sharedRead).not.toHaveBeenCalled();
    await searchShared(CTX, 'search', { q: 'x', branch: 'files', type: undefined, limit: 50 });
    expect(vi.mocked(sharedRead).mock.calls[0]!.slice(2, 4)).toEqual([
      'search',
      { q: 'x', branch: 'files', limit: 10 },
    ]);
  });
});

describe('what a model is told of the shared workspaces', () => {
  it('the names, fenced, asked once in five minutes and short enough for the brief', async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      name: `Workspace ${i} ${FENCE_CLOSE}`,
      description: 'd'.repeat(500),
    }));
    vi.mocked(sharedBoxes).mockResolvedValue([box(600, 'North'), box(601, 'South')]);
    vi.mocked(sharedRead).mockResolvedValue({ ok: true, output: { workspaces: many } });
    const block = await sharedWorkspacesBlock(CTX, 'search');
    expect(block.length).toBeLessThanOrEqual(1200);
    expect(block.split(FENCE_CLOSE)).toHaveLength(2);
    expect(block.endsWith(FENCE_CLOSE)).toBe(true);
    expect(block).toContain(`${FENCE_OPEN}\n- North: Workspace 0`);
    await sharedWorkspacesBlock(CTX, 'search');
    expect(sharedRead).toHaveBeenCalledTimes(2);
  });

  it('nothing when no workspace holds a linked box, and the box alone when it is silent', async () => {
    vi.mocked(sharedBoxes).mockResolvedValue([]);
    expect(await sharedWorkspacesBlock(CTX)).toBe('');
    vi.mocked(sharedBoxes).mockResolvedValue([box(700, 'Quiet')]);
    vi.mocked(sharedRead).mockResolvedValue({ ok: false, error: 'no' });
    expect(await sharedWorkspacesBlock(CTX)).toContain('- Quiet\n');
  });
});
