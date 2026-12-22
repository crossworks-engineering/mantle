/**
 * The settings pack (docs/editions.md, "The settings pack"): a customer's
 * settings, read from a folder on the box at boot. No code: manifest
 * entries in the shapes of the edition slot (edition.ts), the prompts they
 * name, a product name and logos.
 *
 *   <MANTLE_EDITION_PACK_DIR>/
 *     pack.json            id, name, version, minVersion, productName, ...
 *     manifest/<list>.json one JSON array per list: skills, toolGroups,
 *                          agents, workers, httpTools, recallMaps, pipelines
 *     prompts/<name>.md    the texts an entry names (`instructionsFile`,
 *                          `systemPromptFile`, `prompt.bodyFile`)
 *     brand/logo-light.*   brand/logo-dark.*  (svg, png, jpg or webp)
 *     brand/product-<mark>.*  brand/icon.*   the product's own marks (PACK_MARKS)
 *
 * manifest.ts appends the lists after the base and edition entries, so the
 * seed, the boot reconcile, the config checker and the integrity check treat
 * them as manifest entries.
 *
 * One rule: a pack loads whole or not at all. Any fault (a file that does
 * not parse, an entry of the wrong shape, a missing prompt, a slug or key a
 * base or edition entry holds, a name no list knows, a `minVersion` above
 * this image) refuses the whole pack: one log line, its codes on the box
 * status (box_status), and the box runs as if there were no pack. A folder
 * with no pack.json (compose makes an empty one) is no pack.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { env, imageVersion as thisImageVersion, readPackJson, type PackInfo } from '@mantle/config';
import { aiWorkerKind } from '@mantle/db';
import {
  EDITION_PACK_ERROR_CODES,
  EDITION_PACK_LISTS,
  type EditionPackErrorCode,
  type EditionPackStatus,
  type PipelinePackage,
} from '@mantle/client-types';
import { log } from '@mantle/tracing';
import { errorMessage } from '@mantle/std';
import { LOGO_MAX_BYTES, SVG_ACTIVE_RE, sniffType } from '../logo-validation';
import type {
  ManifestAgent,
  ManifestHttpTool,
  ManifestRecallMap,
  ManifestSkill,
  ManifestToolGroup,
  ManifestWorker,
} from './manifest';

// ── Shapes ───────────────────────────────────────────────────────────────────

/** The lists a pack may hold: the edition slot's lists. */
export const PACK_LISTS = EDITION_PACK_LISTS;
export type PackListName = (typeof PACK_LISTS)[number];

export type PackLists = {
  skills: ManifestSkill[];
  toolGroups: ManifestToolGroup[];
  agents: ManifestAgent[];
  workers: ManifestWorker[];
  httpTools: ManifestHttpTool[];
  recallMaps: ManifestRecallMap[];
  pipelines: PipelinePackage[];
};

/** Why a pack was refused: fixed words, the only text the box status
 *  carries (the detail goes to the log). */
export const PACK_ERROR_CODES = EDITION_PACK_ERROR_CODES;
export type PackErrorCode = EditionPackErrorCode;

const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOOL_SLUG = /^[a-z][a-z0-9_]{1,63}$/;
const PROMPT_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.md$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** Size caps: a pack is settings, so these are wide; they stop a wrong
 *  file (a dump, a video) from being read into every process. */
const JSON_MAX_BYTES = 2 * 1024 * 1024;
const PROMPT_MAX_BYTES = 256 * 1024;

const text = (max: number) => z.string().trim().min(1).max(max);
const record = z.record(z.string(), z.unknown());

/** pack.json's shape and reader live in @mantle/config (pack-json.ts): the
 *  edition switches read the same file in every process. */
export type { PackInfo };

const promptFile = z.string().regex(PROMPT_FILE);

const Skill = z
  .strictObject({
    slug: z.string().regex(SLUG),
    name: text(80),
    description: text(500),
    defaultState: record.optional(),
    instructions: text(PROMPT_MAX_BYTES).optional(),
    instructionsFile: promptFile.optional(),
  })
  .refine((s) => (s.instructions === undefined) !== (s.instructionsFile === undefined), {
    message: 'give instructions or instructionsFile, one of them',
  });

