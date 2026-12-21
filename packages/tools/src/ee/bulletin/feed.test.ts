import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  BULLETIN_MAX_CARDS,
  __setBulletinFetchForTests,
  bulletinBoard,
  bulletinItem,
  draftCards,
  feedColumns,
} from './feed';

const SRC = 'https://source.example';
const FEED = `${SRC}/s/feedtoken1`;

const COLUMNS = [
  { id: 'c1', name: 'Title', type: 'text' },
  { id: 'c2', name: 'Link', type: 'url' },
  { id: 'c3', name: 'Type', type: 'select' },
  { id: 'c4', name: 'Summary', type: 'text' },
  { id: 'c5', name: 'Date', type: 'date' },
  { id: 'c6', name: 'Cover', type: 'url' },
  { id: 'c7', name: 'pinned', type: 'checkbox' },
];

type Source = Record<string, unknown>;

/** A fake source box: one JSON answer per path; any other path is a 404.
 *  `calls` counts the reads. */
function serve(answers: Source) {
  const calls: string[] = [];
  __setBulletinFetchForTests(async (url) => {
    calls.push(url);
    const path = url.slice(SRC.length);
    if (!(path in answers)) return new Response('{"error":"not found"}', { status: 404 });
    const a = answers[path];
    if (a instanceof Error) throw a;
    return Response.json(a);
  });
  return calls;
}

const tableView = {
  mode: 'public',
  view: { kind: 'table', tabs: [{ id: 't1', columns: COLUMNS }] },
};
const rowsPath = '/s/feedtoken1/rows?tab=t1&limit=500';

beforeEach(() => __setBulletinFetchForTests(async () => new Response('', { status: 500 })));
afterEach(() => __setBulletinFetchForTests());

describe('the feed table', () => {
  it('finds the columns by name, in any case', () => {
    expect(feedColumns(COLUMNS)).toEqual({
      title: 'c1',
      link: 'c2',
      type: 'c3',
      summary: 'c4',
      date: 'c5',
      cover: 'c6',
      pinned: 'c7',
    });
  });

  it('orders the cards pinned first, then newest, and leaves out a row with no link', () => {
    const cols = feedColumns(COLUMNS);
    const drafts = draftCards(
      [
        { id: 'r1', cells: { c1: 'Old', c2: `${SRC}/s/pagetoken1`, c5: '2026-01-01' } },
        { id: 'r2', cells: { c1: 'New', c2: `${SRC}/s/pagetoken2`, c5: '2026-12-01' } },
        {
          id: 'r3',
          cells: { c1: 'Pinned', c2: `${SRC}/s/pagetoken3`, c5: '2025-01-01', c7: true },
        },
        { id: 'r4', cells: { c1: 'No link' } },
        { id: 'r5', cells: { c1: 'Bad link', c2: 'javascript:alert(1)' } },
        {
          id: 'r6',
          cells: { c1: 'Elsewhere', c2: 'https://other.example/s/pagetoken4', c6: '/s/x/a/1' },
        },
      ],
      cols,
      SRC,
    );
    expect(drafts.map((d) => d.id)).toEqual(['r3', 'r2', 'r1', 'r6']);
    // Only an item on the source box is read.
    expect(drafts.find((d) => d.id === 'r6')?.share).toBeNull();
    expect(drafts.find((d) => d.id === 'r6')?.cover).toBe(`${SRC}/s/x/a/1`);
  });

  it(`shows at most ${BULLETIN_MAX_CARDS} cards`, () => {
    const rows = Array.from({ length: 80 }, (_, i) => ({
      id: `r${i}`,
      cells: { c1: `Item ${i}`, c2: `https://other.example/${i}` },
    }));
    expect(draftCards(rows, feedColumns(COLUMNS), SRC)).toHaveLength(BULLETIN_MAX_CARDS);
  });
});

