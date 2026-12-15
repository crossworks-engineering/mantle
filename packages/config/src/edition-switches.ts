/**
 * The edition switches (docs/editions.md, "Edition switches"): one on/off
 * per edition feature, the same answer in every process. An edition
 * registers each key once (EDITION_SWITCHES in edition.ts, with its
 * default). A switch closes the feature's routes, its tools and its menu
 * item together: the routes and tools ask `editionFeature(key)`, and
 * GET /api/shell sends `editionFeatures()` to the client.
 *
 * The order (owner, 2026-12-15), first answer wins:
 *   1. the box's .env: MANTLE_EDITION_FEATURES=bulletin=on,other=off
 *   2. the settings pack: `features` in pack.json (pack-json.ts)
 *   3. the edition's default (EDITION_SWITCHES)
 * A key the edition does not register is off, whatever 1 and 2 say: base
 * registers none, so a base box runs no edition feature.
 *
 * The pack is read once per process, at the first ask: a pack change
 * reaches a box by a restart, as the rest of the pack does.
 */
import { EDITION_SWITCHES } from './edition';
import { env } from './index';
import { parseFlag } from './parse';
import { imageVersion, readPackJson } from './pack-json';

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

let packCache: Readonly<Record<string, boolean>> | null = null;

/** The pack's switches: none unless pack.json passes its check. */
function packSwitches(): Readonly<Record<string, boolean>> {
  if (packCache) return packCache;
  const read = readPackJson(env('MANTLE_EDITION_PACK_DIR'), imageVersion());
  packCache = read.state === 'read' && read.fault === null ? (read.info?.features ?? {}) : {};
  return packCache;
}

/** Whether edition feature `key` is on for this box. */
export function editionFeature(key: string): boolean {
  // Own keys only: a name such as `constructor` is no switch.
  if (!Object.hasOwn(EDITION_SWITCHES, key)) return false;
  const spec = EDITION_SWITCHES[key]!;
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
  for (const key of Object.keys(EDITION_SWITCHES)) out[key] = editionFeature(key);
  return out;
}

/** Where switch `key` got its value, for box status and the docs. */
export function editionFeatureSource(key: string): 'env' | 'pack' | 'edition' | 'none' {
  if (!Object.hasOwn(EDITION_SWITCHES, key)) return 'none';
  if (envSwitches().has(key)) return 'env';
  if (Object.hasOwn(packSwitches(), key)) return 'pack';
  return 'edition';
}

/** Test seam: read the pack again at the next ask. */
export function __resetEditionSwitchesForTests(): void {
  packCache = null;
}
