/**
 * The `atlas` switch (base docs/editions.md, "Edition switches"): EE
 * registers it off, and its tools are in the edition's list only while it
 * is on. A test run may have it either way, so this test sets it each way
 * itself.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function editionTools(word: 'on' | 'off' | '') {
  vi.resetModules();
  vi.stubEnv('MANTLE_EDITION_FEATURES', word ? `atlas=${word}` : '');
  vi.stubEnv('MANTLE_EDITION_PACK_DIR', '');
  const { EDITION_TOOLS } = await import('../../edition');
  return EDITION_TOOLS.map((t) => t.slug).sort();
}

describe('the atlas switch', () => {
  it('is registered once, off by default', async () => {
    vi.resetModules();
    vi.stubEnv('MANTLE_EDITION_FEATURES', '');
    vi.stubEnv('MANTLE_EDITION_PACK_DIR', '');
    const { editionFeatures } = await import('@mantle/config');
    // Every EE switch is off by default.
    expect(editionFeatures()).toEqual({
      atlas: false,
      cad: false,
      'control-center': false,
      switchboard: false,
    });
  });

  it('holds the bulletin tools only while it is on', async () => {
    expect(await editionTools('on')).toEqual(['bulletin_read', 'bulletin_set']);
    expect(await editionTools('off')).toEqual([]);
    // No .env line and no pack: the default, off.
    expect(await editionTools('')).toEqual([]);
  });

  it('opens the board of a linked box, and names the Shared menu, only while it is on', async () => {
    for (const word of ['on', 'off'] as const) {
      await editionTools(word);
      const { isSharedReadTool } = await import('../../shared-read');
      const { sharedName } = await import('@mantle/config');
      expect(isSharedReadTool('page_get')).toBe(true);
      expect(isSharedReadTool('bulletin_read')).toBe(word === 'on');
      expect(isSharedReadTool('bulletin_set')).toBe(false);
      expect(sharedName()).toBe(word === 'on' ? 'Atlas' : null);
    }
  });
});