const ToolGroup = z.strictObject({
  slug: z.string().regex(SLUG),
  name: text(80),
  description: text(500),
  toolSlugs: z.array(z.string().regex(/^[a-z][a-z0-9_.-]{1,99}$/)).min(1),
});

const HttpTool = z.strictObject({
  slug: z.string().regex(TOOL_SLUG),
  name: text(80),
  description: text(1000),
  inputSchema: record,
  handler: z.strictObject({
    kind: z.literal('http'),
    url: z.string().regex(/^https:\/\/\S+$/),
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    query: z.record(z.string(), z.string()).optional(),
    body: z.string().optional(),
  }),
  requiresConfirm: z.boolean().optional(),
});

const Agent = z
  .strictObject({
    slug: z.string().regex(SLUG),
    name: text(80),
    description: text(500),
    role: z.enum(['responder', 'custom', 'worker']),
    model: text(200),
    systemPrompt: text(PROMPT_MAX_BYTES).optional(),
    systemPromptFile: promptFile.optional(),
    retiredPromptSha256: z.array(z.string().regex(SHA256)).optional(),
    skillSlugs: z.array(z.string().regex(SLUG)),
    toolGroupSlugs: z.array(z.string().regex(SLUG)).optional(),
    isDelegate: z.boolean().optional(),
    params: z.strictObject({
      temperature: z.number().min(0).max(2),
      max_tokens: z.number().int().positive().optional(),
      tool_loading: z.enum(['full', 'deferred', 'map']).optional(),
    }),
    memoryConfig: record.optional(),
    priority: z.number().int(),
  })
  .refine((a) => !(a.systemPrompt !== undefined && a.systemPromptFile !== undefined), {
    message: 'give systemPrompt or systemPromptFile, not both',
  });

const Worker = z.strictObject({
  kind: z.enum(aiWorkerKind.enumValues),
  name: text(80),
  required: z.boolean(),
  provider: text(80),
  model: text(200),
  params: record.optional(),
  altKeyService: text(80).optional(),
  altProvider: text(80).optional(),
  altModel: text(200).optional(),
  altParams: record.optional(),
  enabled: z.boolean().optional(),
});

const RecallMap = z.strictObject({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  title: text(120),
  enterWhen: text(1000),
  entryBody: text(1000),
  prompt: z
    .strictObject({
      title: text(120),
      useWhen: text(1000),
      bodyMd: text(PROMPT_MAX_BYTES).optional(),
      bodyFile: promptFile.optional(),
    })
    .refine((p) => (p.bodyMd === undefined) !== (p.bodyFile === undefined), {
      message: 'give bodyMd or bodyFile, one of them',
    }),
});

const Pipeline = z.strictObject({
  files: z
    .record(z.string(), z.union([z.string(), z.strictObject({ base64: z.string() })]))
    .refine((f) => Object.keys(f).length > 0, { message: 'a package holds files' }),
});

const LIST_SHAPES: Record<PackListName, z.ZodType> = {
  skills: Skill,
  toolGroups: ToolGroup,
  agents: Agent,
  workers: Worker,
  httpTools: HttpTool,
  recallMaps: RecallMap,
  pipelines: Pipeline,
};

// ── The state ────────────────────────────────────────────────────────────────

export type PackLogo = { type: string; bytes: Buffer; version: string };

/**
 * The product's own marks a pack may bring: `brand/product-<mark>.<ext>`, the
 * wordmark for light and for dark mode and the square one of the update
 * notice (and its dark variant), and `brand/icon.<ext>`, the small icon. They stand where the
 * MantleOS marks show. The box's own logo is another thing (`logo-*`).
 */
export const PACK_MARKS = ['light', 'dark', 'square', 'square-dark', 'icon'] as const;
export type PackMark = (typeof PACK_MARKS)[number];
export type PackMarks = Partial<Record<PackMark, PackLogo>>;

