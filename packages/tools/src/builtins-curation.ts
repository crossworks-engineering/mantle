/**
 * Model-curation builtins — the Curator specialist's kit.
 *
 * Two halves:
 *   READ  — OpenRouter's public Data API (rankings / benchmarks / task
 *           classifications; bearer = the owner's OpenRouter key) plus the
 *           keyless model catalog with live pricing. This is the evidence.
 *   WRITE — the curated_models store behind /models/pools. The specialist
 *           turns evidence into per-pool shortlists; the owner can always
 *           hand-edit in /models afterwards.
 *
 * Boundaries that matter:
 *   - Curation NEVER touches live routing. No tool here can change what model
 *     an agent or worker actually runs — pools are advisory shortlists the
 *     owner adopts by hand (cost-safety: model switches stay explicit).
 *   - Owner-only (group `model-curation`), and read tools are subject to
 *     OpenRouter's Data API limits (30/min, 500/day) — a handful of calls per
 *     curation pass, not a polling target.
 *   - Rankings/app data is CC BY 4.0 with required attribution; the tools
 *     return the attribution line so downstream prose can carry it.
 */

import { and, asc, eq } from 'drizzle-orm';
import {
  db,
  curatedModels,
  onFullSystemRoute,
  type CuratedPricing,
  type CuratedRoute,
} from '@mantle/db';
import {
  MODEL_POOLS,
  MODEL_POOL_IDS,
  poolModelIssue,
  kindFromModalities,
  type CatalogKind,
} from '@mantle/client-types/model-pools';
import { OPENAI_TTS_MODELS, OPENAI_STT_MODELS } from '@mantle/voice-client/catalog';
import { GOOGLE_TTS_MODELS, GOOGLE_STT_MODELS } from '@mantle/voice-client/catalogs/google';
import {
  ELEVENLABS_TTS_MODELS,
  ELEVENLABS_STT_MODELS,
} from '@mantle/voice-client/catalogs/elevenlabs';
import { DEEPGRAM_STT_MODELS } from '@mantle/voice-client/catalogs/deepgram';
import { ASSEMBLYAI_STT_MODELS } from '@mantle/voice-client/catalogs/assemblyai';
import { XAI_TTS_MODEL_ID, XAI_STT_MODELS } from '@mantle/voice-client/catalogs/xai';
import { FOUNDRY_CHAT_MODELS } from '@mantle/voice-client/catalogs/foundry';
import type { BuiltinToolDef, ToolHandlerResult } from './types';
import { refuseNonOwner } from './builtins-crawl';
import { resolveOpenRouterKey } from './builtins-research';
import { str } from './coerce';
import { modelPolicyRefusal } from '@mantle/config';
import { NET_TIMEOUTS, timeoutSignal } from '@mantle/std';
import { openRouterCatalogRows } from '@mantle/tracing';
import { CS } from './client-sourced-rule';
import { toolError } from './errors';

const OR_BASE = 'https://openrouter.ai/api/v1';
const DATA_TIMEOUT_MS = NET_TIMEOUTS.openRouterData;

async function orGet(
  path: string,
  params: Record<string, string | undefined>,
  apiKey?: string,
): Promise<{ ok: true; json: unknown } | { ok: false; error: string }> {
  const url = new URL(`${OR_BASE}${path}`);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  try {
    const res = await fetch(url, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: timeoutSignal(DATA_TIMEOUT_MS),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 300);
      return { ok: false, error: `OpenRouter ${path} returned ${res.status}: ${body}` };
    }
    return { ok: true, json: await res.json() };
  } catch (err) {
    return toolError(err, 'builtins-curation');
  }
}

