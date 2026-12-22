/**
 * The edition switches (docs/editions.md, "Edition switches"): one on/off
 * per edition feature, the same answer in every process. An edition
 * registers each key once (EDITION_SWITCHES in edition.ts, with its
 * default). A switch closes the feature's routes, its tools and its menu
 * item together: the routes and tools ask `editionFeature(key)`, and
 * GET /api/shell sends `editionFeatures()` to the client.
 *
 * The order (owner, 2026-12-15), first answer wins:
 *   1. the box's .env: MANTLE_EDITION_FEATURES=atlas=on,other=off
 *   2. the settings pack: `features` in pack.json (pack-json.ts)
 *   3. the edition's default (EDITION_SWITCHES)
 * A key the edition does not register is off, whatever 1 and 2 say. The
 * Enterprise Edition registers its keys off (edition.ts), so a box runs an
 * EE feature only when its .env or pack turns it on.
 *
 * The pack is read once per process, at the first ask: a pack change
 * reaches a box by a restart, as the rest of the pack does.
 */
import { EDITION_SWITCHES, type EditionSwitch } from './edition';
import { env } from './index';
import { parseFlag } from './parse';
import { imageVersion, readPackJson, type PackInfo } from './pack-json';

/** `key=word,key=word` from MANTLE_EDITION_FEATURES, in the one flag
 *  dialect (parse.ts). A word that is neither on nor off reads as off, as a
 *  kill switch does, and the process says so once. */
function envSwitches(): ReadonlyMap<string, boolean> {
  const raw = env('MANTLE_EDITION_FEATURES') ?? '';
  const out = new Map<string, boolean>();
  for (const part of raw.split(',')) {
    const [k, w] = part.split('=').map((s) => s.trim().toLowerCase());
    if (!k || w === undefined) continue;
    out.set(k, parseFlag(w, false, `MANTLE_EDITION_FEATURES ${k}`, false));
  }
  return out;
}

/** The test seam's switches (below). On the global object, so a test
 *  that loads this module again (vi.resetModules) still has them. Only
 *  code can put a key here: no .env line and no pack reaches it. */
const TEST_SWITCHES = Symbol.for('mantle.test.editionSwitches');
function testSwitches(): Readonly<Record<string, EditionSwitch>> {
  return (globalThis as { [TEST_SWITCHES]?: Record<string, EditionSwitch> })[TEST_SWITCHES] ?? {};
}

/** The registered switches: the edition's, and in a test the seam's. */
function registered(key: string): EditionSwitch | undefined {
  if (Object.hasOwn(EDITION_SWITCHES, key)) return EDITION_SWITCHES[key];
  const test = testSwitches();
  return Object.hasOwn(test, key) ? test[key] : undefined;
}

let packCache: PackInfo | null | undefined;

/** The settings pack's pack.json: null unless it passes its check. */
function packInfo(): PackInfo | null {
  if (packCache !== undefined) return packCache;
  const read = readPackJson(env('MANTLE_EDITION_PACK_DIR'), imageVersion());
  packCache = read.state === 'read' && read.fault === null ? read.info : null;
  return packCache;
}

const packSwitches = (): Readonly<Record<string, boolean>> => packInfo()?.features ?? {};

/** What the Shared menu header is called: null is base's own word, Shared.
 *  With the `atlas` switch on, the pack's `sharedName`, else Atlas. */
export function sharedName(): string | null {
  return editionFeature('atlas') ? (packInfo()?.sharedName ?? 'Atlas') : null;
}

/** Whether edition feature `key` is on for this box. */
export function editionFeature(key: string): boolean {
  // Own keys only: a name such as `constructor` is no switch.
  const spec = registered(key);
  if (!spec) return false;
  const fromEnv = envSwitches().get(key);
  if (fromEnv !== undefined) return fromEnv;
  const pack = packSwitches();
  if (Object.hasOwn(pack, key)) return pack[key] === true;
  return spec.default;
}

/** Every switch the edition registers, on or off: GET /api/shell sends
 *  these (`features.edition`). Empty on a base box. */
export function editionFeatures(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const key of [...Object.keys(EDITION_SWITCHES), ...Object.keys(testSwitches())]) {
    out[key] = editionFeature(key);
  }
  return out;
}

/** Where switch `key` got its value, for box status and the docs. */
export function editionFeatureSource(key: string): 'env' | 'pack' | 'edition' | 'none' {
  if (!registered(key)) return 'none';
  if (envSwitches().has(key)) return 'env';
  if (Object.hasOwn(packSwitches(), key)) return 'pack';
  return 'edition';
}

/** Test seam: read the pack again at the next ask. */
export function __resetEditionSwitchesForTests(): void {
  packCache = undefined;
}

/** Test seam: register switches as an edition would, off by default, so a
 *  base test can run code that only an edition turns on. The test then
 *  says on with MANTLE_EDITION_FEATURES, as a real box does. Tests only. */
export function __registerEditionSwitchesForTests(...keys: string[]): void {
  const more: Record<string, EditionSwitch> = { ...testSwitches() };
  for (const key of keys) more[key] = { default: false, doc: 'a test switch' };
  (globalThis as { [TEST_SWITCHES]?: Record<string, EditionSwitch> })[TEST_SWITCHES] = more;
}