export type EditionPackState = {
  /** `none`: no pack.json. `loaded`: in use. `refused`: a fault, not in use. */
  state: 'none' | 'loaded' | 'refused';
  /** pack.json as read (null when there is none, or it did not parse). */
  info: PackInfo | null;
  /** Entries per list in use (all 0 unless loaded). */
  counts: Record<PackListName, number>;
  /** Why it was refused: fixed codes, each once. */
  errors: PackErrorCode[];
  /** The detail, for the log line only. */
  messages: string[];
  /** The lists in use (empty unless loaded). */
  lists: PackLists;
  /** The logos in use (null unless loaded and given). */
  brand: { logo: PackLogo | null; logoDark: PackLogo | null; marks: PackMarks };
  /** sha256 (hex) of every file the box reads from the pack, by path:
   *  pack.json, manifest/, prompts/, brand/. Null when there is no pack.
   *  The boot reconcile keys on it (reconcileKey), so a changed pack is
   *  seeded at a restart. */
  hash: string | null;
};

const emptyLists = (): PackLists => ({
  skills: [],
  toolGroups: [],
  agents: [],
  workers: [],
  httpTools: [],
  recallMaps: [],
  pipelines: [],
});

const counts = (l: PackLists): Record<PackListName, number> =>
  Object.fromEntries(PACK_LISTS.map((k) => [k, l[k].length])) as Record<PackListName, number>;

export const NO_PACK: EditionPackState = {
  state: 'none',
  info: null,
  counts: counts(emptyLists()),
  errors: [],
  messages: [],
  hash: null,
  lists: emptyLists(),
  brand: { logo: null, logoDark: null, marks: {} },
};

export class Faults {
  readonly codes = new Set<PackErrorCode>();
  readonly messages: string[] = [];
  add(code: PackErrorCode, message: string): void {
    this.codes.add(code);
    this.messages.push(`${code}: ${message}`);
  }
  get any(): boolean {
    return this.codes.size > 0;
  }
}

function zodWhere(err: z.ZodError): string {
  const first = err.issues[0];
  if (!first) return 'not the right shape';
  const at = first.path.length ? first.path.join('.') : 'the entry';
  return `${at}: ${first.message}`;
}

/** A file's text, or null with a fault (too big, not readable). */
function readText(file: string, max: number, code: PackErrorCode, f: Faults): string | null {
  try {
    if (statSync(file).size > max) {
      f.add(code, `${file} is larger than ${max} bytes`);
      return null;
    }
    return readFileSync(file, 'utf8');
  } catch (err) {
    f.add(code, `${file}: ${errorMessage(err)}`);
    return null;
  }
}

/** The visible names in a folder (dotfiles left out), or [] if there is none. */
function listDir(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => !n.startsWith('.'));
}

/** What a file in brand/ is, by its name: a box logo, a product mark, or
 *  null (not read). */
function brandSlot(
  name: string,
): { kind: 'logo'; variant: 'light' | 'dark' } | { kind: 'mark'; mark: PackMark } | null {
  const stem = name.match(/^([a-z-]+)\.(?:svg|png|jpe?g|webp)$/)?.[1];
  if (stem === 'logo-light' || stem === 'logo-dark') {
    return { kind: 'logo', variant: stem === 'logo-light' ? 'light' : 'dark' };
  }
  const mark = PACK_MARKS.find((k) => stem === (k === 'icon' ? 'icon' : `product-${k}`));
  return mark ? { kind: 'mark', mark } : null;
}

/** The folders of a pack the box reads (README and the rest are not). */
const PACK_DIRS = ['manifest', 'prompts', 'brand'] as const;

/**
 * sha256 (hex) of the files the box reads: pack.json and each file of
 * manifest/, prompts/ and brand/, by relative path, in path order. Any
 * change to what the box reads changes it; a README does not. Null when it
 * cannot be read (the reader names the fault).
 */
export function packHash(dir: string): string | null {
  try {
    const files = [
      'pack.json',
      ...PACK_DIRS.flatMap((d) =>
        listDir(path.join(dir, d))
          .filter((n) => statSync(path.join(dir, d, n)).isFile())
          .map((n) => `${d}/${n}`),
      ),
    ].sort();
    const h = createHash('sha256');
    for (const rel of files) {
      const bytes = readFileSync(path.join(dir, rel));
      h.update(`${rel}\0${bytes.length}\0`);
      h.update(bytes);
    }
    return h.digest('hex');
  } catch {
    return null;
  }
}

/**
 * The boot reconcile's key (reconcile.ts): this image's version, and with a
 * loaded pack its id, version and the first 12 hex of its hash. The
 * reconcile runs once per key, so a changed pack is seeded at a restart
 * (owner, 2026-12-15), and a box with no pack keys as before.
 */
