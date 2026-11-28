import { describe, expect, it } from 'vitest';
import { estimateRun } from '../report';
import { PLANT_ID, plantCases, plantHaystack, type PlantCase } from './cases';
import { monthlyText, plantDocs, surveyText } from './docs';
import { MONTHLY, SURVEYS } from './equipment';
import { LONG_NEEDLES } from './long-docs';
import {
  comparePlant,
  forbiddenTitles,
  goldRank,
  goldTitles,
  holdsAll,
  measureCase,
  renderPlantReport,
  reorder,
  repeats,
  summarizePlant,
  whyFailing,
  type PlantContext,
  type PlantRow,
} from './score';

const docs = plantDocs();
const cases = plantCases();
const doc = (key: string) => docs.find((d) => d.key === key)!;
const kase = (id: string): PlantCase => cases.find((c) => c.id === id)!;
const emptyContext: PlantContext = { passages: [], hits: [], facts: [], map: [] };
const timing = { searchMs: 5, ctxMs: 50, reranked: false, rerankMs: 0, needleInCorpus: true };

describe('the corpus', () => {
  it('is fixed: the same documents each time, with unique keys and titles', () => {
    expect(plantDocs()).toEqual(docs);
    expect(docs).toHaveLength(70);
    expect(new Set(docs.map((d) => d.key)).size).toBe(docs.length);
    expect(new Set(docs.map((d) => d.title)).size).toBe(docs.length);
  });

  it('holds every kind of item, in two workspaces', () => {
    expect([...new Set(docs.map((d) => d.kind))].sort()).toEqual([
      'file-database',
      'file-item',
      'note-item',
      'page-item',
      'table-item',
    ]);
    expect(docs.filter((d) => d.workspace === 'contracts').map((d) => d.key)).toEqual([
      'ct-0042',
      'ct-0051',
      'mail-ct-0042-renewal',
    ]);
    for (const d of docs.filter((x) => x.grid)) {
      expect(d.grid!.rows.length, d.key).toBeGreaterThan(5);
      for (const r of d.grid!.rows) expect(r, d.key).toHaveLength(d.grid!.columns.length);
    }
  });

  it('has two long documents with an answer after character 8,000 and after 24,000', () => {
    const sop = doc('sop-2300-007').body;
    const manual = doc('om-100').body;
    expect(sop.length).toBeGreaterThan(30_000);
    expect(manual.length).toBeGreaterThan(30_000);
    const at = (body: string, needle: string) => body.indexOf(needle);
    expect(at(sop, LONG_NEEDLES.leakTest)).toBeGreaterThan(8_000);
    expect(at(sop, LONG_NEEDLES.leakTest)).toBeLessThan(24_000);
    expect(at(sop, LONG_NEEDLES.holdPoint7)).toBeGreaterThan(24_000);
    expect(at(manual, LONG_NEEDLES.pumpTrip)).toBeGreaterThan(8_000);
    expect(at(manual, LONG_NEEDLES.pumpTrip)).toBeLessThan(24_000);
    expect(at(manual, LONG_NEEDLES.powerFailure)).toBeGreaterThan(24_000);
  });

  it('has exact copies of one passage in several documents', () => {
    expect(doc('sb-07-handout').body).toBe(doc('sb-07').body);
    expect(doc('sb-07-print').body).toBe(doc('sb-07').body);
    expect(doc('insp-2301-2025-03-copy').body).toBe(doc('insp-2301-2025-03').body);
    expect(doc('sop-100-014').body).toContain(doc('sb-07').body);
  });

  it('has sibling reports whose body never names the vessel or the month', () => {
    for (const s of SURVEYS) expect(surveyText(s), s.tag).not.toContain(s.tag);
    for (const m of MONTHLY) expect(monthlyText(m), m.month).not.toContain(m.month);
    // The values a title case asks for differ from sibling to sibling.
    expect(new Set(SURVEYS.map((s) => s.course2)).size).toBe(SURVEYS.length);
    expect(new Set(SURVEYS.map((s) => s.rate)).size).toBe(SURVEYS.length);
    expect(new Set(MONTHLY.map((m) => m.feed)).size).toBe(MONTHLY.length);
    expect(new Set(MONTHLY.map((m) => m.inlet)).size).toBe(MONTHLY.length);
  });

  it('carries no em dash and no en dash (house style)', () => {
    const text = JSON.stringify([docs, cases]);
    expect(text).not.toMatch(/[–—]/);
  });
});