function needKey(): string {
  return 'no openrouter API key configured — the Data API needs one; add it under Settings → Provider keys (/settings/keys)';
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function num(v: unknown): number {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : 0;
}

// ─── model catalog (keyless, cached) ───────────────────────────────

type CatalogModel = {
  id: string;
  name: string | null;
  /** Which provider this slug belongs to — the route to write into a pool. */
  provider: string;
  /** What the model produces. Derived from `output_modalities` for catalog
   *  rows; hardcoded tts/stt for the direct-provider voice supplement. */
  kind: CatalogKind;
  inputPerM: number | null;
  outputPerM: number | null;
  contextTokens: number | null;
  modality: string | null;
  /** `architecture.input_modalities` — what the model ACCEPTS. */
  inputModalities: string[];
  /** `architecture.output_modalities` — what it PRODUCES. The half that
   *  separates an image READER from an image GENERATOR (both accept images);
   *  `poolModelIssue` uses it to keep a generator out of a text-out pool. */
  outputModalities: string[];
  created: number | null;
};

/**
 * The voice supplement: the models Mantle can dispatch to that OpenRouter
 * does NOT route — ElevenLabs, Deepgram, AssemblyAI, Google/OpenAI voices
 * reached through their own adapters. Pricing is null on purpose: these bill
 * per character/minute, not per token, and inventing a per-M figure would
 * poison the pool snapshots. Exported for unit tests.
 *
 * OpenRouter's own voice slugs (`x-ai/grok-voice-tts-1.0`,
 * `openai/gpt-4o-mini-transcribe`) are not listed here: the bare `/models`
 * call is the text-out slice and omits them, so `loadCatalog` asks for
 * `output_modalities=all`, which returns the speech and transcription routes
 * token-billed, with real per-1M pricing.
 */
export function voiceCatalogSupplement(): CatalogModel[] {
  const base = {
    inputPerM: null,
    outputPerM: null,
    contextTokens: null,
    modality: 'audio',
    inputModalities: [],
    outputModalities: [],
    created: null,
  };
  const out: CatalogModel[] = [];
  const add = (provider: string, kind: 'tts' | 'stt', id: string, name: string) =>
    out.push({ id, name, provider, kind, ...base });

  for (const m of OPENAI_TTS_MODELS) add('openai', 'tts', m.id, m.label);
  for (const m of OPENAI_STT_MODELS) add('openai', 'stt', m.id, m.label);
  for (const id of GOOGLE_TTS_MODELS) add('google', 'tts', id, id);
  for (const m of GOOGLE_STT_MODELS) add('google', 'stt', m.id, m.label);
  for (const m of ELEVENLABS_TTS_MODELS) add('elevenlabs', 'tts', m.id, m.label);
  for (const m of ELEVENLABS_STT_MODELS) add('elevenlabs', 'stt', m.id, m.label);
  for (const m of DEEPGRAM_STT_MODELS) add('deepgram', 'stt', m.id, m.label);
  for (const m of ASSEMBLYAI_STT_MODELS) add('assemblyai', 'stt', m.id, m.label);
  add('xai', 'tts', XAI_TTS_MODEL_ID, 'Grok Voice');
  for (const m of XAI_STT_MODELS) add('xai', 'stt', m.id, m.label);
  return out;
}

/**
 * Microsoft Foundry's seed (docs/foundry.md) as chat rows with provider
 * `foundry`, so a curator can record a Foundry route in a pool. The id is the
 * model id, which is the deployment name only when the owner kept the
 * portal's suggestion. Pricing is null on purpose: Foundry bills by
 * deployment type and region and its answers carry no cost. Exported for
 * unit tests.
 */
export function foundryCatalogSupplement(): CatalogModel[] {
  return FOUNDRY_CHAT_MODELS.map((m) => ({
    id: m.id,
    name: m.label,
    provider: 'foundry',
    kind: 'chat' as const,
    inputPerM: null,
    outputPerM: null,
    contextTokens: null,
    modality: m.capabilities?.includes('vision') ? 'text+image->text' : 'text->text',
    inputModalities: m.capabilities?.includes('vision') ? ['text', 'image'] : ['text'],
    outputModalities: ['text'],
    created: null,
  }));
}

/** The catalog as model_catalog and the pool fit check read it: the one
 *  OpenRouter catalog cache (@mantle/tracing openRouterCatalogRows, 6 hours,
 *  the full `output_modalities=all` roster), never a copy of its own. The
 *  rows are parsed per call (a few hundred, cheap); the last good rows hold
 *  through a failed refresh. */
async function loadCatalog(): Promise<
  { ok: true; models: CatalogModel[] } | { ok: false; error: string }
> {
  const res = await openRouterCatalogRows();
  if (!res.ok) return res;
  const data = res.rows;
  const perM = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 1_000_000 * 10_000) / 10_000 : null;
  };
  const models: CatalogModel[] = [];
  for (const raw of data) {
    const m = raw as Record<string, unknown>;
    if (typeof m.id !== 'string') continue;
    const pricing = (m.pricing ?? {}) as Record<string, unknown>;
    const arch = (m.architecture ?? {}) as Record<string, unknown>;
    const outputModalities = strList(arch.output_modalities);
    const contextTokens = typeof m.context_length === 'number' ? m.context_length : null;
    // Only token-billed rows get a per-1M price. A published context window is
    // the tell: windowed rows price at $1–$16 per 1M, windowless ones at up to
    // $360,000, because their `pricing.prompt` is a per-MINUTE audio rate
    // (`openai/whisper-1` "0.006" IS OpenAI's $0.006/minute). The curator is
    // told to copy these straight into a pool snapshot, so a wrong-unit number
    // would silently poison the "$100 buys…" comparison — null keeps the old
    // "never invent a rate" contract for exactly the rows that need it.
    const tokenBilled = (contextTokens ?? 0) > 0;
    models.push({
      id: m.id,
      name: typeof m.name === 'string' ? m.name : null,
      provider: 'openrouter',
      kind: kindFromModalities(outputModalities),
      inputPerM: tokenBilled ? perM(pricing.prompt) : null,
      outputPerM: tokenBilled ? perM(pricing.completion) : null,
      contextTokens,
      modality: typeof arch.modality === 'string' ? arch.modality : null,
      inputModalities: strList(arch.input_modalities),
      outputModalities,
      created: typeof m.created === 'number' ? m.created : null,
    });
  }
  return { ok: true, models };
}

