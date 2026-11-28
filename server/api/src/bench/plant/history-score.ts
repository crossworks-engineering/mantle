/**
 * The measures of the chat history cases (history-cases.ts, run by
 * run-history.ts): pure, so the test reads them without a database.
 */
import { chatOf, isNeeded, type HistoryCase } from './history-cases';

/** Tokens at the decider's own rate (request-limits.ts, 3 characters). */
const CHARS_PER_TOKEN = 3;

export type HistoryCaseResult = {
  id: string;
  group: string;
  exchanges: number;
  needed: number;
  neededKept: number;
  /** Exchanges kept that the reply does not need. */
  otherKept: number;
  /** The history the model sees: turns, characters, tokens (3 a token). */
  turns: number;
  chars: number;
  tokens: number;
  /** The decider's fan-out (null: it did not run). */
  calls: number | null;
  failed: number | null;
  jevMs: number | null;
  /** The whole context load. */
  ms: number;
  /** Per exchange, oldest first: k = kept, n = needed. */
  marks: string;
};

export type HistoryRunResult = {
  cases: HistoryCaseResult[];
  usd: number;
};

/** Pure: one case's measures from the history the model got. */
export function measure(
  c: HistoryCase,
  history: ReadonlyArray<{ role: string; text: string }>,
  recall: { calls: number; failed: number; ms: number } | undefined,
  ms: number,
): HistoryCaseResult {
  const chat = chatOf(c);
  // An exchange is kept when its user message is in a turn: a recalled one
  // carries a marker before it, and joined turns hold it whole.
  const kept = chat.map((e) => history.some((t) => t.role === 'user' && t.text.includes(e.user)));
  const needed = chat.map((e) => isNeeded(c, e));
  const chars = history.reduce((n, t) => n + t.text.length, 0);
  return {
    id: c.id,
    group: c.group,
    exchanges: chat.length,
    needed: needed.filter(Boolean).length,
    neededKept: chat.filter((_, i) => needed[i] && kept[i]).length,
    otherKept: chat.filter((_, i) => !needed[i] && kept[i]).length,
    turns: history.length,
    chars,
    tokens: Math.ceil(chars / CHARS_PER_TOKEN),
    calls: recall?.calls ?? null,
    failed: recall?.failed ?? null,
    jevMs: recall?.ms ?? null,
    ms,
    marks: chat.map((_, i) => (kept[i] ? (needed[i] ? 'K' : 'k') : needed[i] ? 'N' : '.')).join(''),
  };
}

/** Pure: the report. Marks per exchange, oldest first: K needed and kept,
 *  N needed and LOST, k kept and not needed, . left out and not needed. */
export function renderHistoryReport(r: HistoryRunResult): string {
  const sum = (f: (x: HistoryCaseResult) => number) => r.cases.reduce((n, x) => n + f(x), 0);
  const lines = [
    '| Case | Group | Exch. | Needed kept | Other kept | Tokens | Jev calls | Jev ms | Load ms | Marks |',
    '| ---- | ----- | ----- | ----------- | ---------- | ------ | --------- | ------ | ------- | ----- |',
    ...r.cases.map(
      (x) =>
        `| ${x.id} | ${x.group} | ${x.exchanges} | ${x.neededKept}/${x.needed} | ${x.otherKept} | ${x.tokens} | ` +
        `${x.calls ?? '-'}${x.failed ? ` (${x.failed} failed)` : ''} | ${x.jevMs ?? '-'} | ${x.ms} | \`${x.marks}\` |`,
    ),
    '',
    `Needed exchanges kept: ${sum((x) => x.neededKept)}/${sum((x) => x.needed)}. ` +
      `Other exchanges kept: ${sum((x) => x.otherKept)}. History tokens: ${sum((x) => x.tokens)}. ` +
      `Jev calls: ${sum((x) => x.calls ?? 0)}. Spend: $${r.usd.toFixed(5)}.`,
    'Marks, oldest first: K needed and kept, N needed and LOST, k kept and not needed, . left out.',
  ];
  return lines.join('\n');
}
