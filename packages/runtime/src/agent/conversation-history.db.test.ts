/**
 * The history part of the automatic context on a real, migrated Postgres,
 * with `history_recall` on: the recent part's exchanges at level 0 drop, the
 * last three always stay, a decider fault keeps the whole recent part, shadow
 * changes nothing, and the decision trace names every exchange. Only the
 * decider is faked (its switch and its scores), so the rows, the history
 * build and the trace are the loader's own.
 *
 * Seeds its own owner and rows and removes them.
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/runtime/src/agent/conversation-history.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asSuperuser } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const h = vi.hoisted(() => ({
  mode: 'live' as 'live' | 'shadow',
  fail: false,
  /** The texts each scoring call got. */
  calls: [] as string[][],
  score: (text: string): number => (text.includes('invoice') ? 0 : 2),
}));

vi.mock('@mantle/decisions', async (importOriginal) => {
  const real = await importOriginal<typeof import('@mantle/decisions')>();
  return {
    ...real,
    decisionUseEnabled: vi.fn(async (_owner: string, use: string) =>
      use === 'history_recall'
        ? { enabled: true, mode: h.mode, threshold: 1, deferBelow: 0.6, actAloneAt: 0.9 }
        : null,
    ),
    scoreHistoryExchanges: vi.fn(
      async (
        _o: string,
        _m: string,
        _p: string | null,
        items: Array<{ id: string; text: string }>,
      ) => {
        h.calls.push(items.map((i) => i.text));
        if (h.fail) return null;
        return {
          scores: new Map(items.map((i) => [i.id, h.score(i.text)])),
          mode: h.mode,
          threshold: 1,
          calls: 1,
          failed: 0,
          skipped: 0,
          cached: false,
          ms: 5,
        };
      },
    ),
  };
});

