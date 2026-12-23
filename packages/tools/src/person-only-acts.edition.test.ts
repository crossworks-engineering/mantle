/**
 * The Enterprise Edition's person-only rows (person-only-acts.edition.ts),
 * held by name: base's test holds base's rows only (base docs/editions.md,
 * "Person-only acts"). A row here only refuses. Taking one away, or
 * changing what an agent may send, fails this test until the owner says so.
 */
import { describe, expect, it } from 'vitest';
import { BASE_PERSON_ONLY_ACTS, PERSON_ONLY_ACTS } from './person-only-acts';
import { EDITION_PERSON_ONLY_ACTS } from './person-only-acts.edition';

describe("the Enterprise Edition's person-only acts", () => {
  it("holds the Control Center rows the owner named, and the Switchboard's", () => {
    expect(
      EDITION_PERSON_ONLY_ACTS.map((a) =>
        a.param === undefined ? a.tool : `${a.tool}.${a.param}=${String(a.agentValue)}`,
      ).sort(),
    ).toEqual([
      'control_ban.archive=false',
      'control_broadcast.send=false',
      'control_switchboard.on=false',
      'control_user_invite',
      'switchboard.closed=true',
    ]);
    for (const a of EDITION_PERSON_ONLY_ACTS) {
      expect(a.why.length, a.tool).toBeGreaterThan(20);
      expect(a.where.length, a.tool).toBeGreaterThan(5);
    }
  });

  it('adds to the one list, after every base row, and changes none', () => {
    expect(PERSON_ONLY_ACTS).toEqual([...BASE_PERSON_ONLY_ACTS, ...EDITION_PERSON_ONLY_ACTS]);
    const baseTools = new Set(BASE_PERSON_ONLY_ACTS.map((a) => a.tool));
    expect(EDITION_PERSON_ONLY_ACTS.filter((a) => baseTools.has(a.tool))).toEqual([]);
  });
});
