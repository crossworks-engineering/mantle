/**
 * The edition slot for feature switches (edition.ts, docs/editions.md), with
 * a public sample edition: base gives no switch another default, an edition
 * default applies when `.env` says nothing, and `.env` still wins.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EDITION_FEATURE_DEFAULTS, EDITION_SWITCHES } from './edition';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock('./edition');
  vi.resetModules();
});

describe('the edition slot for feature switches', () => {
  it('is empty in base', () => {
    expect(EDITION_FEATURE_DEFAULTS).toEqual({});
  });

  it('registers each Enterprise feature off (EDITION_SWITCHES)', () => {
    const on = Object.fromEntries(Object.entries(EDITION_SWITCHES).map(([k, s]) => [k, s.default]));
    expect(on).toEqual({ cad: false, 'control-center': false, switchboard: false });
  });

  it("applies a sample edition's default, and the box's own .env line wins", async () => {
    vi.resetModules();
    vi.doMock('./edition', () => ({ EDITION_FEATURE_DEFAULTS: { runs: true } }));
    const { feature } = await import('./features');
    vi.stubEnv('MANTLE_RUNS', '');
    expect(feature('runs')).toBe(true);
    vi.stubEnv('MANTLE_RUNS', 'off');
    expect(feature('runs')).toBe(false);
  });
});
