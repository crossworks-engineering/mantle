/**
 * The DocLang part of an Agent's ask (./pipeline-agent.ts; docs/pipelines.md,
 * "The DocLang Agent"), with no I/O: the check of a DocLang ask, its hash,
 * and the two tabs with a counting stand-in for the paid ask (the money
 * rule: a hash in the first tab is never paid again; the items tab is read
 * again from the raw DocLang on every run). Made-up pages only.
 */
import { describe, expect, it } from 'vitest';
import type { PipelineCall, PipelineCallAnswer, PipelineManifest } from '@mantle/files';
import {
  AGENT_DOCLANG_COLUMNS,
  AGENT_DOCLANG_ITEM_COLUMNS,
  AgentAskError,
  DOCLANG_RAW_MAX_CHARS,
  agentDoclangRows,
  askHashOf,
  checkAsks,
  doclangPagesCut,
  type AgentAsk,
} from './pipeline-agent';

const PNG = (tail: string) =>
  Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tail)]);

const DOCLANG_AGENT = {
  id: 'made-up-doclang',
  version: '1.0.0',
  needs: { weight: 'heavy', workers: { doclang_reader: 4 } },
  produces: { tabs: ['DocLang', 'DocLang items'], doclang: true },
} as const satisfies Pick<PipelineManifest, 'id' | 'version' | 'needs' | 'produces'>;

const pageCall = (
  key: string,
  picture: string,
  input: Record<string, unknown> = {},
  worker = 'doclang_reader',
) =>
  ({
    call: 'worker',
    worker,
    key,
    input: { picture, fields: [], page: Number(key.slice(5)), ...input },
  }) as PipelineCall & { call: 'worker' };

const pictures = new Map([
  ['a.png', PNG('a')],
  ['a2.png', PNG('a')],
  ['b.png', PNG('b')],
]);

const loc = (...v: number[]) => v.map((n) => `<location value="${n}"/>`).join('');
const PAGE_1 = `<doclang><heading level="1">${loc(10, 20, 300, 40)}Made-up title</heading><table><ched/>Tag<ched/>Flow<nl/><fcel/>P-1<fcel/>12<nl/></table></doclang>`;
const PAGE_2 = `<doclang><text>${loc(5, 6, 7, 8)}Second page</text></doclang>`;

describe('checkAsks: a DocLang ask', () => {
  it('names no field and its page, asks the DocLang reader; its hash is a DocLang ask of its own', () => {
    const [a] = checkAsks(DOCLANG_AGENT, [pageCall('page-1', 'a.png')], pictures);
    expect([a!.doclang, a!.page, a!.fields, a!.list, a!.worker]).toEqual([
      true,
      1,
      [],
      false,
      'doclang_reader',
    ]);
    expect(a!.form).toBeUndefined();
    expect(a!.hash).toBe(
      askHashOf(DOCLANG_AGENT, 'doclang_reader', [], PNG('a'), false, false, true),
    );
    expect(a!.hash).not.toBe(askHashOf(DOCLANG_AGENT, 'doclang_reader', [], PNG('a')));
  });

  it.each([
    ['the vision worker', [pageCall('page-1', 'a.png', {}, 'vision')]],
    ['a field', [pageCall('page-1', 'a.png', { fields: [{ name: 'Revision' }] })]],
    ['a list part', [pageCall('page-1', 'a.png', { list: true })]],
    ['no page', [pageCall('page-1', 'a.png', { page: undefined })]],
  ])('refuses %s, so nothing is paid', (_why, calls) => {
    expect(() => checkAsks(DOCLANG_AGENT, calls, pictures)).toThrow(AgentAskError);
  });

  it('a DocLang Agent writes two tabs; another Agent never asks the DocLang reader', () => {
    const one = { ...DOCLANG_AGENT, produces: { tabs: ['DocLang'], doclang: true as const } };
    expect(() => checkAsks(one, [pageCall('page-1', 'a.png')], pictures)).toThrow(/two tabs/);
    const plain = { ...DOCLANG_AGENT, produces: { tabs: ['Fields'] } };
    expect(() =>
      checkAsks(plain, [pageCall('page-1', 'a.png', { fields: [{ name: 'X' }] })], pictures),
    ).toThrow(/vision worker only/);
  });
});

