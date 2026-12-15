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
import { FLAG_OFF_WORDS, FLAG_ON_WORDS } from './parse';
import { imageVersion, readPackJson } from './pack-json';

/** `key=word,key=word` from MANTLE_EDITION_FEATURES. A pair whose word is
 *  neither on nor off says nothing (the next source answers), and the
 *  process says so once. */
function envSwitches(): ReadonlyMap<string, boolean> {
  const raw = env('MANTLE_EDITION_FEATURES') ?? '';
  const out = new Map<string, boolean>();
  for (const part of raw.split(',')) {
    const [k, w] = part.split('=').map((s) => s.trim().toLowerCase());
    if (!k || w === undefined) continue;
    if ((FLAG_ON_WORDS as readonly string[]).includes(w)) out.set(k, true);
    else if ((FLAG_OFF_WORDS as readonly string[]).includes(w)) out.set(k, false);
    else warnOnce(`MANTLE_EDITION_FEATURES ${k}=${w}`);
  }
  return out;
}

const warned = new Set<string>();
function warnOnce(what: string): void {
  if (warned.has(what)) return;
  warned.add(what);
  console.warn(`[config] ${what}: not an on or off word, ignored`);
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
  const spec = EDITION_SWITCHES[key];
  if (!spec) return false;
  const fromEnv = envSwitches().get(key);
  if (fromEnv !== undefined) return fromEnv;
  const fromPack = packSwitches()[key];
  if (fromPack !== undefined) return fromPack;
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
  if (!EDITION_SWITCHES[key]) return 'none';
  if (envSwitches().has(key)) return 'env';
  if (packSwitches()[key] !== undefined) return 'pack';
  return 'edition';
}

/** Test seam: read the pack again at the next ask. */
export function __resetEditionSwitchesForTests(): void {
  packCache = null;
}
