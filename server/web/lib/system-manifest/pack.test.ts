/**
 * The settings pack (pack.ts, docs/editions.md "The settings pack"), with
 * the public sample pack in __fixtures__/sample-pack:
 *  - it reads whole: pack.json, every list, the prompts its entries name,
 *    the two logos;
 *  - the manifest appends each list after the base and edition entries, so
 *    every MANIFEST_* reader (seed, reconcile, config checker, integrity)
 *    gets it; pack.db.test.ts proves the seed and the reconcile write it;
 *  - a fault of any kind refuses the whole pack: the manifest is base, the
 *    codes are on the box status, the brand is none;
 *  - an empty folder, or none, is no pack.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { shapeBoxStatus } from '@mantle/tools';
import {
  editionPackStatus,
  NO_PACK,
  packBrand,
  packHash,
  packMarkVersions,
  packMarks,
  readEditionPack,
  reconcileKey,
  settleEditionPack,
  type EditionPackState,
  type ShippedNames,
} from './pack';
// Base's own lists, read before any test points the env at a pack.
import * as base from './manifest';

const SAMPLE = path.join(__dirname, '__fixtures__', 'sample-pack');
/** The first bytes of a WebP and a PNG file: the type comes from the bytes. */
const WEBP_BYTES = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);
const PNG_BYTES = Buffer.from('\x89PNG\r\n\x1a\n0000', 'binary');
const IMAGE = '0.803.21';

const SHIPPED: ShippedNames = {
  recallMapKeys: new Set(base.MANIFEST_RECALL_MAPS.map((m) => m.key)),
  skillSlugs: new Set(base.MANIFEST_SKILLS.map((s) => s.slug)),
  toolGroupSlugs: new Set(base.MANIFEST_TOOL_GROUPS.map((g) => g.slug)),
  agentSlugs: new Set(base.MANIFEST_AGENTS.map((a) => a.slug)),
  workerKinds: new Set(base.MANIFEST_WORKERS.map((w) => w.kind)),
  toolSlugs: base.KNOWN_TOOL_SLUGS,
};

const load = (dir: string | undefined, image = IMAGE): EditionPackState =>
  settleEditionPack(readEditionPack(dir, image), SHIPPED);

const temps: string[] = [];
/** A copy of the sample pack, changed by `edit` (paths from the pack root). */
function variant(edit: (file: (rel: string, body: unknown) => void, dir: string) => void): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'pack-'));
  temps.push(dir);
  cpSync(SAMPLE, dir, { recursive: true });
  edit((rel, body) => {
    writeFileSync(
      path.join(dir, rel),
      typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body, null, 2),
    );
  }, dir);
  return dir;
}
const packJson = (): Record<string, unknown> =>
  JSON.parse(readFileSync(path.join(SAMPLE, 'pack.json'), 'utf8')) as Record<string, unknown>;
const sampleJson = (rel: string): Record<string, unknown>[] =>
  JSON.parse(readFileSync(path.join(SAMPLE, rel), 'utf8')) as Record<string, unknown>[];

afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

afterEach(() => {
  delete process.env.MANTLE_EDITION_PACK_DIR;
  vi.resetModules();
});

