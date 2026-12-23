/**
 * The Enterprise Edition's person-only routes, held by count: base's ledger
 * test counts base's lines only (PEOPLE_ONLY_ROWS there). A new person-only
 * line here needs the owner's word and a stated harm, as in base
 * (base CLAUDE.md, "A new route gets its line").
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

type Ledger = { routes: Record<string, unknown> };

const LEDGER = (
  JSON.parse(readFileSync(join(__dirname, 'route-mcp-ledger.edition.json'), 'utf8')) as Ledger
).routes;

describe("the Enterprise Edition's route ledger", () => {
  it('holds every Fleet, Bulletin and Switchboard route', () => {
    const keys = Object.keys(LEDGER);
    expect(keys.filter((k) => k.includes(' /api/fleet')).length).toBe(21);
    expect(keys.filter((k) => k.includes(' /api/bulletin')).length).toBe(2);
    expect(keys.filter((k) => k.includes(' /api/switchboard')).length).toBe(2);
    expect(keys.length).toBe(25);
  });

  it('keeps its person-only lines', () => {
    const people = Object.entries(LEDGER)
      .filter(([, line]) => typeof line === 'object' && line !== null && 'people' in line)
      .map(([key]) => key)
      .sort();
    expect(people).toEqual([
      'POST /api/fleet/broadcasts',
      'POST /api/fleet/invite',
      'POST /api/fleet/sso',
    ]);
  });
});
