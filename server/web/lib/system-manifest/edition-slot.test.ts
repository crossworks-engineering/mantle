/**
 * The edition slot (docs/editions.md), with a public sample edition:
 *  - every stub named in scripts/edition-stubs.txt exists, and base ships
 *    each one empty;
 *  - the manifest appends a sample edition's entries after the base ones;
 *  - the theme seeds append a sample edition's theme, and refuse one on a
 *    base theme's id.
 * The tools and feature hooks have their own tests beside them
 * (packages/tools/src/edition-slot.test.ts, packages/config/src/edition.test.ts).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { THEME_SEEDS, withEditionSeeds } from '../../../../packages/share-ui/themes/seeds.mjs';
import { EDITION_THEME_SEEDS } from '../../../../packages/share-ui/themes/edition-seeds.mjs';
import { EDITION_MANIFEST } from './edition';

const ROOT = join(__dirname, '..', '..', '..', '..');

afterEach(() => {
  vi.doUnmock('./edition');
  vi.resetModules();
});

describe('the edition slot', () => {
  it('names stubs that exist', () => {
    const stubs = readFileSync(join(ROOT, 'scripts/edition-stubs.txt'), 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    expect(stubs.length).toBeGreaterThan(0);
    expect(stubs.filter((p) => !existsSync(join(ROOT, p)))).toEqual([]);
  });

  it('ships every stub empty in base', () => {
    expect(EDITION_MANIFEST).toEqual({ skills: [], toolGroups: [], agents: [], workers: [] });
    expect(EDITION_THEME_SEEDS).toEqual([]);
    const ledger = JSON.parse(
      readFileSync(join(ROOT, 'server/web/lib/auth/route-mcp-ledger.edition.json'), 'utf8'),
    ) as unknown;
    expect(ledger).toEqual({ routes: {}, rightsDiffer: {} });
  });

  it("appends a sample edition's tool group after the base groups", async () => {
    vi.resetModules();
    const group = {
      slug: 'sample-edition-group',
      name: 'Sample edition group',
      description: 'A sample edition group for the slot test.',
      toolSlugs: ['calculate'],
    };
    vi.doMock('./edition', () => ({
      EDITION_MANIFEST: { skills: [], toolGroups: [group], agents: [], workers: [] },
    }));
    const { MANIFEST_TOOL_GROUPS, KNOWN_TOOL_GROUP_SLUGS } = await import('./manifest');
    expect(MANIFEST_TOOL_GROUPS.at(-1)).toEqual(group);
    expect(KNOWN_TOOL_GROUP_SLUGS.has('sample-edition-group')).toBe(true);
  });

  it("appends a sample edition's skill, agent and worker after the base ones", async () => {
    vi.resetModules();
    // Shapes only: the hook spreads each list; manifest.test.ts checks entries.
    const skill = { slug: 'sample-edition-skill' };
    const agent = { slug: 'sample-edition-agent' };
    const worker = { slug: 'sample-edition-worker' };
    vi.doMock('./edition', () => ({
      EDITION_MANIFEST: { skills: [skill], toolGroups: [], agents: [agent], workers: [worker] },
    }));
    const { MANIFEST_SKILLS, MANIFEST_AGENTS, MANIFEST_WORKERS } = await import('./manifest');
    expect(MANIFEST_SKILLS.at(-1)).toEqual(skill);
    expect(MANIFEST_AGENTS.at(-1)).toEqual(agent);
    expect(MANIFEST_WORKERS.at(-1)).toEqual(worker);
  });

  it("appends a sample edition's theme, and refuses one on a base theme's id", () => {
    const base = THEME_SEEDS[0]!;
    const sample = { ...base, id: 'sample-edition-theme', label: 'Sample edition theme' };
    expect(withEditionSeeds(THEME_SEEDS, [sample]).at(-1)).toEqual(sample);
    expect(() => withEditionSeeds(THEME_SEEDS, [base])).toThrow(/clashes with a base theme/);
  });
});
