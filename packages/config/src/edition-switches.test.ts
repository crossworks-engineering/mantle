/**
 * The edition switches (edition-switches.ts, docs/editions.md "Edition
 * switches"), with a public sample edition: the order is the box's .env,
 * then the pack's pack.json, then the edition's default, and a key the
 * edition does not register is off whatever the others say.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_VERSION } from '@mantle/client-types/version';

let dir: string;

function pack(features: Record<string, boolean> | undefined, extra: object = {}): void {
  writeFileSync(
    path.join(dir, 'pack.json'),
    JSON.stringify({
      id: 'sample',
      name: 'Sample pack',
      version: '0.1.0',
      minVersion: '0.0.1',
      ...(features ? { features } : {}),
      ...extra,
    }),
  );
}

async function load(switches: Record<string, { default: boolean; doc: string }>) {
  vi.resetModules();
  vi.doMock('./edition', () => ({ EDITION_FEATURE_DEFAULTS: {}, EDITION_SWITCHES: switches }));
  return import('./edition-switches');
}

const SAMPLE = {
  board: { default: false, doc: 'a sample board' },
  center: { default: true, doc: 'a sample center' },
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'edition-switches-'));
  vi.stubEnv('MANTLE_EDITION_PACK_DIR', dir);
  vi.stubEnv('MANTLE_EDITION_FEATURES', '');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.doUnmock('./edition');
  vi.resetModules();
});

describe('the edition switches', () => {
  it('are off for a key the edition does not register, and none with no edition', async () => {
    pack({ board: true });
    // Base's own stub (edition.ts) registers none; an edition build's stub
    // registers its own, so this test names the empty list itself.
    const { editionFeature, editionFeatures } = await load({});
    expect(editionFeature('board')).toBe(false);
    expect(editionFeatures()).toEqual({});
  });

  it("take the edition's default when nothing else says", async () => {
    const { editionFeatures } = await load(SAMPLE);
    expect(editionFeatures()).toEqual({ board: false, center: true });
  });

  it("take the pack's value over the edition's default", async () => {
    pack({ board: true, center: false });
    const { editionFeatures, editionFeatureSource } = await load(SAMPLE);
    expect(editionFeatures()).toEqual({ board: true, center: false });
    expect(editionFeatureSource('board')).toBe('pack');
  });

  it("take the box's .env over the pack", async () => {
    pack({ board: true });
    vi.stubEnv('MANTLE_EDITION_FEATURES', ' board = off , center=on, other=on');
    const { editionFeature, editionFeatureSource } = await load(SAMPLE);
    expect(editionFeature('board')).toBe(false);
    expect(editionFeatureSource('board')).toBe('env');
    expect(editionFeature('center')).toBe(true);
    // A key the edition does not register is off, whatever .env says.
    expect(editionFeature('other')).toBe(false);
    // A name every object has is no switch either.
    vi.stubEnv('MANTLE_EDITION_FEATURES', 'constructor=on,tostring=on');
    expect(editionFeature('constructor')).toBe(false);
    expect(editionFeature('toString')).toBe(false);
  });

  it('read a word that is neither on nor off as off, and say so', async () => {
    pack({ board: true });
    vi.stubEnv('MANTLE_EDITION_FEATURES', 'board=maybe');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { editionFeature } = await load(SAMPLE);
    expect(editionFeature('board')).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('still take a pack that says what the Bulletin was sold as (docs/bulletin.md)', async () => {
    pack({ atlas: true, board: true }, { sharedName: 'Atlas' });
    const { editionFeatures } = await load(SAMPLE);
    expect(editionFeatures()).toEqual({ board: true, center: true });
  });

  it('take nothing from a pack.json that fails its check', async () => {
    pack({ board: true }, { unknownField: 1 });
    const { editionFeature } = await load(SAMPLE);
    expect(editionFeature('board')).toBe(false);
  });

  it('take nothing from a pack whose minVersion is above the image', async () => {
    pack({ board: true }, { minVersion: '99999.0.0' });
    const { editionFeature } = await load(SAMPLE);
    expect(editionFeature('board')).toBe(false);
  });

  it('read the pack once per process', async () => {
    pack({ board: true });
    const { editionFeature, __resetEditionSwitchesForTests } = await load(SAMPLE);
    expect(editionFeature('board')).toBe(true);
    pack({ board: false });
    expect(editionFeature('board')).toBe(true);
    __resetEditionSwitchesForTests();
    expect(editionFeature('board')).toBe(false);
  });

  it('read no pack when the folder has no pack.json', async () => {
    const { readPackJson } = await import('./pack-json');
    expect(readPackJson(dir, APP_VERSION)).toEqual({ state: 'none' });
    expect(readPackJson(undefined, APP_VERSION)).toEqual({ state: 'none' });
  });
});