export function reconcileKey(appVersion: string, p: EditionPackState): string {
  if (p.state !== 'loaded' || !p.info) return appVersion;
  return `${appVersion}+${p.info.id}@${p.info.version}.${(p.hash ?? 'nohash').slice(0, 12)}`;
}

// ── Read: the folder, shape only ─────────────────────────────────────────────

/** What a folder holds, its shape checked; the names are checked against
 *  the manifest by settleEditionPack. */
export type PackRead =
  | { state: 'none' }
  | {
      state: 'read';
      info: PackInfo | null;
      lists: PackLists;
      brand: EditionPackState['brand'];
      faults: Faults;
      hash: string | null;
    };

/**
 * Read a pack folder: pack.json, each manifest list, the prompts the
 * entries name, the logos. Shapes only. `imageVersion` is this image's
 * version, for `minVersion`. Never throws.
 */
export function readEditionPack(dir: string | undefined, imageVersion: string): PackRead {
  if (!dir) return { state: 'none' };
  const packFile = path.join(dir, 'pack.json');
  try {
    if (!existsSync(packFile)) return { state: 'none' };
  } catch {
    return { state: 'none' };
  }
  const f = new Faults();
  const lists = emptyLists();
  const brand: EditionPackState['brand'] = { logo: null, logoDark: null, marks: {} };
  const json = readPackJson(dir, imageVersion);
  const info: PackInfo | null = json.state === 'read' ? json.info : null;
  if (json.state === 'read' && json.fault) f.add(json.fault, json.detail ?? json.fault);

  try {
    const manifestDir = path.join(dir, 'manifest');
    for (const name of listDir(manifestDir)) {
      const list = name.replace(/\.json$/, '') as PackListName;
      if (!name.endsWith('.json') || !PACK_LISTS.includes(list)) {
        f.add('manifest-file', `manifest/${name} is not one of ${PACK_LISTS.join(', ')} (.json)`);
        continue;
      }
      const raw = readText(path.join(manifestDir, name), JSON_MAX_BYTES, 'manifest-file', f);
      if (raw === null) continue;
      let entries: unknown;
      try {
        entries = JSON.parse(raw);
      } catch (err) {
        f.add('manifest-file', `manifest/${name}: ${errorMessage(err)}`);
        continue;
      }
      if (!Array.isArray(entries)) {
        f.add('manifest-file', `manifest/${name} is not a JSON array`);
        continue;
      }
      entries.forEach((entry, i) => {
        const parsed = LIST_SHAPES[list].safeParse(entry);
        if (!parsed.success) f.add('shape', `manifest/${name}[${i}] ${zodWhere(parsed.error)}`);
        else (lists[list] as unknown[]).push(parsed.data);
      });
    }

    // The prompts the entries name, put in place of the file names.
    const promptsDir = path.join(dir, 'prompts');
    const prompt = (file: string, who: string): string => {
      const body = readText(path.join(promptsDir, file), PROMPT_MAX_BYTES, 'prompt', f);
      if (body !== null && !body.trim()) f.add('prompt', `prompts/${file} (${who}) is empty`);
      return body ?? '';
    };
    lists.skills = lists.skills.map((s) => {
      const { instructionsFile, ...rest } = s as ManifestSkill & { instructionsFile?: string };
      return instructionsFile
        ? { ...rest, instructions: prompt(instructionsFile, `skill ${s.slug}`) }
        : rest;
    });
    lists.agents = lists.agents.map((a) => {
      const { systemPromptFile, ...rest } = a as ManifestAgent & { systemPromptFile?: string };
      return systemPromptFile
        ? { ...rest, systemPrompt: prompt(systemPromptFile, `agent ${a.slug}`) }
        : rest;
    });
    lists.recallMaps = lists.recallMaps.map((m) => {
      const { bodyFile, ...p } = m.prompt as ManifestRecallMap['prompt'] & { bodyFile?: string };
      return bodyFile
        ? { ...m, prompt: { ...p, bodyMd: prompt(bodyFile, `recall map ${m.key}`) } }
        : { ...m, prompt: p };
    });

    // The logos and the product marks: the upload's own checks
    // (logo-validation.ts).
    const brandDir = path.join(dir, 'brand');
    for (const name of listDir(brandDir)) {
      const slot = brandSlot(name);
      if (!slot) continue; // any other file is not read
      const taken =
        slot.kind === 'mark'
          ? brand.marks[slot.mark]
          : slot.variant === 'light'
            ? brand.logo
            : brand.logoDark;
      if (taken) {
        const what = slot.kind === 'mark' ? `${slot.mark} product marks` : `${slot.variant} logos`;
        f.add('brand', `brand/ holds two ${what}`);
        continue;
      }
      const file = path.join(brandDir, name);
      if (statSync(file).size > LOGO_MAX_BYTES) {
        f.add('brand', `brand/${name} is larger than ${LOGO_MAX_BYTES} bytes`);
        continue;
      }
      const bytes = readFileSync(file);
      const type = sniffType(bytes);
      if (!type) {
        f.add('brand', `brand/${name} is not an SVG, PNG, JPEG or WebP image`);
        continue;
      }
      if (type === 'image/svg+xml' && SVG_ACTIVE_RE.test(bytes.toString('utf8'))) {
        f.add('brand', `brand/${name} has active content`);
        continue;
      }
      const logo = {
        type,
        bytes,
        version: `p${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}`,
      };
      if (slot.kind === 'mark') brand.marks[slot.mark] = logo;
      else if (slot.variant === 'light') brand.logo = logo;
      else brand.logoDark = logo;
    }
  } catch (err) {
    f.add('read', errorMessage(err));
  }
  return { state: 'read', info, lists, brand, faults: f, hash: packHash(dir) };
}

