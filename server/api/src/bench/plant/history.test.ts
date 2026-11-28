import { describe, expect, it } from 'vitest';
import { chatOf, historyCases, isNeeded, type HistoryCase } from './history-cases';
import { measure, renderHistoryReport } from './history-score';

const cases = historyCases();
const kase = (id: string): HistoryCase => cases.find((c) => c.id === id)!;

describe('the chat history cases', () => {
  it('are fixed, with unique ids, and every case names what it shows', () => {
    expect(historyCases()).toEqual(cases);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const c of cases) expect(c.what.length).toBeGreaterThan(10);
  });

  it('every chat fits the 50 message window and every needed exchange is in its chat', () => {
    for (const c of cases) {
      const chat = chatOf(c);
      expect(chat.length * 2).toBeLessThanOrEqual(50);
      if (c.needed === 'all') continue;
      for (const [topic, n] of c.needed)
        expect(
          chat.some((e) => e.topic === topic && e.n === n),
          `${c.id} ${topic} ${n}`,
        ).toBe(true);
    }
  });

  it('every user message is unique, so a kept exchange is found by its text', () => {
    const users = cases.flatMap((c) => chatOf(c).map((e) => e.user));
    const distinct = new Set(cases.flatMap((c) => chatOf(c).map((e) => `${e.topic}:${e.n}`)));
    expect(new Set(users).size).toBe(distinct.size);
  });

  it('holds the return, follow-up and switch cases, and one past the history limit', () => {
    const groups = new Set(cases.map((c) => c.group));
    for (const g of ['switch', 'return', 'followup', 'same', 'meta', 'short'])
      expect(groups.has(g as never)).toBe(true);
    // h2's needed exchanges are older than the last 20 messages.
    const h2 = chatOf(kase('h2'));
    const back = h2.length - h2.findIndex((e) => isNeeded(kase('h2'), e));
    expect(back * 2).toBeGreaterThan(20);
  });
});

describe('measure', () => {
  it('counts needed and other exchanges by the user text in the history', () => {
    const c = kase('h9');
    const chat = chatOf(c);
    const history = [
      { role: 'user', text: `[Recalled from earlier ...]\n${chat[0]!.user}` },
      { role: 'assistant', text: chat[0]!.reply },
      { role: 'user', text: chat[2]!.user },
      { role: 'assistant', text: chat[2]!.reply },
    ];
    const r = measure(c, history, { calls: 1, failed: 0, ms: 420 }, 500);
    expect(r).toMatchObject({ exchanges: 3, needed: 1, neededKept: 1, otherKept: 1, calls: 1 });
    expect(r.marks).toBe('k.K');
    expect(r.tokens).toBe(Math.ceil(history.reduce((n, t) => n + t.text.length, 0) / 3));
  });

  it('a lost needed exchange shows as N; no decider run shows as a dash', () => {
    const c = kase('h9');
    const r = measure(c, [], undefined, 3);
    expect(r.marks).toBe('..N');
    expect(r.neededKept).toBe(0);
    const report = renderHistoryReport({ cases: [r], usd: 0 });
    expect(report).toContain('| h9 | short | 3 | 0/1 | 0 | 0 | - | - | 3 | `..N` |');
    expect(report).toContain('Needed exchanges kept: 0/1.');
  });
});