// ─── read tools ────────────────────────────────────────────────────

const openrouter_rankings: BuiltinToolDef = {
  slug: 'openrouter_rankings',
  usageTier: 2,
  policy: {
    outside: { via: 'http' }, // fetches the OpenRouter dataset
    matrix: { none: 'names no item' },
    effect: 'write',
    spends: 'none',
    scope: 'admin',
    clientSourced: CS.free(CS.READS),
  },
  ownerOnly: true,
  name: 'OpenRouter usage rankings',
  description:
    "Real-world model popularity: total tokens per model across OpenRouter, aggregated over the requested window (their public top-50 daily dataset). Returns `models` (slug + tokens, busiest first), `asOf`, and the required `attribution` line. Filter by `category` (e.g. 'programming') or `modality` to rank for a specific job. Use with `openrouter_benchmarks` when curating pools — usage says what people trust, benchmarks say what scores. Uses the owner's OpenRouter key.",
  inputSchema: {
    type: 'object',
    properties: {
      days: {
        type: 'integer',
        minimum: 1,
        maximum: 90,
        default: 14,
        description: 'Window length ending at the latest completed day.',
      },
      category: {
        type: 'string',
        description: "Usage category filter, e.g. 'programming', 'roleplay', 'marketing'.",
      },
      modality: {
        type: 'string',
        enum: ['text', 'image', 'image_output', 'audio', 'tool_calling'],
        description: 'Restrict to traffic of this modality.',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 50,
        default: 20,
        description: 'Max models to return.',
      },
    },
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const refused = refuseNonOwner(ctx);
    if (refused) return refused;
    const apiKey = await resolveOpenRouterKey(ctx.ownerId);
    if (!apiKey) return { ok: false, error: needKey() };
    const days = typeof input.days === 'number' ? input.days : 14;
    const limit = typeof input.limit === 'number' ? input.limit : 20;
    const end = new Date(Date.now() - 24 * 3600_000);
    const start = new Date(end.getTime() - (days - 1) * 24 * 3600_000);
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const res = await orGet(
      '/datasets/rankings-daily',
      {
        start_date: iso(start),
        end_date: iso(end),
        category: str(input.category) || undefined,
        modality: str(input.modality) || undefined,
      },
      apiKey,
    );
    if (!res.ok) return { ok: false, error: res.error };
    const body = res.json as {
      data?: Array<{ model_permaslug?: string; total_tokens?: unknown }>;
      meta?: { as_of?: string };
    };
    const totals = new Map<string, number>();
    for (const row of body.data ?? []) {
      const slug = row.model_permaslug;
      if (!slug || slug === 'other') continue;
      totals.set(slug, (totals.get(slug) ?? 0) + num(row.total_tokens));
    }
    const models = [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([model, tokens]) => ({ model, tokens }));
    const asOf = body.meta?.as_of ?? new Date().toISOString();
    return {
      ok: true,
      output: {
        window: { start: iso(start), end: iso(end) },
        asOf,
        models,
        attribution: `Source: OpenRouter (openrouter.ai/rankings), as of ${asOf}.`,
      },
    };
  },
};

