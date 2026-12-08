/**
 * The edition slot (docs/editions.md), with a public sample edition:
 *  - every stub named in scripts/edition-stubs.txt exists, in its shape
 *    (base ships each one empty; an edition build fills them, so the check
 *    is the shape: docs/editions.md, "Base tests count base");
 *  - the manifest appends a sample edition's entries after the base ones
 *    (skills, tool groups, agents, workers, HTTP tools, Recall maps);
 *  - the theme seeds append a sample edition's theme, and refuse one on a
 *    base theme's id.
 * The tools and feature hooks have their own tests beside them
 * (packages/tools/src/edition-slot.test.ts, packages/config/src/edition.test.ts).
 * The edition's own pipelines are installed on a database:
 * edition-pipelines.db.test.ts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { THEME_SEEDS, withEditionSeeds } from '../../../../packages/share-ui/themes/seeds.mjs';
import { EDITION_THEME_SEEDS } from '../../../../packages/share-ui/themes/edition-seeds.mjs';
import { EDITION_MANIFEST } from './edition';
// Base's own lists: read here, before any test puts a sample edition in.
import {
  MANIFEST_HTTP_TOOL_SLUGS as BASE_HTTP_TOOL_SLUGS,
  MANIFEST_RECALL_MAPS as BASE_RECALL_MAPS,
  MANIFEST_TOOL_GROUPS as BASE_TOOL_GROUPS,
} from './manifest';

const BASE_LOCATION_TOOL_SLUGS = BASE_TOOL_GROUPS.find((g) => g.slug === 'location')!.toolSlugs;

const ROOT = join(__dirname, '..', '..', '..', '..');

/** The slot as base ships it: a sample edition fills one or two lists. */
const EMPTY = {
  skills: [],
  toolGroups: [],
  agents: [],
  workers: [],
  httpTools: [],
  recallMaps: [],
  pipelines: [],
};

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

  it('ships every stub in its shape (empty in base)', () => {
    expect(Object.keys(EDITION_MANIFEST).sort()).toEqual(Object.keys(EMPTY).sort());
    for (const [list, entries] of Object.entries(EDITION_MANIFEST)) {
      expect(Array.isArray(entries), list).toBe(true);
    }
    expect(Array.isArray(EDITION_THEME_SEEDS)).toBe(true);
    const ledger = JSON.parse(
      readFileSync(join(ROOT, 'server/web/lib/auth/route-mcp-ledger.edition.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(Object.keys(ledger).sort()).toEqual(['rightsDiffer', 'routes']);
    for (const part of Object.values(ledger)) {
      expect(part && typeof part === 'object' && !Array.isArray(part)).toBe(true);
    }
    const sites = JSON.parse(
      readFileSync(join(ROOT, 'packages/tools/src/owner-call-sites.edition.json'), 'utf8'),
    ) as unknown;
    expect(sites && typeof sites === 'object' && !Array.isArray(sites)).toBe(true);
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
      EDITION_MANIFEST: { ...EMPTY, toolGroups: [group] },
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
      EDITION_MANIFEST: { ...EMPTY, skills: [skill], agents: [agent], workers: [worker] },
    }));
    const { MANIFEST_SKILLS, MANIFEST_AGENTS, MANIFEST_WORKERS } = await import('./manifest');
    expect(MANIFEST_SKILLS.at(-1)).toEqual(skill);
    expect(MANIFEST_AGENTS.at(-1)).toEqual(agent);
    expect(MANIFEST_WORKERS.at(-1)).toEqual(worker);
  });

  it("appends a sample edition's HTTP tool and Recall map after the base ones", async () => {
    vi.resetModules();
    const httpTool = {
      slug: 'sample_edition_lookup',
      name: 'Sample edition lookup',
      description: 'A sample edition HTTP tool for the slot test.',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
      handler: {
        kind: 'http' as const,
        method: 'GET' as const,
        url: 'https://api.example.invalid/lookup/{q}',
        query: { key: '{{secret:sample-edition/default}}' },
      },
    };
    const recallMap = {
      key: 'sample-edition-map',
      title: 'Sample edition map',
      enterWhen: 'A sample edition task starts.',
      entryBody: 'What the sample edition map is for.',
      prompt: { title: 'Sample prompt', useWhen: 'A sample task.', bodyMd: 'Do the sample task.' },
    };
    // An HTTP tool must sit in a tool group (manifest.test.ts). No base
    // group takes it, so the edition brings the group too.
    const group = {
      slug: 'sample-edition-http',
      name: 'Sample edition HTTP',
      description: 'The sample edition HTTP tool.',
      toolSlugs: [httpTool.slug],
    };
    vi.doMock('./edition', () => ({
      EDITION_MANIFEST: {
        ...EMPTY,
        toolGroups: [group],
        httpTools: [httpTool],
        recallMaps: [recallMap],
      },
    }));
    const m = await import('./manifest');
    expect(m.MANIFEST_HTTP_TOOLS.at(-1)).toEqual(httpTool);
    expect(m.MANIFEST_HTTP_TOOL_SLUGS.at(-1)).toBe(httpTool.slug);
    // Known to the drift guard, so the edition's group may hold it.
    expect(m.KNOWN_TOOL_SLUGS.has(httpTool.slug)).toBe(true);
    // No base group takes it: `location` holds base's own HTTP tools only.
    const holders = m.MANIFEST_TOOL_GROUPS.filter((g) => g.toolSlugs.includes(httpTool.slug));
    expect(holders.map((g) => g.slug)).toEqual([group.slug]);
    expect(m.MANIFEST_TOOL_GROUPS.find((g) => g.slug === 'location')!.toolSlugs).toEqual(
      BASE_LOCATION_TOOL_SLUGS,
    );
    expect(m.MANIFEST_RECALL_MAPS.at(-1)).toEqual(recallMap);
    // After the base ones: the base lists keep their entries and their order.
    expect(m.MANIFEST_HTTP_TOOLS.slice(0, -1).map((t) => t.slug)).toEqual(BASE_HTTP_TOOL_SLUGS);
    expect(m.MANIFEST_RECALL_MAPS.slice(0, -1).map((r) => r.key)).toEqual(
      BASE_RECALL_MAPS.map((r) => r.key),
    );
  });

  it("appends a sample edition's theme, and refuses one on a base theme's id", () => {
    const base = THEME_SEEDS[0]!;
    const sample = { ...base, id: 'sample-edition-theme', label: 'Sample edition theme' };
    expect(withEditionSeeds(THEME_SEEDS, [sample]).at(-1)).toEqual(sample);
    expect(() => withEditionSeeds(THEME_SEEDS, [base])).toThrow(/clashes with a base theme/);
  });
});
