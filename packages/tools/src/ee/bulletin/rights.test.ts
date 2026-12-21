/**
 * The Bulletin board's tools hold their routes' rights (owner, 2026-11-06:
 * a person's agent gets no more than that person). The base ledger test
 * (server/web/lib/auth/route-mcp-ledger.test.ts) compares a route with its
 * tool on the MCP list, and the list is made with every edition switch
 * off, so it cannot see these tools. This test compares them directly: an
 * area route's tool has that area's scope, and a route open to every login
 * has a tool no narrower or wider (scope `any`).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BULLETIN_TOOLS } from './tools';

type Row = { class: string; area?: string; open?: string };
type Line = string | { planned: string; note?: string };

const readJson = <T>(path: string): T =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;

const rows = readJson<Record<string, Row>>(
  '../../../../../server/web/lib/auth/__snapshots__/route-policy.rows.json',
);
const ledger = readJson<{ routes: Record<string, Line> }>(
  '../../../../../server/web/lib/auth/route-mcp-ledger.edition.json',
);

describe("the Bulletin tools' rights", () => {
  const lines = Object.entries(ledger.routes).filter(([key]) => key.includes(' /api/bulletin'));

  it('has a ledger line for each Bulletin route, naming a Bulletin tool', () => {
    expect(lines.length).toBeGreaterThan(0);
    const slugs = new Set(BULLETIN_TOOLS.map((t) => t.slug));
    for (const [key, line] of lines) {
      const tool = typeof line === 'string' ? line : line.planned;
      expect(slugs.has(tool), key).toBe(true);
      expect(rows[key], key).toBeDefined();
    }
  });

  it("gives each tool its route's scope", () => {
    for (const [key, line] of lines) {
      const row = rows[key]!;
      const slug = typeof line === 'string' ? line : line.planned;
      const scope = BULLETIN_TOOLS.find((t) => t.slug === slug)!.policy?.scope;
      if (row.area) expect(scope, key).toEqual({ area: row.area });
      else expect([row.class, row.open, scope], key).toEqual(['content', 'login', 'any']);
    }
  });
});