const openrouter_benchmarks: BuiltinToolDef = {
  slug: 'openrouter_benchmarks',
  usageTier: 2,
  policy: {
    outside: { via: 'http' }, // fetches the OpenRouter dataset
    matrix: { none: 'names no item' },
    effect: 'write',
    spends: 'none',
    scope: 'admin',
    clientSourced: CS.free(CS.READS),
  },
  ownerOnly: true,
  name: 'OpenRouter benchmarks',
  description:
    "Benchmark scores for models, from OpenRouter's benchmarks dataset. `source` picks the shape: 'artificial-analysis' (composite intelligence/coding/agentic indices with pricing), 'design-arena' (ELO/win rates), 'openrouter' (their web-search + classic evals). Filter with `task_type` ('coding', 'intelligence', 'agentic', 'search'). Pair with `openrouter_rankings` when curating: scores + real usage together beat either alone. Uses the owner's OpenRouter key.",
  inputSchema: {
    type: 'object',
    properties: {
      source: {
        type: 'string',
        enum: ['artificial-analysis', 'design-arena', 'openrouter'],
        description: 'Which benchmark family to read.',
      },
      task_type: {
        type: 'string',
        enum: ['coding', 'intelligence', 'agentic', 'search'],
        description: 'Restrict to one task type.',
      },
      category: { type: 'string', description: 'Optional source-specific category filter.' },
      max_results: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        default: 25,
        description: 'Max rows to return.',
      },
    },
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const refused = refuseNonOwner(ctx);
    if (refused) return refused;
    const apiKey = await resolveOpenRouterKey(ctx.ownerId);
    if (!apiKey) return { ok: false, error: needKey() };
    const maxResults = typeof input.max_results === 'number' ? input.max_results : 25;
    const res = await orGet(
      '/benchmarks',
      {
        source: str(input.source) || undefined,
        task_type: str(input.task_type) || undefined,
        category: str(input.category) || undefined,
        max_results: String(maxResults),
      },
      apiKey,
    );
    if (!res.ok) return { ok: false, error: res.error };
    const body = res.json as { data?: unknown[] };
    const rows = (Array.isArray(body.data) ? body.data : []).slice(0, maxResults);
    return { ok: true, output: { count: rows.length, rows } };
  },
};

const openrouter_task_classes: BuiltinToolDef = {
  slug: 'openrouter_task_classes',
  usageTier: 2,
  policy: {
    riskClass: 'read', // a fixed catalog fetch, nothing of the caller's sent: a write only for its gate
    outside: { via: 'http' }, // fetches the OpenRouter dataset
    matrix: { none: 'names no item' },
    effect: 'write',
    spends: 'none',
    scope: 'admin',
    clientSourced: CS.free(CS.READS),
  },
  ownerOnly: true,
  name: 'OpenRouter task classifications',
  description:
    'Market-share breakdown of OpenRouter traffic by task type (code generation, summarization, web search, …) over the last 7 days, including the top models per classification. The fastest way to see which models dominate a specific JOB — useful for the worker pools (summarizer, vision, …). Uses the owner’s OpenRouter key.',
  inputSchema: { type: 'object', properties: {} },
  handler: async (_input, ctx): Promise<ToolHandlerResult> => {
    const refused = refuseNonOwner(ctx);
    if (refused) return refused;
    const apiKey = await resolveOpenRouterKey(ctx.ownerId);
    if (!apiKey) return { ok: false, error: needKey() };
    const res = await orGet('/classifications/task', { window: '7d' }, apiKey);
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true, output: res.json as Record<string, unknown> };
  },
};