describe.skipIf(!URL)('the history part with history_recall', () => {
  type Db = typeof import('@mantle/db');
  let m: Db;
  let sqlTag: typeof import('drizzle-orm').sql;
  let conv: typeof import('./conversation');
  const owner = randomUUID();
  const tag = `hist-trim-${owner.slice(0, 8)}`;
  const agentId = randomUUID();
  const agent = {
    id: agentId,
    ownerId: owner,
    slug: `assistant-${tag}`,
    memoryConfig: {
      history_limit: 20,
      digest_limit: 0,
      fact_limit: 0,
      content_hit_limit: 0,
      chunk_limit: 0,
      corpus_map_limit: 0,
    },
    personaNotes: [],
  } as never;

  const exec = (q: ReturnType<typeof sqlTag>) => m.db.execute(q) as Promise<unknown>;
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

  /** The chat, oldest first: 2 older exchanges on the garden (past the 20
   *  message limit), then the recent 10: 4 on an invoice, 3 on the garden,
   *  and the last 3 on the invoice again. */
  const BASE = [
    'garden',
    'garden',
    'invoice',
    'invoice',
    'invoice',
    'invoice',
    'garden',
    'garden',
    'garden',
    'invoice',
    'invoice',
    'invoice',
  ];
  let SUBJECTS: string[] = BASE;
  const userText = (i: number) => `Question ${i} on the ${SUBJECTS[i]}`;

  const seedChat = async (subjects: string[] = BASE) => {
    SUBJECTS = subjects;
    await exec(sqlTag`delete from assistant_messages where owner_id = ${owner}`);
    for (const [i, subject] of SUBJECTS.entries()) {
      const at = 1000 - i * 10;
      for (const [direction, text, min] of [
        ['inbound', userText(i), at],
        ['outbound', `Reply ${i} on the ${subject}`, at - 1],
      ] as const) {
        await exec(sqlTag`
          insert into assistant_messages (owner_id, agent_id, direction, text, created_at, status)
          values (${owner}, ${agentId}, ${direction}, ${text}, ${ago(min)}::timestamptz, 'complete')`);
      }
    }
  };

  const context = (historyLimit = 20) =>
    conv.loadConversationContext({
      ownerId: owner,
      agent: {
        ...(agent as object),
        memoryConfig: {
          ...(agent as { memoryConfig: object }).memoryConfig,
          history_limit: historyLimit,
        },
      } as never,
      inboundText: 'Back to the garden beds: what did we plant?',
      includeJournal: false,
    });
  /** Which exchanges the history holds, by their number. */
  const shown = (history: Array<{ text: string }>) =>
    SUBJECTS.map((_, i) => i).filter((i) => history.some((t) => t.text.includes(userText(i))));

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    m = await import('@mantle/db');
    sqlTag = (await import('drizzle-orm')).sql;
    conv = await import('./conversation');
    await asSuperuser()(sqlTag`
      insert into auth.users (id, email, password_hash, role)
      values (${owner}, ${`${tag}@example.invalid`}, 'x', 'admin')`);
    await exec(
      sqlTag`insert into spaces (id, kind, login_id) values (${owner}, 'brain', ${owner})`,
    );
    await exec(sqlTag`
      insert into agents (id, owner_id, slug, name, model, system_prompt)
      values (${agentId}, ${owner}, ${`assistant-${tag}`}, 'Test', 'test/model', 'You are a test agent.')`);
    await seedChat();
  }, 120_000);

  afterAll(async () => {
    if (!m) return;
    await exec(sqlTag`delete from assistant_messages where owner_id = ${owner}`);
    await exec(sqlTag`delete from traces where owner_id = ${owner}`);
    await exec(sqlTag`delete from agents where owner_id = ${owner}`);
    await exec(sqlTag`delete from spaces where id = ${owner} or login_id = ${owner}`);
    await exec(sqlTag`delete from auth.users where id = ${owner}`);
    await m.closeDb();
  });

  beforeEach(() => {
    h.mode = 'live';
    h.fail = false;
    h.calls = [];
  });

  it('drops the recent exchanges at level 0, keeps the last three, recalls the older ones', async () => {
    const ctx = await context();
    // The 4 invoice exchanges before the last three are gone; the last
    // three stay although they are on the invoice too.
    expect(shown(ctx.history)).toEqual([0, 1, 6, 7, 8, 9, 10, 11]);
    for (let i = 1; i < ctx.history.length; i++)
      expect(ctx.history[i]!.role).not.toBe(ctx.history[i - 1]!.role);
    // One fan-out for both parts; the last three were never sent.
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toHaveLength(2 + 7);
    for (const i of [9, 10, 11])
      expect(h.calls[0]!.some((t) => t.includes(userText(i)))).toBe(false);
    expect(ctx.snapshot.historyRecall).toMatchObject({
      mode: 'live',
      wouldAdd: 2,
      recent: { scored: 7, wouldDrop: 4 },
    });
    expect(ctx.snapshot.history.count).toBe(ctx.history.length);

    const rows = ctx.snapshot.trace!.rows.filter((r) => r.b === 'history');
    const why = (out: string) =>
      rows
        .filter((r) => r.out === out)
        .map((r) => r.why)
        .sort();
    expect(why('dropped')).toEqual(['judge:<0.5', 'judge:<0.5', 'judge:<0.5', 'judge:<0.5']);
    expect(why('kept')).toEqual([
      'last',
      'last',
      'last',
      'recalled',
      'recalled',
      'sent',
      'sent',
      'sent',
    ]);
    expect(rows.find((r) => r.k === 'back:20')).toMatchObject({ out: 'dropped', s: 0 });
    const stage = ctx.snapshot.trace!.stages.find((s) => s.name === 'history');
    expect(stage?.note).toBe('recall live, 2 back, 4 recent dropped');
  });

  it('a score that rounds to level 1 stays', async () => {
    h.score = (text) => (text.includes('invoice') ? 0.6 : 2);
    try {
      const ctx = await context();
      expect(shown(ctx.history)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    } finally {
      h.score = (text) => (text.includes('invoice') ? 0 : 2);
    }
  });

  it('a decider fault keeps the whole recent part', async () => {
    h.fail = true;
    const ctx = await context();
    expect(shown(ctx.history)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(ctx.history).toHaveLength(20);
    expect(ctx.snapshot.historyRecall).toBeUndefined();
    expect(ctx.snapshot.trace!.stages.find((s) => s.name === 'history')?.note).toBe(
      'recall: no score, recent part kept',
    );
  });

  it('shadow changes nothing and records what it would drop', async () => {
    h.mode = 'shadow';
    const ctx = await context();
    expect(shown(ctx.history)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(ctx.snapshot.historyRecall).toMatchObject({ mode: 'shadow', recent: { wouldDrop: 4 } });
    const rows = ctx.snapshot.trace!.rows.filter((r) => r.b === 'history');
    expect(rows.filter((r) => r.would === 'judge:<0.5')).toHaveLength(4);
    expect(rows.filter((r) => r.would === 'recalled')).toHaveLength(2);
    expect(rows.filter((r) => r.out === 'kept')).toHaveLength(10);
  });
  it('a history_limit past the 50 message window: only the newest 50 messages are scored', async () => {
    // 30 exchanges, all in the recent part of a 60 message limit. The 5
    // oldest (52 to 60 messages back) are outside the scan window: never
    // sent, so they stay although they are on the invoice.
    const subjects = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 'invoice' : 'garden'));
    try {
      await seedChat(subjects);
      const ctx = await context(60);
      expect(h.calls).toHaveLength(1);
      // 30 - 3 last - 5 outside the window.
      expect(h.calls[0]).toHaveLength(22);
      const kept = shown(ctx.history);
      for (const i of [0, 1, 2, 3, 4, 27, 28, 29]) expect(kept).toContain(i);
      // Inside the window, the invoice exchanges before the last 3 drop.
      for (let i = 5; i < 27; i++) expect(kept.includes(i)).toBe(subjects[i] === 'garden');
      // The trace names each: the 5 outside the window kept as never sent.
      const rows = ctx.snapshot.trace!.rows.filter((r) => r.b === 'history');
      const whyOf = (i: number) => rows.find((r) => r.k === `back:${(30 - i) * 2}`);
      for (const i of [0, 1, 2, 3, 4])
        expect(whyOf(i)).toMatchObject({ out: 'kept', why: 'not_sent' });
      for (const i of [27, 28, 29]) expect(whyOf(i)).toMatchObject({ out: 'kept', why: 'last' });
      for (let i = 5; i < 27; i++)
        expect(whyOf(i)).toMatchObject(
          subjects[i] === 'garden'
            ? { out: 'kept', why: 'sent', s: 2 }
            : { out: 'dropped', why: 'judge:<0.5', s: 0 },
        );
      expect(rows).toHaveLength(30);
    } finally {
      await seedChat();
    }
  });

  it('a recent part that opens on a reply: the reply is not judged alone and stays', async () => {
    // A 19 message limit opens the recent part on the reply of exchange 2
    // (an invoice). It is never sent, so it stays; its question comes along
    // as the bridge, since the older garden exchanges are recalled.
    const ctx = await context(19);
    expect(h.calls[0]!.some((t) => t.startsWith('ASSISTANT: Reply 2'))).toBe(false);
    expect(ctx.history.some((t) => t.text.includes('Reply 2 on the invoice'))).toBe(true);
    expect(shown(ctx.history)).toEqual([0, 1, 2, 6, 7, 8, 9, 10, 11]);
    for (let i = 1; i < ctx.history.length; i++)
      expect(ctx.history[i]!.role).not.toBe(ctx.history[i - 1]!.role);
    // The trace: the leading reply (19 messages back) kept as never sent,
    // with no score; its question is an older exchange, recalled.
    const rows = ctx.snapshot.trace!.rows.filter((r) => r.b === 'history');
    const lead = rows.find((r) => r.k === 'back:19');
    expect(lead).toMatchObject({ out: 'kept', why: 'not_sent' });
    expect(lead?.s).toBeUndefined();
    expect(rows.filter((r) => r.why === 'not_sent')).toHaveLength(1);
    expect(rows.filter((r) => r.why === 'recalled')).toHaveLength(2);
  });

  /** Marks the inbound row of exchange `i` as from a turn that used a ui
   *  tool (`data.used_ui`). */
  const markUsedUi = (i: number) =>
    exec(sqlTag`update assistant_messages set data = coalesce(data, '{}'::jsonb) || '{"used_ui": true}'::jsonb
      where owner_id = ${owner} and text = ${userText(i)}`);

  it('the window taint reads a dropped recent row: it never hangs on a score', async () => {
    // Exchange 3 (an invoice) drops at level 0, but its turn saw the
    // person's window: the turn starts tainted all the same (ca18963c2).
    try {
      expect((await context()).historySawWindow).toBe(false);
      await markUsedUi(3);
      const ctx = await context();
      expect(shown(ctx.history)).not.toContain(3);
      expect(ctx.historySawWindow).toBe(true);
      // So in a decider fault, with the whole recent part shown.
      h.fail = true;
      expect((await context()).historySawWindow).toBe(true);
    } finally {
      await seedChat();
    }
  });

  it('the window taint reads the older rows: a recalled one, and one not recalled', async () => {
    try {
      // Exchange 0 is past the 20 message limit and is recalled (a garden).
      await markUsedUi(0);
      const ctx = await context();
      expect(shown(ctx.history)).toContain(0);
      expect(ctx.historySawWindow).toBe(true);
      // Not recalled (the older exchanges score 0): still read, still tainted.
      h.score = () => 0;
      const off = await context();
      expect(shown(off.history)).not.toContain(0);
      expect(off.historySawWindow).toBe(true);
    } finally {
      h.score = (text) => (text.includes('invoice') ? 0 : 2);
      await seedChat();
    }
  });
});