describe('the board', () => {
  it('is unset with no feed link', async () => {
    expect(await bulletinBoard(null)).toEqual({ state: 'unset' });
    expect(await bulletinBoard('not a link')).toEqual({ state: 'unset' });
  });

  it('reads the feed and each item, with the fallbacks of the plan', async () => {
    serve({
      '/s/feedtoken1/view': tableView,
      [rowsPath]: {
        rows: [
          {
            id: 'r1',
            cells: { c1: 'Safety week', c2: `${SRC}/s/pagetoken1`, c3: 'News', c5: '2026-12-01' },
          },
          {
            id: 'r2',
            cells: {
              c1: 'Q4 review',
              c2: `${SRC}/s/presenttoken`,
              c3: 'Presentation',
              c4: 'The quarter in ten slides.',
              c5: '2026-11-20',
              c6: `${SRC}/s/presenttoken/a/cover`,
            },
          },
          { id: 'r3', cells: { c2: 'https://intranet.example/news' } },
        ],
        total: 3,
        offset: 0,
      },
      '/s/pagetoken1/view': {
        view: {
          kind: 'page',
          title: 'Safety week (page)',
          icon: null,
          width: 'narrow',
          html: '<p>All crews meet at nine.</p><img src="/s/pagetoken1/a/f1"><script>x()</script>',
          toc: [],
        },
      },
      '/s/presenttoken/view': { view: { kind: 'present', presentId: 'p1', title: 'Q4' } },
    });
    const board = await bulletinBoard(FEED);
    expect(board).toEqual({
      state: 'ok',
      source: SRC,
      cards: [
        {
          id: 'r1',
          title: 'Safety week',
          type: 'News',
          date: '2026-12-01',
          summary: 'All crews meet at nine.',
          cover: `${SRC}/s/pagetoken1/a/f1`,
          pinned: false,
          kind: 'page',
          url: `${SRC}/s/pagetoken1`,
        },
        {
          id: 'r2',
          title: 'Q4 review',
          type: 'Presentation',
          date: '2026-11-20',
          summary: 'The quarter in ten slides.',
          cover: `${SRC}/s/presenttoken/a/cover`,
          pinned: false,
          kind: 'present',
          url: `${SRC}/s/presenttoken`,
        },
        {
          id: 'r3',
          title: 'https://intranet.example/news',
          type: null,
          date: null,
          summary: null,
          cover: null,
          pinned: false,
          kind: 'link',
          url: 'https://intranet.example/news',
        },
      ],
    });

    const item = await bulletinItem(FEED, 'r1');
    expect(item?.page).toMatchObject({
      kind: 'page',
      id: 'r1',
      title: 'Safety week',
      url: `${SRC}/s/pagetoken1`,
      text: 'All crews meet at nine.',
    });
    expect(item?.page?.html).toBe(
      `<p>All crews meet at nine.</p><img src="${SRC}/s/pagetoken1/a/f1" loading="lazy" referrerpolicy="no-referrer">`,
    );
    expect((await bulletinItem(FEED, 'r2'))?.page).toBeNull();
    expect(await bulletinItem(FEED, 'nope')).toBeNull();
  });

  it('caches the board: a second read asks the source nothing', async () => {
    const calls = serve({ '/s/feedtoken1/view': tableView, [rowsPath]: { rows: [] } });
    await bulletinBoard(FEED);
    const first = calls.length;
    await bulletinBoard(FEED);
    expect(calls.length).toBe(first);
  });

  it('shows a notice when the source box is down, and nothing throws', async () => {
    serve({ '/s/feedtoken1/view': new Error('connect ECONNREFUSED') });
    expect(await bulletinBoard(FEED)).toEqual({
      state: 'down',
      source: SRC,
      reason: 'The source box did not answer.',
    });
    expect(await bulletinItem(FEED, 'r1')).toBeNull();
  });

  it('says so when the link is not a shared table, or has no Link column', async () => {
    serve({ '/s/feedtoken1/view': { view: { kind: 'page', html: '' } } });
    expect(await bulletinBoard(FEED)).toMatchObject({
      state: 'down',
      reason: 'The feed link is not a shared table.',
    });
    __setBulletinFetchForTests();
    serve({
      '/s/feedtoken1/view': {
        view: { kind: 'table', tabs: [{ id: 't1', columns: [COLUMNS[0]] }] },
      },
    });
    expect(await bulletinBoard(FEED)).toMatchObject({
      state: 'down',
      reason: 'The feed table has no Link column.',
    });
  });

  it('shows an item the source does not serve as a plain link', async () => {
    serve({
      '/s/feedtoken1/view': tableView,
      [rowsPath]: { rows: [{ id: 'r1', cells: { c1: 'Gone', c2: `${SRC}/s/revokedtok` } }] },
    });
    const board = await bulletinBoard(FEED);
    expect(board.state === 'ok' && board.cards[0]).toMatchObject({ kind: 'link', title: 'Gone' });
  });
});