const model_catalog: BuiltinToolDef = {
  slug: 'model_catalog',
  usageTier: 6,
  policy: {
    riskClass: 'read', // a fixed catalog fetch, nothing of the caller's sent: a write only for its gate
    outside: { via: 'http' }, // fetches the OpenRouter catalog
    matrix: { none: 'names no item' },
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings', systemWhole: true, adminOnly: true },
    clientSourced: CS.free(CS.READS),
  },
  ownerOnly: true,
  name: 'Model catalog with pricing',
  description:
    "Look up models with pricing: OpenRouter's FULL catalog (chat, image/video generators, speech and transcription engines, embeddings, rerank), each with slug, live input/output $ per 1M, context, `kind`, and `inputModalities`/`outputModalities` (the output side separates an image READER from a GENERATOR). Plus the voice models Mantle's own adapters reach, and Microsoft Foundry's seed (provider `foundry`; the route's model is the owner's deployment name). Pricing is NULL wherever a model is not token-billed; leave that snapshot empty rather than invent a rate. THE source for slugs and pricing when writing `model_pool_set` entries; each row's `provider` is the route to record. Filter by `kind` per pool; `q` searches name/slug, `ids` fetches exact slugs. Keyless; cached ~5 minutes.",
  inputSchema: {
    type: 'object',
    properties: {
      q: { type: 'string', description: "Substring match on slug or name, e.g. 'sonnet'." },
      ids: {
        type: 'array',
        items: { type: 'string' },
        description: "Exact slugs to fetch, e.g. ['anthropic/claude-sonnet-5'].",
      },
      kind: {
        type: 'string',
        enum: ['chat', 'image', 'video', 'tts', 'stt', 'embedding', 'rerank', 'audio'],
        description:
          "What the model must PRODUCE, read from the catalog's output modalities (not from its name). 'chat' = text out.",
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        default: 25,
        description: 'Max models to return.',
      },
    },
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const refused = refuseNonOwner(ctx);
    if (refused) return refused;
    const res = await loadCatalog();
    if (!res.ok) return { ok: false, error: res.error };
    const q = str(input.q).trim().toLowerCase();
    const ids = Array.isArray(input.ids)
      ? new Set(input.ids.filter((v): v is string => typeof v === 'string'))
      : null;
    const limit = typeof input.limit === 'number' ? input.limit : 25;
    const kind = str(input.kind).trim();
    // The box policy's model block (docs/policy.md): a blocked model is
    // never offered for a pool (with no model rule, every row stays).
    let models = [...res.models, ...voiceCatalogSupplement(), ...foundryCatalogSupplement()].filter(
      (m) => modelPolicyRefusal(m.provider, m.id) === null,
    );
    if (ids && ids.size > 0) models = models.filter((m) => ids.has(m.id));
    else if (q) {
      models = models.filter(
        (m) => m.id.toLowerCase().includes(q) || (m.name ?? '').toLowerCase().includes(q),
      );
    }
    // Applied after `ids` too: an explicit slug lookup that contradicts the
    // requested kind should come back empty, not silently wrong.
    if (kind) models = models.filter((m) => m.kind === kind);
    return {
      ok: true,
      output: { total: models.length, models: models.slice(0, limit) },
    };
  },
};

// ─── write tools (the curated_models store) ────────────────────────

const POOL_HINT = `valid pools: ${MODEL_POOLS.map((p) => p.id).join(', ')}`;