describe('agentDoclangRows: the DocLang tab is the store of paid answers', () => {
  const asksOf = (...files: string[]): AgentAsk[] =>
    checkAsks(
      DOCLANG_AGENT,
      files.map((f, i) => pageCall(`page-${i + 1}`, f)),
      pictures,
    );
  const counting = (answers: Record<string, PipelineCallAnswer>) => {
    const calls: string[] = [];
    return {
      calls,
      ask: async (a: AgentAsk) => {
        calls.push(a.key);
        return answers[a.key] ?? { ok: false, error: 'failed' };
      },
    };
  };
  const ok = (doclang: string, cut = false): PipelineCallAnswer => ({
    ok: true,
    output: { values: {}, doclang, ...(cut ? { cut: true } : {}), model: 'made-up/docling' },
  });
  const storedOf = (rows: readonly (readonly unknown[])[]) =>
    rows.map((r) => Object.fromEntries(AGENT_DOCLANG_COLUMNS.map((c, i) => [c, r[i] ?? null])));

  it('a first run: one call a page, one row a page, one row an item; a run again pays nothing', async () => {
    const asks = asksOf('a.png', 'b.png');
    const { calls, ask } = counting({ 'page-1': ok(PAGE_1), 'page-2': ok(PAGE_2, true) });
    const out = await agentDoclangRows('DocLang', 'DocLang items', asks, [], ask);
    expect(calls).toEqual(['page-1', 'page-2']);
    expect(out.sheet!.columns.map((c) => c.name)).toEqual([
      'Page',
      'DocLang',
      'Text',
      'Cut',
      'Model',
      'Input hash',
    ]);
    expect(out.sheet!.rows).toEqual([
      [1, PAGE_1, 'Made-up title\nTag | Flow\nP-1 | 12', 'no', 'made-up/docling', asks[0]!.hash],
      [2, PAGE_2, 'Second page', 'yes', 'made-up/docling', asks[1]!.hash],
    ]);
    expect(out.listSheet!.name).toBe('DocLang items');
    expect(out.listSheet!.columns.map((c) => c.name)).toEqual([...AGENT_DOCLANG_ITEM_COLUMNS]);
    expect(out.listSheet!.rows).toEqual([
      [1, 1, 'heading', 1, 'Made-up title', 10, 20, 300, 40, null, null, null, null],
      [1, 2, 'table', null, 'Tag | Flow\nP-1 | 12', null, null, null, null, null, 1, null, null],
      [1, 3, 'cell', null, 'Tag', null, null, null, null, 'ched', 1, 1, 1],
      [1, 4, 'cell', null, 'Flow', null, null, null, null, 'ched', 1, 1, 2],
      [1, 5, 'cell', null, 'P-1', null, null, null, null, 'fcel', 1, 2, 1],
      [1, 6, 'cell', null, '12', null, null, null, null, 'fcel', 1, 2, 2],
      [2, 1, 'text', null, 'Second page', 5, 6, 7, 8, null, null, null, null],
    ]);
    expect([out.made, out.reused, out.stopped]).toEqual([2, 0, undefined]);
    expect(doclangPagesCut(out.sheet)).toEqual([2]);

    const again = counting({});
    const second = await agentDoclangRows(
      'DocLang',
      'DocLang items',
      asks,
      storedOf(out.sheet!.rows),
      again.ask,
    );
    expect(again.calls).toEqual([]);
    expect(second.sheet!.rows).toEqual(out.sheet!.rows);
    expect(second.listSheet!.rows).toEqual(out.listSheet!.rows);
    expect([second.made, second.reused]).toEqual([0, 2]);
  });

  it('two equal pages share a hash: one call, each page its own rows', async () => {
    const asks = asksOf('a.png', 'a2.png');
    const { calls, ask } = counting({ 'page-1': ok(PAGE_2) });
    const out = await agentDoclangRows('DocLang', 'DocLang items', asks, [], ask);
    expect(calls).toEqual(['page-1']);
    expect(out.sheet!.rows.map((r) => r[0])).toEqual([1, 2]);
    expect(out.listSheet!.rows.map((r) => r[0])).toEqual([1, 2]);
    expect([out.made, out.reused]).toEqual([1, 1]);
  });

  it('a stop keeps the stored row of its page, and asks no more', async () => {
    const asks = asksOf('a.png', 'b.png');
    const first = await agentDoclangRows(
      'DocLang',
      'DocLang items',
      asks,
      [],
      counting({ 'page-1': ok(PAGE_1), 'page-2': ok(PAGE_2) }).ask,
    );
    // Page 1 has a new picture now: its ask stops (the day cap), so its
    // stored row (by page) stays. Page 2's picture is in the tab by hash:
    // it costs nothing, stop or not.
    const changed = checkAsks(
      DOCLANG_AGENT,
      [pageCall('page-1', 'c.png'), pageCall('page-2', 'b.png')],
      new Map([...pictures, ['c.png', PNG('c')]]),
    );
    const stop = counting({ 'page-1': { ok: false, error: 'not_available', reason: 'day_cap' } });
    const out = await agentDoclangRows(
      'DocLang',
      'DocLang items',
      changed,
      storedOf(first.sheet!.rows),
      stop.ask,
    );
    expect(stop.calls).toEqual(['page-1']);
    expect(out.stopped).toBe('day_cap');
    expect(out.sheet!.rows.map((r) => [r[0], r[1]])).toEqual([
      [1, PAGE_1],
      [2, PAGE_2],
    ]);
    expect([out.made, out.reused]).toEqual([0, 1]);
    expect((await agentDoclangRows('DocLang', 'DocLang items', changed, [])).stopped).toBe(
      'no_ask',
    );
  });

  it('a broken answer is kept as written: its words are read, nothing is thrown', async () => {
    const asks = asksOf('a.png');
    const broken = '<doclang><text>Cut here <loca';
    const out = await agentDoclangRows(
      'DocLang',
      'DocLang items',
      asks,
      [],
      counting({ 'page-1': ok(broken, true) }).ask,
    );
    expect(out.sheet!.rows[0]!.slice(0, 4)).toEqual([1, broken, 'Cut here <loca', 'yes']);
    expect(out.listSheet!.rows).toHaveLength(1);
  });

  it('an answer past the raw cap keeps its start and says cut', async () => {
    const asks = asksOf('a.png');
    const long = `<doclang><text>${'x'.repeat(DOCLANG_RAW_MAX_CHARS)}</text></doclang>`;
    const out = await agentDoclangRows(
      'DocLang',
      'DocLang items',
      asks,
      [],
      counting({ 'page-1': ok(long) }).ask,
    );
    const row = out.sheet!.rows[0]!;
    expect((row[1] as string).length).toBe(DOCLANG_RAW_MAX_CHARS);
    expect(row[3]).toBe('yes');
  });

  it('a stored page this run does not ask (the option pages set lower) keeps its row', async () => {
    const both = asksOf('a.png', 'b.png');
    const first = await agentDoclangRows(
      'DocLang',
      'DocLang items',
      both,
      [],
      counting({ 'page-1': ok(PAGE_1), 'page-2': ok(PAGE_2) }).ask,
    );
    const again = counting({});
    const out = await agentDoclangRows(
      'DocLang',
      'DocLang items',
      both.slice(0, 1),
      storedOf(first.sheet!.rows),
      again.ask,
    );
    expect(again.calls).toEqual([]);
    expect(out.sheet!.rows).toEqual(first.sheet!.rows);
    expect(out.listSheet!.rows).toEqual(first.listSheet!.rows);
  });

  it('one window of a mixed run (keepUnasked false): only the pages it asks', async () => {
    const both = asksOf('a.png', 'b.png');
    const first = await agentDoclangRows(
      'DocLang',
      'DocLang items',
      both,
      [],
      counting({ 'page-1': ok(PAGE_1), 'page-2': ok(PAGE_2) }).ask,
    );
    const again = counting({});
    const out = await agentDoclangRows(
      'DocLang',
      'DocLang items',
      both.slice(1),
      storedOf(first.sheet!.rows),
      again.ask,
      false,
    );
    expect(again.calls).toEqual([]);
    expect(out.sheet!.rows).toEqual(first.sheet!.rows.slice(1));
    expect(out.reused).toBe(1);
  });

  it('no asks and no stored rows: no tabs; no asks: the stored rows stay', async () => {
    expect(await agentDoclangRows('DocLang', 'DocLang items', [], [])).toEqual({
      sheet: null,
      listSheet: null,
      made: 0,
      reused: 0,
    });
    const first = await agentDoclangRows(
      'DocLang',
      'DocLang items',
      asksOf('a.png'),
      [],
      counting({ 'page-1': ok(PAGE_2) }).ask,
    );
    const out = await agentDoclangRows(
      'DocLang',
      'DocLang items',
      [],
      storedOf(first.sheet!.rows),
      async () => {
        throw new Error('no ask is made');
      },
    );
    expect(out.sheet!.rows).toEqual(first.sheet!.rows);
  });
});