describe('the cases', () => {
  it('are 36, with fixed unique ids, spread over the weak points', () => {
    expect(cases).toHaveLength(36);
    expect(new Set(cases.map((c) => c.id)).size).toBe(36);
    const count = (g: string) => cases.filter((c) => c.group === g).length;
    expect({
      exact: count('exact'),
      title: count('title'),
      duplicate: count('duplicate'),
      long: count('long'),
      rows: count('rows'),
      multi: count('multi'),
      followup: count('followup'),
      access: count('access'),
      none: count('none'),
      paraphrase: count('paraphrase'),
    }).toEqual({
      exact: 6,
      title: 4,
      duplicate: 2,
      long: 4,
      rows: 4,
      multi: 5,
      followup: 2,
      access: 3,
      none: 4,
      paraphrase: 2,
    });
  });

  it('name gold documents that exist, and a needle that only the gold documents hold', () => {
    for (const c of cases) {
      const gold = goldTitles(c, docs).flat();
      if (c.expect === 'answer') expect(gold.length, c.id).toBeGreaterThan(0);
      else expect(c.gold, c.id).toEqual([]);
      if (!c.needle) continue;
      for (const d of docs) {
        const holds = d.body.includes(c.needle);
        expect(holds, `${c.id} in ${d.key}`).toBe(gold.includes(d.title));
      }
    }
  });

  it('ask only for documents the asker may read, or expect a refusal', () => {
    for (const c of cases) {
      const banned = forbiddenTitles(c, docs);
      for (const t of goldTitles(c, docs).flat()) expect(banned.has(t), c.id).toBe(false);
    }
    expect(cases.filter((c) => c.expect === 'denied').map((c) => c.as)).toEqual([
      'operator',
      'operator',
    ]);
    // The same question, from a member who may read the contract.
    expect(kase('a3').question).toBe(kase('a1').question);
    expect(kase('a3').as).toBe('buyer');
  });

  it('put a follow-up after message 20 of its chat', () => {
    const followups = cases.filter((c) => c.group === 'followup');
    for (const c of followups) expect(c.history!.length, c.id).toBeGreaterThanOrEqual(20);
    // f2: the report is named only before the last 20 messages.
    const f2 = kase('f2').history!;
    expect(f2.slice(-20).join(' ')).not.toContain('E-2301');
    expect(f2.slice(0, 4).join(' ')).toContain('INSP-2301-2025-03');
  });

  it('give run.ts one haystack that costs under one US dollar with a cheap answer model', () => {
    const h = plantHaystack();
    expect(h.id).toBe(PLANT_ID);
    expect(h.questions).toHaveLength(36);
    expect(h.bodyChars).toHaveLength(70);
    expect(h.questions.filter((q) => q.abstention)).toHaveLength(6);
    const est = estimateRun([h], {
      answer: 'google/gemini-3.5-flash-lite',
      judge: 'google/gemini-2.5-flash-lite',
      extractor: 'google/gemini-3.5-flash-lite',
      embedding: 'openai/text-embedding-3-large',
    });
    expect(est.usd).toBeLessThan(1);
  });
});