const model_pool_list: BuiltinToolDef = {
  slug: 'model_pool_list',
  usageTier: 3,
  policy: {
    matrix: { none: 'names no item' },
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings', systemWhole: true },
    clientSourced: CS.free(CS.READS),
  },
  name: 'List curated model pools',
  description:
    'The curated pools and their current entries (name, vendor, per-provider routes, pricing snapshot, rating, note, order) plus each pool’s purpose. Read this FIRST when curating — pools the owner already filled reflect their judgment; say so before replacing entries. The owner sees the same data at /models/pools.',
  inputSchema: {
    type: 'object',
    properties: {
      pool: { type: 'string', description: "One pool id to read, e.g. 'agents'. Omit for all." },
    },
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const pool = str(input.pool).trim();
    if (pool && !MODEL_POOL_IDS.has(pool)) {
      return { ok: false, error: `unknown pool '${pool}' — ${POOL_HINT}` };
    }
    const where = pool
      ? and(eq(curatedModels.ownerId, ctx.ownerId), eq(curatedModels.pool, pool))
      : eq(curatedModels.ownerId, ctx.ownerId);
    const entries = await db
      .select()
      .from(curatedModels)
      .where(where)
      .orderBy(asc(curatedModels.pool), asc(curatedModels.position));
    const pools = MODEL_POOLS.filter((p) => !pool || p.id === pool);
    return {
      ok: true,
      output: {
        pools,
        entries: entries.map((e) => ({
          pool: e.pool,
          name: e.name,
          vendor: e.vendor,
          routes: e.routes,
          pricing: e.pricing,
          rating: e.rating,
          note: e.note,
          position: e.position,
        })),
      },
    };
  },
};

/**
 * Catalog-checked pool fit: does each of this entry's OpenRouter routes
 * actually do what the pool needs? The reason this exists is the "Read images" trap — an
 * image GENERATOR (Nano Banana Pro, GPT Image) accepts images just like a
 * reader does, so a curator picking on names alone lands one in the vision
 * pool, where it bills image-generation tokens and returns a picture the
 * vision worker cannot parse. The catalog's `output_modalities` settles it.
 *
 * Fail-open: only a LOADED catalog that positively contradicts the pool
 * rejects. No OpenRouter route, an unknown slug, or an unreachable catalog
 * all return null — an outage must never block curation. The one exception
 * is our own evidence: the decider pool refuses a decision model that cannot
 * take the request, catalog or not.
 */
async function poolFitIssue(pool: string, routes: CuratedRoute[]): Promise<string | null> {
  // The box policy's model block first, on every provider (docs/policy.md).
  for (const r of routes) {
    const blocked = modelPolicyRefusal(r.provider, r.model);
    if (blocked) return `${blocked.message} Pick an allowed model from \`model_catalog\`.`;
  }
  const orRoutes = routes.filter((r) => r.provider === 'openrouter');
  if (orRoutes.length === 0) return null;
  // Our own probe's refusal needs no catalog (a refused decision model).
  for (const r of orRoutes) {
    const refused = poolModelIssue(pool, null, r.model);
    if (refused) return refused;
  }
  const res = await loadCatalog();
  if (!res.ok) return null;
  for (const r of orRoutes) {
    const slug = r.model.trim().toLowerCase();
    const hit = res.models.find((m) => m.id.toLowerCase() === slug);
    if (!hit) continue;
    const issue = poolModelIssue(
      pool,
      { input: hit.inputModalities, output: hit.outputModalities },
      r.model,
    );
    if (issue) return issue;
  }
  return null;
}

/** The one write of a pool entry, by pool and name: what is given is
 *  updated in place, else the entry is added at `position` or the end of
 *  the pool. model_pool_set writes through it, and so does a Control
 *  Center's poolEntry case (server/web/lib/control/fleet-writes.ts), each
 *  after its own checks (the pool id, poolFitIssue or poolRoutesIssue). */
