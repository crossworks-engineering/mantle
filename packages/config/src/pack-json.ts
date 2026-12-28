/**
 * The settings pack's `pack.json` (docs/editions.md, "The settings pack"):
 * its shape, and its one reader. Two readers use it: the pack loader
 * (server/web/lib/system-manifest/pack.ts), which reads the whole pack, and
 * the edition switches (edition-switches.ts), which read only `features`.
 * One shape, so both agree on what a good pack.json is.
 *
 * Every process reads the switches from here (owner, 2026-12-15): a
 * pack.json that fails this check gives no switches; a fault in a manifest
 * list refuses the lists, the name and the logos, and leaves the switches.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const SEMVER = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const PACK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** A pack.json larger than this is a wrong file, not settings. */
export const PACK_JSON_MAX_BYTES = 2 * 1024 * 1024;

const text = (max: number) => z.string().trim().min(1).max(max);

export const PackJson = z.strictObject({
  id: z.string().regex(PACK_ID),
  name: text(80),
  version: z.string().regex(SEMVER),
  minVersion: z.string().regex(SEMVER),
  /** The product name where the box has no site name (the client's
   *  fallback; /api/appearance `productName`). */
  productName: text(40).optional(),
  shortName: text(20).optional(),
  /** No longer used: the menu names each shared workspace itself
   *  (docs/federation.md). Kept, so a pack that says it still loads. */
  sharedName: text(20).optional(),
  /** Not applied yet (docs/editions.md, "The settings pack"). */
  defaultTheme: z.string().regex(SLUG).optional(),
  /** The edition switches this pack sets (edition-switches.ts). A key no
   *  edition registers does nothing. */
  features: z.record(z.string().regex(SLUG), z.boolean()).optional(),
});
export type PackInfo = z.infer<typeof PackJson>;

let rootVersion: string | null = null;

/**
 * This image's version, from the root package.json (the one source, as
 * server/web/server/main.ts reads it). Not APP_VERSION: only the web process
 * sets that before it loads, and a Bun worker or the agent process reads
 * '0.0.0' there, which would turn every pack down as too new in those
 * processes only.
 *
 * This file must NOT import @mantle/client-types/version. That module reads
 * the build identity from the environment once, when it loads, and
 * @mantle/config loads before main.ts sets it: the import froze the version
 * at 0.0.0 with no SHA and no build time (v0.804.20 to v0.804.23).
 * server/web/server/build-identity.test.ts holds the order. When the file
 * does not read, the version is '0.0.0', as that module's own fallback is.
 */
export function imageVersion(): string {
  if (rootVersion) return rootVersion;
  let v: unknown;
  try {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../package.json');
    v = (JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }).version;
  } catch {
    /* the fallback below */
  }
  rootVersion = typeof v === 'string' && SEMVER.test(v.split('-')[0]!) ? v : '0.0.0';
  return rootVersion;
}

/** >0 when a is above b (x.y.z only). */
export function compareSemver(a: string, b: string): number {
  const pa = a.split('-')[0]!.split('.').map(Number);
  const pb = b.split('-')[0]!.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export type PackJsonRead =
  /** No folder, or a folder with no pack.json: no pack. */
  | { state: 'none' }
  /** `info` is null when pack.json failed (`fault` says why: `pack-json`
   *  for its shape or bytes, `too-new` for a minVersion above the image). */
  | {
      state: 'read';
      info: PackInfo | null;
      fault: 'pack-json' | 'too-new' | null;
      detail: string | null;
    };

/** Read and check `<dir>/pack.json` against this image's version. Never
 *  throws. A pack whose minVersion is above the image keeps its `info` (the
 *  box status names it), with the fault `too-new`. */
export function readPackJson(dir: string | undefined, imageVersion: string): PackJsonRead {
  if (!dir) return { state: 'none' };
  const file = path.join(dir, 'pack.json');
  try {
    if (!existsSync(file)) return { state: 'none' };
    if (statSync(file).size > PACK_JSON_MAX_BYTES) {
      return {
        state: 'read',
        info: null,
        fault: 'pack-json',
        detail: `pack.json is larger than ${PACK_JSON_MAX_BYTES} bytes`,
      };
    }
    const parsed = PackJson.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.length ? issue.path.join('.') : '(root)';
      return {
        state: 'read',
        info: null,
        fault: 'pack-json',
        detail: `pack.json ${where}: ${issue?.message ?? 'invalid'}`,
      };
    }
    const info = parsed.data;
    if (compareSemver(info.minVersion, imageVersion) > 0) {
      return {
        state: 'read',
        info,
        fault: 'too-new',
        detail: `the pack needs ${info.minVersion}, this image is ${imageVersion}`,
      };
    }
    return { state: 'read', info, fault: null, detail: null };
  } catch (err) {
    return {
      state: 'read',
      info: null,
      fault: 'pack-json',
      detail: `pack.json: ${String(err)}`,
    };
  }
}