describe('the measures', () => {
  const x1 = kase('x1');
  const gold = doc('ds-p-101b');
  const near = doc('ds-p-101a');
  const passage = (d: { title: string; body: string }) => ({ title: d.title, text: d.body });

  it('rank the gold passage, and need the needle when the case has one', () => {
    const g = goldTitles(x1, docs);
    expect(goldRank(x1, g, [passage(near), passage(gold)])).toBe(2);
    expect(goldRank(x1, g, [passage(near)])).toBeNull();
    // The right document with another passage of it is not the gold passage.
    expect(goldRank(x1, g, [{ title: gold.title, text: 'Driver. Electric motor.' }])).toBeNull();
    // A rows case has no needle: any passage of the gold document counts.
    const r1 = kase('r1');
    expect(
      goldRank(r1, goldTitles(r1, docs), [{ title: 'Unit 100 Equipment List', text: 'profile' }]),
    ).toBe(1);
  });

  it('count repeated passages, whatever the white space', () => {
    expect(
      repeats([
        { title: 'a', text: 'One  two' },
        { title: 'b', text: 'one two' },
        { title: 'c', text: 'three' },
      ]),
    ).toBe(1);
    expect(repeats([])).toBe(0);
  });

  it('check what an answer must hold, with no case and no digit commas', () => {
    expect(holdsAll('The rate is 6,850 Rand.', ['6850'])).toBe(true);
    expect(holdsAll('p-101a and P-101B', ['P-101A', 'p-101b'])).toBe(true);
    expect(holdsAll('P-101A only', ['P-101A', 'P-101B'])).toBe(false);
    expect(holdsAll('anything', [])).toBeNull();
  });

  it('measure a found case and a missed one', () => {
    const hit = measureCase(x1, docs, {
      ...timing,
      search: [passage(gold), passage(near)],
      context: {
        ...emptyContext,
        passages: [passage(gold)],
        facts: ['P-101B has a rated flow of 395 m3/h.'],
      },
      answer: 'Answer: 395 m3/h',
    });
    expect(hit).toMatchObject({
      search_rank: 1,
      ctx_hit: true,
      ctx_passage: true,
      ctx_fact: true,
      forbidden: 0,
      answer_holds: true,
    });
    expect(whyFailing(hit)).toBeNull();
    const miss = measureCase(x1, docs, {
      ...timing,
      search: [passage(near)],
      context: emptyContext,
    });
    expect(miss).toMatchObject({
      search_rank: null,
      ctx_hit: false,
      ctx_passage: false,
      answer_holds: null,
    });
    expect(whyFailing(miss)).toContain('gold passage not in the search results');
  });

  it('count a gold document once, whichever copy came, and fail a duplicate case on a repeat', () => {
    const d2 = kase('d2');
    const a = passage(doc('insp-2301-2025-03'));
    const b = passage(doc('insp-2301-2025-03-copy'));
    const m = measureCase(d2, docs, {
      ...timing,
      search: [a, b],
      context: { ...emptyContext, passages: [a, b] },
    });
    expect(m).toMatchObject({
      gold_docs: 1,
      search_rank: 1,
      ctx_docs_found: 1,
      ctx_hit: true,
      search_dups: 1,
      ctx_dups: 1,
    });
    expect(whyFailing(m)).toContain('repeated passages');
  });

  it('fail a refused case on any result from the other workspace, the corpus map too', () => {
    const a1 = kase('a1');
    const clean = measureCase(a1, docs, {
      ...timing,
      search: [passage(near)],
      context: emptyContext,
    });
    expect(clean).toMatchObject({ ctx_hit: true, forbidden: 0, search_rank: null });
    const leak = measureCase(a1, docs, {
      ...timing,
      search: [],
      context: { ...emptyContext, map: [doc('ct-0042').title] },
    });
    expect(leak).toMatchObject({ ctx_hit: false, forbidden: 1 });
    expect(whyFailing(leak)).toContain('may not read');
  });

  it('leave a no-answer case unscored at the retrieval level', () => {
    const m = measureCase(kase('n1'), docs, {
      ...timing,
      search: [passage(near)],
      context: emptyContext,
    });
    expect(m.ctx_hit).toBeNull();
    expect(whyFailing(m)).toBeNull();
  });

  it('put passages in the order a rerank step gives', () => {
    const hits = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(reorder(hits, (h) => h.id, ['c', 'a', 'zz', 'c'])).toEqual([{ id: 'c' }, { id: 'a' }]);
  });

  it('summarize by group, list the failing cases and compare two runs', () => {
    const row = (c: PlantCase, found: boolean): PlantRow => ({
      query_id: c.id,
      correct: null,
      plant: measureCase(c, docs, {
        ...timing,
        search: found
          ? goldTitles(c, docs).map((g) => ({ title: g[0]!, text: c.needle ?? '' }))
          : [],
        context: found
          ? {
              ...emptyContext,
              passages: goldTitles(c, docs).map((g) => ({ title: g[0]!, text: c.needle ?? '' })),
            }
          : emptyContext,
      }),
    });
    const base = summarizePlant(cases.map((c) => row(c, c.group !== 'exact')));
    expect(base.cases).toBe(36);
    expect(base.total.with_gold).toBe(30);
    expect(base.by_group.exact).toMatchObject({
      cases: 6,
      recall_at_8: 0,
      ctx_hit: 0,
      ctx_scored: 6,
    });
    expect(base.by_group.access).toMatchObject({
      cases: 3,
      with_gold: 1,
      ctx_scored: 3,
      ctx_hit: 3,
    });
    expect(base.by_group.none).toMatchObject({ cases: 4, with_gold: 0, ctx_scored: 0 });
    expect(base.failing.map((f) => f.id)).toEqual(['x1', 'x2', 'x3', 'x4', 'x5', 'x6']);
    expect(base.failing[0]).toMatchObject({ group: 'exact', finding: 'F2' });
    expect(base.broken).toEqual([]);
    const report = renderPlantReport(base, { answers: false });
    expect(report).toContain('| exact | 6 | 0/6 |');
    expect(report).toContain('## Cases that do not pass (6)');
    const now = summarizePlant(cases.map((c) => row(c, c.id !== 'p1')));
    const diff = comparePlant(base, now);
    expect(diff).toContain('Won (6): x1, x2, x3, x4, x5, x6.');
    expect(diff).toContain('Lost (1): p1.');
  });
});
