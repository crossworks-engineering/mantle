/**
 * TypeScript asks the database's rule, or holds its one copy equal to it
 * (T14, step M5):
 *  - the grant change rule: grantRuleAllows (the grants panel's answer
 *    before any change) equals mantle_grant_rule (0404, what
 *    mantle_grant_change refuses by) for every change and input;
 *  - the link rule: linkNeedsModerator (the client and the link tools)
 *    equals mantle_link_needs_manage (what the edit check's link need
 *    reads) for every node kind.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test packages/content/src/one-rule.db.test.ts
 */
import { describe, expect, it } from 'vitest';
import { linkNeedsModerator } from '@mantle/client-types/kinds';
import { asSuperuser } from '@mantle/db/test-support';
import { grantRuleAllows, type GrantOp } from './grants';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const OPS: readonly GrantOp[] = ['add', 'exclude', 'hand', 'write', 'remove', 'restore'];

describe.skipIf(!URL)('TypeScript holds the one rule (T14 M5)', () => {
  const su = asSuperuser(URL);

  it('the grant change rule: TypeScript and SQL agree on every change and input', async () => {
    const cases = OPS.flatMap((op) =>
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((b) => ({
        op,
        manage: (b & 1) === 1,
        moderates: (b & 2) === 2,
        isHome: (b & 4) === 4,
        write: (b & 8) === 8,
      })),
    );
    const rows = (await su`
      select c.i::int as i,
             mantle_grant_rule(c.op, c.manage, c.moderates, c.is_home, c.w) as ok
        from jsonb_to_recordset(${JSON.stringify(
          cases.map((c, i) => ({
            i,
            op: c.op,
            manage: c.manage,
            moderates: c.moderates,
            is_home: c.isHome,
            w: c.write,
          })),
        )}::text::jsonb) as c(i int, op text, manage boolean, moderates boolean, is_home boolean, w boolean)
       order by 1`) as { i: number; ok: boolean }[];
    expect(rows).toHaveLength(OPS.length * 16);
    const differ = rows
      .filter((r) => grantRuleAllows(cases[r.i]!.op, cases[r.i]!) !== r.ok)
      .map((r) => JSON.stringify(cases[r.i]));
    expect(differ).toEqual([]);
    // The rule is not trivial: each change allows some inputs and refuses others.
    for (const op of OPS) {
      const answers = new Set(rows.filter((r) => cases[r.i]!.op === op).map((r) => r.ok));
      expect([...answers].sort(), op).toEqual([false, true]);
    }
  });

  it('the link rule: TypeScript and SQL agree on every node kind', async () => {
    const kinds = (await su`
      select k::text as kind, mantle_link_needs_manage(k) as manage
        from unnest(enum_range(null::node_type)) k order by 1`) as {
      kind: string;
      manage: boolean;
    }[];
    expect(kinds.length).toBeGreaterThan(10);
    const differ = kinds
      .filter((k) => linkNeedsModerator(k.kind) !== k.manage)
      .map((k) => `${k.kind}: sql ${k.manage}`);
    expect(differ).toEqual([]);
    expect(kinds.filter((k) => k.manage).length).toBeGreaterThan(0);
  });
});