// ── Settle: the names, against the manifest ──────────────────────────────────

/** The names the base and edition entries hold (manifest.ts gives them). */
export type ShippedNames = {
  recallMapKeys: ReadonlySet<string>;
  skillSlugs: ReadonlySet<string>;
  toolGroupSlugs: ReadonlySet<string>;
  agentSlugs: ReadonlySet<string>;
  workerKinds: ReadonlySet<string>;
  /** Every tool a group may hold: builtins, control and edition tools, the
   *  runtime externals, the shipped HTTP tools. */
  toolSlugs: ReadonlySet<string>;
};

/**
 * Check a read pack against the shipped names: no pack entry on a name a
 * base or edition entry holds, no two pack entries on one name, and every
 * name an entry uses known. Any fault refuses the whole pack. Pure.
 */
export function settleEditionPack(read: PackRead, shipped: ShippedNames): EditionPackState {
  if (read.state === 'none') return NO_PACK;
  const { info, lists, brand, faults: f, hash } = read;
  const pack = {
    recallMaps: lists.recallMaps.map((m) => m.key),
    skills: lists.skills.map((s) => s.slug),
    toolGroups: lists.toolGroups.map((g) => g.slug),
    agents: lists.agents.map((a) => a.slug),
    workers: lists.workers.map((w) => w.kind),
    httpTools: lists.httpTools.map((t) => t.slug),
  };
  const taken: Record<keyof typeof pack, ReadonlySet<string>> = {
    recallMaps: shipped.recallMapKeys,
    skills: shipped.skillSlugs,
    toolGroups: shipped.toolGroupSlugs,
    agents: shipped.agentSlugs,
    workers: shipped.workerKinds,
    httpTools: shipped.toolSlugs,
  };
  for (const [list, names] of Object.entries(pack) as [keyof typeof pack, string[]][]) {
    const seen = new Set<string>();
    for (const name of names) {
      if (seen.has(name)) f.add('duplicate', `${list}: ${name} is in the pack twice`);
      seen.add(name);
      if (taken[list].has(name)) f.add('clash', `${list}: ${name} is a base or edition entry`);
    }
  }
  const tools = new Set([...shipped.toolSlugs, ...pack.httpTools]);
  const groups = new Set([...shipped.toolGroupSlugs, ...pack.toolGroups]);
  const skills = new Set([...shipped.skillSlugs, ...pack.skills]);
  for (const g of lists.toolGroups) {
    for (const t of g.toolSlugs) {
      if (!tools.has(t)) f.add('unknown-ref', `tool group ${g.slug}: no tool ${t}`);
    }
  }
  for (const a of lists.agents) {
    for (const g of a.toolGroupSlugs ?? []) {
      if (!groups.has(g)) f.add('unknown-ref', `agent ${a.slug}: no tool group ${g}`);
    }
    for (const s of a.skillSlugs) {
      if (!skills.has(s)) f.add('unknown-ref', `agent ${a.slug}: no skill ${s}`);
    }
  }
  // A pack's HTTP tool is held by a group of the pack (no base group takes one).
  const held = new Set(lists.toolGroups.flatMap((g) => g.toolSlugs));
  for (const t of pack.httpTools) {
    if (!held.has(t)) f.add('unknown-ref', `HTTP tool ${t}: no tool group of the pack holds it`);
  }
  if (!info && !f.codes.has('pack-json')) f.add('pack-json', 'pack.json did not read');

  if (f.any) {
    return {
      ...NO_PACK,
      state: 'refused',
      info,
      errors: PACK_ERROR_CODES.filter((c) => f.codes.has(c)),
      messages: f.messages,
      hash,
    };
  }
  return {
    state: 'loaded',
    info,
    counts: counts(lists),
    errors: [],
    messages: [],
    lists,
    brand,
    hash,
  };
}