export async function writePoolEntry(
  ownerId: string,
  e: {
    pool: string;
    name: string;
    routes: CuratedRoute[];
    vendor?: string | null;
    pricing?: CuratedPricing | null;
    rating?: number | null;
    note?: string | null;
    position?: number;
  },
): Promise<{ id: string | undefined; updated: boolean }> {
  const { pool, name, routes } = e;
  const vendor = e.vendor ?? null;
  const pricing = e.pricing ?? null;
  const rating = e.rating ?? null;
  const note = e.note ?? null;
  const [existing] = await db
    .select()
    .from(curatedModels)
    .where(
      and(
        eq(curatedModels.ownerId, ownerId),
        eq(curatedModels.pool, pool),
        eq(curatedModels.name, name),
      ),
    )
    .limit(1);
  // An entry added, edited or removed (which models a pool offers, so a
  // combo may pick it: where a turn's spend goes) is not the narrow
  // login's: the full-route spot model-route, as its HTTP twins.
  if (existing) {
    const [row] = await onFullSystemRoute('model-route', () =>
      db
        .update(curatedModels)
        .set({
          routes,
          ...(vendor != null ? { vendor } : {}),
          ...(pricing != null ? { pricing } : {}),
          ...(rating != null ? { rating } : {}),
          ...(note != null ? { note } : {}),
          ...(typeof e.position === 'number' ? { position: e.position } : {}),
          updatedAt: new Date(),
        })
        .where(eq(curatedModels.id, existing.id))
        .returning({ id: curatedModels.id }),
    );
    return { id: row?.id, updated: true };
  }
  const siblings = await db
    .select({ position: curatedModels.position })
    .from(curatedModels)
    .where(and(eq(curatedModels.ownerId, ownerId), eq(curatedModels.pool, pool)));
  const position =
    typeof e.position === 'number'
      ? e.position
      : siblings.reduce((m, r) => Math.max(m, r.position + 1), 0);
  const [row] = await onFullSystemRoute('model-route', () =>
    db
      .insert(curatedModels)
      .values({
        ownerId: ownerId,
        pool,
        position,
        name,
        vendor,
        routes,
        pricing,
        rating,
        note,
      })
      .returning({ id: curatedModels.id }),
  );
  return { id: row?.id, updated: false };
}