describe('the sample pack', () => {
  it('loads whole', () => {
    const p = load(SAMPLE);
    expect(p.errors).toEqual([]);
    expect(p.state).toBe('loaded');
    expect(p.info).toMatchObject({ id: 'sample', version: '1.0.0', productName: 'Sample OS' });
    expect(p.counts).toEqual({
      skills: 1,
      toolGroups: 1,
      agents: 1,
      workers: 1,
      httpTools: 1,
      recallMaps: 1,
      pipelines: 0,
    });
    // The prompt files are read in place of their names.
    expect(p.lists.skills[0]!.instructions).toContain('sample pack lookup');
    expect(p.lists.skills[0]).not.toHaveProperty('instructionsFile');
    expect(p.lists.agents[0]!.systemPrompt).toContain('sample pack agent');
    expect(p.lists.agents[0]).not.toHaveProperty('systemPromptFile');
    expect(p.lists.recallMaps[0]!.prompt.bodyMd).toContain('step by step');
    expect(p.lists.recallMaps[0]!.prompt).not.toHaveProperty('bodyFile');
    expect(p.brand.logo?.type).toBe('image/svg+xml');
    expect(p.brand.logoDark?.version).toMatch(/^p[0-9a-f]{8}$/);
    expect(p.brand.logo?.version).not.toBe(p.brand.logoDark?.version);
  });

  it('reads a WebP or PNG logo by its bytes', () => {
    const p = load(
      variant((w, dir) => {
        rmSync(path.join(dir, 'brand', 'logo-light.svg'));
        rmSync(path.join(dir, 'brand', 'logo-dark.svg'));
        writeFileSync(path.join(dir, 'brand', 'logo-light.webp'), WEBP_BYTES);
        writeFileSync(path.join(dir, 'brand', 'logo-dark.png'), PNG_BYTES);
        w('brand/favicon.png', 'a favicon: not read');
      }),
    );
    expect(p.state).toBe('loaded');
    expect(p.brand.logo?.type).toBe('image/webp');
    expect(p.brand.logoDark?.type).toBe('image/png');
  });

  it('reaches every MANIFEST_* list after the base and edition entries', async () => {
    process.env.MANTLE_EDITION_PACK_DIR = SAMPLE;
    vi.resetModules();
    const m = await import('./manifest');
    expect(m.EDITION_PACK.state).toBe('loaded');
    const p = m.EDITION_PACK.lists;
    const lists = [
      [m.MANIFEST_SKILLS, base.MANIFEST_SKILLS, p.skills],
      [m.MANIFEST_TOOL_GROUPS, base.MANIFEST_TOOL_GROUPS, p.toolGroups],
      [m.MANIFEST_AGENTS, base.MANIFEST_AGENTS, p.agents],
      [m.MANIFEST_WORKERS, base.MANIFEST_WORKERS, p.workers],
      [m.MANIFEST_HTTP_TOOLS, base.MANIFEST_HTTP_TOOLS, p.httpTools],
      [m.MANIFEST_RECALL_MAPS, base.MANIFEST_RECALL_MAPS, p.recallMaps],
    ] as const;
    for (const [all, shipped, pack] of lists) {
      expect(pack.length).toBe(1);
      expect(all).toEqual([...shipped, ...pack]);
    }
    // Known to the drift guard and the derived sets, as a base entry is.
    expect(m.KNOWN_TOOL_SLUGS.has('sample_pack_lookup')).toBe(true);
    expect(m.MANIFEST_HTTP_TOOL_SLUGS.at(-1)).toBe('sample_pack_lookup');
    expect(m.KNOWN_TOOL_GROUP_SLUGS.has('sample-pack-lookup')).toBe(true);
    expect(m.MANIFEST_SKILL_SLUGS.has('sample-pack-skill')).toBe(true);
    expect(m.SYSTEM_MANIFEST.agents.at(-1)!.slug).toBe('sample-pack-agent');
    // The persona is base's: a pack agent cannot be one.
    expect(m.PERSONA_SLUG).toBe(base.PERSONA_SLUG);
  });

  it('keeps the drift rules a base entry keeps', async () => {
    process.env.MANTLE_EDITION_PACK_DIR = SAMPLE;
    vi.resetModules();
    const m = await import('./manifest');
    for (const g of m.MANIFEST_TOOL_GROUPS) {
      for (const t of g.toolSlugs) expect(m.KNOWN_TOOL_SLUGS.has(t), `${g.slug}: ${t}`).toBe(true);
    }
    for (const a of m.MANIFEST_AGENTS) {
      for (const g of a.toolGroupSlugs ?? []) expect(m.KNOWN_TOOL_GROUP_SLUGS.has(g)).toBe(true);
      for (const s of a.skillSlugs) expect(m.MANIFEST_SKILL_SLUGS.has(s)).toBe(true);
    }
    const slugs = m.MANIFEST_AGENTS.map((a) => a.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });
});

describe('no pack', () => {
  it('is none with no folder, an empty folder, or a folder with no pack.json', () => {
    expect(load(undefined)).toEqual(NO_PACK);
    expect(load(path.join(tmpdir(), 'no-such-pack-folder'))).toEqual(NO_PACK);
    const empty = mkdtempSync(path.join(tmpdir(), 'pack-empty-'));
    temps.push(empty);
    expect(load(empty)).toEqual(NO_PACK);
  });

  it('leaves the manifest as base ships it', async () => {
    const m = await import('./manifest');
    expect(m.EDITION_PACK.state).toBe('none');
    expect(m.MANIFEST_AGENTS).toEqual(base.MANIFEST_AGENTS);
  });
});

describe('a bad pack is refused whole', () => {
  const refused = (dir: string, code: string, image = IMAGE) => {
    const p = load(dir, image);
    expect(p.state).toBe('refused');
    expect(p.errors).toContain(code);
    // Nothing of it is used.
    expect(p.lists).toEqual(NO_PACK.lists);
    expect(p.counts).toEqual(NO_PACK.counts);
    expect(p.brand).toEqual({ logo: null, logoDark: null, marks: {} });
    expect(p.messages.length).toBeGreaterThan(0);
    return p;
  };

  it('when its minVersion is above the image', () => {
    const p = refused(
      variant((w) => w('pack.json', { ...packJson(), minVersion: '9.0.0' })),
      'too-new',
    );
    // The pack is named in the status even so.
    expect(editionPackStatus(p)).toMatchObject({ id: 'sample', errors: ['too-new'] });
  });

  it('when pack.json is not JSON, or misses a field', () => {
    refused(
      variant((w) => w('pack.json', '{ not json')),
      'pack-json',
    );
    refused(
      variant((w) => w('pack.json', { id: 'sample', name: 'x', version: '1.0.0' })),
      'pack-json',
    );
  });

  it('when a manifest file is not a list, or not JSON', () => {
    refused(
      variant((w) => w('manifest/heartbeats.json', [])),
      'manifest-file',
    );
    refused(
      variant((w) => w('manifest/skills.json', { slug: 'x' })),
      'manifest-file',
    );
  });

  it('when an entry has the wrong shape (an unknown field, a persona)', () => {
    const agents = sampleJson('manifest/agents.json');
    refused(
      variant((w) => w('manifest/agents.json', [{ ...agents[0], isPersona: true }])),
      'shape',
    );
    const skills = sampleJson('manifest/skills.json');
    refused(
      variant((w) => w('manifest/skills.json', [{ ...skills[0], instructions: 'both' }])),
      'shape',
    );
  });

  it('when a prompt file is missing', () => {
    refused(
      variant((_w, dir) => rmSync(path.join(dir, 'prompts', 'sample-agent.md'))),
      'prompt',
    );
  });

  it('when a logo has active content, or is not an image', () => {
    refused(
      variant((w) =>
        w(
          'brand/logo-light.svg',
          '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        ),
      ),
      'brand',
    );
    refused(
      variant((w) => w('brand/logo-dark.png', 'not a png')),
      'brand',
    );
  });

  it('when it holds two logos of one variant', () => {
    refused(
      variant((w) => w('brand/logo-light.webp', WEBP_BYTES)),
      'brand',
    );
  });

  it('when an entry is on a base slug or key', () => {
    const skills = sampleJson('manifest/skills.json');
    const baseSkill = base.MANIFEST_SKILLS[0]!.slug;
    refused(
      variant((w) => w('manifest/skills.json', [...skills, { ...skills[0], slug: baseSkill }])),
      'clash',
    );
    const maps = sampleJson('manifest/recallMaps.json');
    refused(
      variant((w) => w('manifest/recallMaps.json', [{ ...maps[0], key: 'file-databases' }])),
      'clash',
    );
    // A base worker's kind: a pack adds a worker, it never replaces one.
    const workers = sampleJson('manifest/workers.json');
    refused(
      variant((w) => w('manifest/workers.json', [{ ...workers[0], kind: 'extractor' }])),
      'clash',
    );
    // An HTTP tool on a builtin's name.
    const http = sampleJson('manifest/httpTools.json');
    refused(
      variant((w) => {
        w('manifest/httpTools.json', [{ ...http[0], slug: 'calculate' }]);
        w('manifest/toolGroups.json', []);
        w('manifest/agents.json', []);
      }),
      'clash',
    );
  });

  it('when two pack entries share a name', () => {
    const skills = sampleJson('manifest/skills.json');
    refused(
      variant((w) => w('manifest/skills.json', [skills[0], skills[0]])),
      'duplicate',
    );
  });

  it('when an entry names what no list holds', () => {
    const agents = sampleJson('manifest/agents.json');
    refused(
      variant((w) =>
        w('manifest/agents.json', [{ ...agents[0], toolGroupSlugs: ['no-such-group'] }]),
      ),
      'unknown-ref',
    );
    const groups = sampleJson('manifest/toolGroups.json');
    refused(
      variant((w) =>
        w('manifest/toolGroups.json', [{ ...groups[0], toolSlugs: ['no_such_tool'] }]),
      ),
      'unknown-ref',
    );
    // An HTTP tool no group of the pack holds.
    refused(
      variant((w) => {
        w('manifest/toolGroups.json', []);
        w('manifest/agents.json', []);
      }),
      'unknown-ref',
    );
  });

  it('and the manifest is base, the status says why', async () => {
    process.env.MANTLE_EDITION_PACK_DIR = variant((w) =>
      w('manifest/skills.json', [{ slug: base.MANIFEST_SKILLS[0]!.slug }]),
    );
    vi.resetModules();
    const m = await import('./manifest');
    expect(m.EDITION_PACK.state).toBe('refused');
    expect(m.MANIFEST_SKILLS).toEqual(base.MANIFEST_SKILLS);
    expect(m.MANIFEST_AGENTS).toEqual(base.MANIFEST_AGENTS);
    expect(editionPackStatus(m.EDITION_PACK)).toMatchObject({
      state: 'refused',
      id: 'sample',
      version: '1.0.0',
    });
    expect(m.EDITION_PACK.errors).toContain('shape');
  });
});

describe('the box status and the brand', () => {
  it('shows the pack, and box_status keeps only its fixed words', () => {
    const status = editionPackStatus(load(SAMPLE));
    expect(status).toEqual({
      state: 'loaded',
      id: 'sample',
      version: '1.0.0',
      counts: {
        skills: 1,
        toolGroups: 1,
        agents: 1,
        workers: 1,
        httpTools: 1,
        recallMaps: 1,
        pipelines: 0,
      },
      errors: [],
      hash: expect.stringMatching(/^[0-9a-f]{12}$/),
    });
    const shaped = shapeBoxStatus({ schema: 1, editionPack: status });
    expect(shaped?.editionPack).toEqual(status);
    // A peer's free text does not pass.
    const odd = shapeBoxStatus({
      schema: 1,
      editionPack: { ...status, id: 'Some Name!', errors: ['clash', 'a free sentence'] },
    });
    expect(odd?.editionPack).toMatchObject({ id: null, errors: ['clash'] });
    // A hash of another shape does not pass either.
    expect(
      shapeBoxStatus({ schema: 1, editionPack: { ...status, hash: 'not a hash' } })?.editionPack
        ?.hash,
    ).toBeNull();
    expect(shapeBoxStatus({ schema: 1 })?.editionPack).toBeNull();
  });

  it('gives the product name, and the logos only where the box has none', () => {
    const p = load(SAMPLE);
    const none = packBrand(p, false);
    expect(none.productName).toBe('Sample OS');
    expect(none.logo).toBe(p.brand.logo);
    expect(none.logoDark).toBe(p.brand.logoDark);
    // An upload of either variant: no pack logo is mixed in.
    const own = packBrand(p, true);
    expect(own).toEqual({ productName: 'Sample OS', logo: null, logoDark: null });
    // A refused pack gives nothing.
    expect(
      packBrand(
        load(variant((w) => w('pack.json', { ...packJson(), minVersion: '9.0.0' }))),
        false,
      ),
    ).toEqual({
      productName: null,
      logo: null,
      logoDark: null,
    });
  });
});

describe('the product marks', () => {
  it('reads each mark of the sample pack, apart from its logos', () => {
    const p = load(SAMPLE);
    expect(Object.keys(packMarks(p)).sort()).toEqual(['dark', 'icon', 'light', 'square']);
    const versions = packMarkVersions(p)!;
    for (const v of Object.values(versions)) expect(v).toMatch(/^p[0-9a-f]{8}$/);
    expect(versions.light).not.toBe(p.brand.logo!.version);
  });

  it('gives none with no pack, a refused pack, or a pack with no marks', () => {
    expect(packMarkVersions(NO_PACK)).toBeNull();
    const old = variant((w) => w('pack.json', { ...packJson(), minVersion: '9.0.0' }));
    expect(packMarkVersions(load(old))).toBeNull();
    const bare = variant((_w, dir) => {
      for (const n of ['product-light', 'product-dark', 'product-square', 'icon'])
        rmSync(path.join(dir, 'brand', `${n}.svg`));
    });
    expect(load(bare).state).toBe('loaded');
    expect(packMarkVersions(load(bare))).toBeNull();
  });

  it('checks a mark as it checks a logo, and leaves other names unread', () => {
    const active = variant((w) =>
      w('brand/product-square.svg', '<svg><script>alert(1)</script></svg>'),
    );
    expect(load(active)).toMatchObject({ state: 'refused', errors: ['brand'] });
    const two = variant((w) => w('brand/icon.png', PNG_BYTES));
    expect(load(two)).toMatchObject({ state: 'refused', errors: ['brand'] });
    const other = variant((w) => w('brand/product-banner.svg', 'not an image'));
    expect(load(other).state).toBe('loaded');
  });
});

describe('the pack hash and the reconcile key', () => {
  it('hashes what the box reads, and nothing else', () => {
    const h = packHash(SAMPLE);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(load(SAMPLE).hash).toBe(h);
    // A README is not read by a box: the same hash.
    expect(packHash(variant((w) => w('README.md', 'notes')))).toBe(h);
    // A changed prompt, or a new logo, is a new hash.
    expect(packHash(variant((w) => w('prompts/sample-agent.md', 'Another text.')))).not.toBe(h);
    expect(packHash(variant((w) => w('pack.json', { ...packJson(), version: '1.0.1' })))).not.toBe(
      h,
    );
  });

  it('keys on the image alone with no pack, or a refused one', () => {
    expect(reconcileKey('0.804.20', NO_PACK)).toBe('0.804.20');
    const refused = load(variant((w) => w('pack.json', { ...packJson(), minVersion: '9.0.0' })));
    expect(refused.state).toBe('refused');
    expect(reconcileKey('0.804.20', refused)).toBe('0.804.20');
  });

  it('adds the pack id, version and hash with a loaded pack, so a change reconciles', () => {
    const p = load(SAMPLE);
    expect(reconcileKey('0.804.20', p)).toBe(`0.804.20+sample@1.0.0.${p.hash!.slice(0, 12)}`);
    const changed = load(variant((w) => w('prompts/sample-agent.md', 'Another text.')));
    expect(reconcileKey('0.804.20', changed)).not.toBe(reconcileKey('0.804.20', p));
  });
});
