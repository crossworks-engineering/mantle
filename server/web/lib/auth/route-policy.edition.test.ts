/**
 * The policy rows of the Control Center's routes, held whole. Base's row
 * file (__snapshots__/route-policy.rows.json) is written again by every
 * build, so base's pin of these rows left with the routes. This file is the
 * pin: each /api/fleet row's class, area, caller and limits, as the routes
 * declare them (route-policy.fleet-rows.json, 21 routes and the HEAD row of
 * each of the 6 GETs).
 *
 * A change here is a change to who may call a Fleet route or how often.
 * Change the file only with the route, on purpose.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (name: string) =>
  JSON.parse(readFileSync(join(__dirname, name), 'utf8')) as Record<string, unknown>;

describe("the Control Center's route policy rows", () => {
  it('are the rows this file holds', () => {
    const rows = read('__snapshots__/route-policy.rows.json');
    const fleet = Object.fromEntries(
      Object.entries(rows).filter(([key]) => key.includes(' /api/fleet')),
    );
    const held = read('route-policy.fleet-rows.json');
    expect(Object.keys(held).length).toBe(27);
    expect(fleet).toEqual(held);
  });
});