const model_pool_set: BuiltinToolDef = {
  slug: 'model_pool_set',
  usageTier: 7,
  policy: {
    idempotent: true, // upsert
    matrix: { none: 'names no item' },
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings', systemWhole: true, adminOnly: true },
    // Model routing for every agent.
    peerRisky: true,
    clientSourced: CS.free('model routing'),
  },
  ownerOnly: true,
  name: 'Add or update a curated pool entry',
  description:
    "Upsert one model into a curated pool (matched by pool + name; existing entries are updated in place). `routes` is the model's slug per provider — always include the `openrouter` route, plus the direct-provider slug when it differs (e.g. anthropic 'claude-sonnet-5'). Copy `pricing` from `model_catalog` — it is a snapshot that keeps the $100 comparison working on direct-connected memory cores. Checked against the live catalog and REFUSED when the model cannot do the pool's job: read `outputModalities` first — one that outputs images is a GENERATOR, never a reader (the Read-images pool wants a capable text-out model that accepts pictures). Curation only: this changes the shortlist at /models/pools, never what any agent or worker runs.",
  inputSchema: {
    type: 'object',
    properties: {
      pool: { type: 'string', description: "Pool id, e.g. 'agents' or 'summarizer'." },
      name: { type: 'string', description: "Display name, e.g. 'Claude Sonnet 5'." },
      vendor: { type: 'string', description: "Model maker, e.g. 'Anthropic'." },
      routes: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            provider: { type: 'string', description: "e.g. 'openrouter', 'anthropic', 'google'" },
            model: { type: 'string', description: 'The slug THAT provider uses for this model.' },
          },
          required: ['provider', 'model'],
        },
        minItems: 1,
        description: 'One row per provider route.',
      },
      input_per_m: { type: 'number', minimum: 0, description: 'USD per 1M input tokens.' },
      output_per_m: { type: 'number', minimum: 0, description: 'USD per 1M output tokens.' },
      rating: { type: 'integer', minimum: 1, maximum: 5, description: 'Curated quality rating.' },
      note: {
        type: 'string',
        description: "Short tier note, e.g. 'flagship' or 'gets the job done'.",
      },
      position: {
        type: 'integer',
        minimum: 0,
        description: 'Order in the pool (0 = top; convention: priciest first). Omit to append.',
      },
    },
    required: ['pool', 'name', 'routes'],
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const refused = refuseNonOwner(ctx);
    if (refused) return refused;
    const pool = str(input.pool).trim();
    if (!MODEL_POOL_IDS.has(pool)) {
      return { ok: false, error: `unknown pool '${pool}' — ${POOL_HINT}` };
    }
    const name = str(input.name).trim();
    if (!name) return { ok: false, error: 'name is required — the display name of the model' };
    const routesIn = Array.isArray(input.routes) ? input.routes : [];
    const routes: CuratedRoute[] = [];
    for (const r of routesIn) {
      const rr = (r ?? {}) as Record<string, unknown>;
      const provider = str(rr.provider).trim().toLowerCase();
      const model = str(rr.model).trim();
      if (provider && model) routes.push({ provider, model });
    }
    if (routes.length === 0) {
      return {
        ok: false,
        error:
          "routes must contain at least one {provider, model} — e.g. {provider:'openrouter', model:'anthropic/claude-sonnet-5'}",
      };
    }
    const misfit = await poolFitIssue(pool, routes);
    if (misfit) return { ok: false, error: `${name} does not belong in '${pool}': ${misfit}` };
    const inP = typeof input.input_per_m === 'number' ? input.input_per_m : null;
    const outP = typeof input.output_per_m === 'number' ? input.output_per_m : null;
    const pricing: CuratedPricing | null =
      inP == null && outP == null
        ? null
        : {
            inputPerM: inP,
            outputPerM: outP,
            currency: 'USD',
            capturedAt: new Date().toISOString(),
            source: 'openrouter',
          };
    const vendor = str(input.vendor).trim() || null;
    const rating = typeof input.rating === 'number' ? input.rating : null;
    const note = str(input.note).trim() || null;

    const done = await writePoolEntry(ctx.ownerId, {
      pool,
      name,
      routes,
      vendor,
      pricing,
      rating,
      note,
      ...(typeof input.position === 'number' ? { position: input.position } : {}),
    });
    return done.updated
      ? { ok: true, output: { ok: true, updated: true, id: done.id, pool, name } }
      : { ok: true, output: { ok: true, inserted: true, id: done.id, pool, name } };
  },
};

const model_pool_remove: BuiltinToolDef = {
  slug: 'model_pool_remove',
  policy: {
    riskClass: 'delete', // removes a pool entry
    matrix: { none: 'names no item' },
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings', systemWhole: true, adminOnly: true },
    // Model routing for every agent.
    peerRisky: true,
    clientSourced: CS.free('model routing'),
  },
  ownerOnly: true,
  name: 'Remove a curated pool entry',
  description:
    'Remove one model from a curated pool, matched by pool + exact name (find both with `model_pool_list`). Only the shortlist changes — nothing that currently uses the model is affected.',
  inputSchema: {
    type: 'object',
    properties: {
      pool: { type: 'string', description: 'Pool id the entry lives in.' },
      name: { type: 'string', description: 'Exact display name of the entry.' },
    },
    required: ['pool', 'name'],
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const refused = refuseNonOwner(ctx);
    if (refused) return refused;
    const pool = str(input.pool).trim();
    const name = str(input.name).trim();
    const deleted = await onFullSystemRoute('model-route', () =>
      db
        .delete(curatedModels)
        .where(
          and(
            eq(curatedModels.ownerId, ctx.ownerId),
            eq(curatedModels.pool, pool),
            eq(curatedModels.name, name),
          ),
        )
        .returning({ id: curatedModels.id }),
    );
    if (deleted.length === 0) {
      return {
        ok: false,
        error: `no entry '${name}' in pool '${pool}' — list the exact names with model_pool_list`,
      };
    }
    return { ok: true, output: { ok: true, removed: name, pool } };
  },
};

export const CURATION_TOOLS: readonly BuiltinToolDef[] = [
  openrouter_rankings,
  openrouter_benchmarks,
  openrouter_task_classes,
  model_catalog,
  model_pool_list,
  model_pool_set,
  model_pool_remove,
];