// ── Boot ─────────────────────────────────────────────────────────────────────

/**
 * The pack of this box: read from MANTLE_EDITION_PACK_DIR (compose sets it
 * to the read-only mount /edition-pack; unset, no pack), settled against
 * the shipped names, and logged once. Never throws: a fault is a refused
 * pack.
 */
export function loadEditionPack(shipped: ShippedNames): EditionPackState {
  let state: EditionPackState;
  try {
    state = settleEditionPack(
      readEditionPack(env('MANTLE_EDITION_PACK_DIR'), thisImageVersion()),
      shipped,
    );
  } catch (err) {
    state = { ...NO_PACK, state: 'refused', errors: ['read'], messages: [errorMessage(err)] };
  }
  const name = state.info ? `${state.info.id}@${state.info.version}` : 'edition pack';
  if (state.state === 'loaded') {
    const c = PACK_LISTS.map((k) => `${state.counts[k]} ${k}`).join(', ');
    log('edition-pack').info(`settings pack ${name} loaded: ${c}`);
  } else if (state.state === 'refused') {
    const shown = state.messages.slice(0, 8).join('; ');
    const more = state.messages.length > 8 ? ` (and ${state.messages.length - 8} more)` : '';
    log('edition-pack').error(
      `settings pack ${name} REFUSED, the box runs without it: ${shown}${more}`,
    );
  }
  return state;
}

/** The pack as box_status shows it: no text of the pack's own but its id
 *  and version. */
export function editionPackStatus(p: EditionPackState): EditionPackStatus {
  return {
    state: p.state,
    id: p.info?.id ?? null,
    version: p.info?.version ?? null,
    counts: { ...p.counts },
    errors: [...p.errors],
    hash: p.hash ? p.hash.slice(0, 12) : null,
  };
}

/**
 * The pack's brand, for /api/appearance, /api/shell and the logo route: the
 * product name (the client's fallback where the box has no site name), and
 * the logos when the box has no logo upload of its own (either variant: an
 * upload and a pack logo are never mixed). Nothing unless the pack loaded.
 * The order: the box's upload, then the pack, then the edition, then base.
 */
export function packBrand(
  p: EditionPackState,
  boxHasLogo: boolean,
): { productName: string | null; logo: PackLogo | null; logoDark: PackLogo | null } {
  if (p.state !== 'loaded') return { productName: null, logo: null, logoDark: null };
  return {
    productName: p.info?.productName ?? null,
    logo: boxHasLogo ? null : p.brand.logo,
    logoDark: boxHasLogo ? null : p.brand.logoDark,
  };
}

/** The pack's product marks in use: none unless the pack loaded. The box's
 *  own logo does not change them: they name the product, not the box. */
export function packMarks(p: EditionPackState): PackMarks {
  return p.state === 'loaded' ? p.brand.marks : {};
}

/** Their cache-busting versions by mark, for /api/appearance (public, read
 *  before sign-in), or null when there are none. The bytes:
 *  /api/appearance/logo?variant=product-<mark>. */
export function packMarkVersions(p: EditionPackState): Partial<Record<PackMark, string>> | null {
  const marks = packMarks(p);
  const have = PACK_MARKS.filter((k) => marks[k]);
  return have.length ? Object.fromEntries(have.map((k) => [k, marks[k]!.version])) : null;
}
