/**
 * Curated model choices offered in the onboarding "Models" step.
 *
 * PURE DATA — imported by both the onboarding client (cards UI) and the API
 * route (validation), so keep it dependency-free. Lives in system-manifest/
 * because it's product-shipped model policy: the `recommended` entry in each
 * list MUST match the corresponding manifest default (`PERSONA_MANIFEST.model`
 * / the indexing workers' model in `MANIFEST_WORKERS`) — onboarding merely
 * writes the user's pick as operator overlay on top of the manifest seed.
 *
 * The recommended WORKER card is the manifest's per-worker defaults: its id is
 * the summarizer's model, and provisionDefaults applies a worker pick only
 * when it is another card (one model for every indexing worker).
 *
 * Slugs are OpenRouter ids (verified against the live catalog). `azure: true`
 * marks OpenAI-family models that can also be served from an Azure OpenAI
 * deployment (the Azure route strips the `openai/` prefix to form the
 * deployment name). Prices are indicative $/M tokens (in · out) — shown to
 * the user as a class signal, not a quote.
 */
import { CURATED_MODEL_POOLS } from './model-pools-data';

export type ModelChoice = {
  /** OpenRouter model slug (`vendor/model`). */
  id: string;
  /** Display name for the card. */
  name: string;
  /** One-line honest pitch — strengths + who should pick it. */
  blurb: string;
  /** Indicative pricing, e.g. "$3 · $15 /M". */
  price: string;
  /** Deployable on Azure OpenAI (OpenAI-family only). */
  azure?: boolean;
  /** The shipped default — pre-selected, badge on the card. */
  recommended?: boolean;
};

/** Hand-curated head of the assistant list — the recommended entry and the
 *  azure-capable picks carry policy the curated template can't express. The
 *  exported list below extends this with the shipped `agents` pool. */
const BASE_ASSISTANT_CHOICES: readonly ModelChoice[] = [
  {
    id: 'openai/gpt-6.1-sol',
    name: 'GPT-6.1 Sol',
    blurb:
      'The shipped default: strong reasoning and tool use with a 1M-token context, for an assistant that plans, writes and works across your whole memory core.',
    price: '$2 · $10 /M',
    recommended: true,
  },
  {
    id: '~x-ai/grok-latest',
    name: 'Grok (latest)',
    blurb:
      'An auto-updating alias: it follows xAI’s current flagship on its own. Frontier-class reasoning and tool use at well under Sonnet money.',
    price: '$1.60 · $4.80 /M',
  },
  {
    id: 'anthropic/claude-sonnet-5',
    name: 'Claude Sonnet 5',
    blurb:
      'Anthropic’s newest Sonnet: superb reasoning and tool use, and 1M context — double Grok’s — if you routinely hand the assistant very large documents.',
    price: '$2 · $10 /M',
  },
  {
    id: 'anthropic/claude-opus-4.8',
    name: 'Claude Opus 4.8',
    blurb:
      'Anthropic’s flagship — the strongest option for hard technical and analytical work. Same class Mantle uses for its app-builder.',
    price: '$5 · $25 /M',
  },
  {
    id: 'openai/gpt-5.5',
    name: 'GPT-5.5',
    blurb:
      'OpenAI’s newest flagship — excellent general intelligence. The top-tier pick that can also run from an Azure OpenAI deployment.',
    price: '$5 · $30 /M',
    azure: true,
  },
  {
    id: 'x-ai/grok-4.20',
    name: 'Grok 4.20',
    blurb:
      'A pinned Grok generation — the value pick if you want a fixed model that never moves under you, rather than the tracking alias above.',
    price: '$1.25 · $2.50 /M',
  },
];

/** Fast/cheap choices for the background workers (indexing pipeline: the
 *  extractor, summarizer, reflector, document reader, and narrator). These
 *  process EVERYTHING the brain ingests, so price and speed dominate. */
const BASE_WORKER_CHOICES: readonly ModelChoice[] = [
  {
    id: 'anthropic/claude-haiku-5.5',
    name: 'Shipped defaults',
    blurb:
      'Each worker on the model chosen for it: Claude Haiku 5.5 summarizes and narrates, GPT-6 Luna extracts facts and suggests, Gemini 3.8 Flash reflects and reads documents. Pick another card to run all of them on that one model.',
    price: '$0.10 · $0.50 /M and up',
    recommended: true,
  },
  {
    id: 'google/gemini-3.5-flash-lite',
    name: 'Gemini 3.5 Flash Lite',
    blurb:
      'Very fast, very cheap, 1M-token context. A budget pick for the always-on indexing that reads everything you add.',
    price: '$0.30 · $2.50 /M',
  },
  {
    id: 'openai/gpt-5.4-nano',
    name: 'GPT-5.4 Nano',
    blurb:
      'The cheapest capable worker — great throughput on light summarisation. The budget pick on the Azure route.',
    price: '$0.20 · $1.25 /M',
    azure: true,
  },
  {
    id: 'openai/gpt-5.4-mini',
    name: 'GPT-5.4 Mini',
    blurb:
      'A step up in extraction quality while staying cheap — the stronger Azure-capable worker for dense technical documents.',
    price: '$0.75 · $4.50 /M',
    azure: true,
  },
  {
    id: 'anthropic/claude-haiku-4.5',
    name: 'Claude Haiku 4.5',
    blurb:
      'The premium fast model — noticeably sharper summaries and fact extraction, at a higher per-token price than the other workers.',
    price: '$1 · $5 /M',
  },
];

// ── Extend the hand-written heads with the shipped curated template ─────────
// The onboarding step shows (and the API route accepts) the union: policy
// cards first — recommended + azure flags are hand-set and MUST stay — then
// every template model not already present, priced from its snapshot. The
// template ships with the repo (model-pools-data.ts), so new installs offer
// the full curated range with no network call.

/** One $/M price for a card, in the hand-written heads' style: cents with
 *  whole dollars bare ("$2", "$1.60", "$0.13"), and two significant figures
 *  under a cent so a tiny price never rounds to "$0.00". The snapshot holds
 *  raw per-token × 1e6 floats (0.13199999999999998), so never print it bare. */
export function formatUsdPerM(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return '?';
  if (v > 0 && v < 0.01) return `$${Number(v.toPrecision(2))}`;
  const s = v.toFixed(2);
  return `$${s.endsWith('.00') ? s.slice(0, -3) : s}`;
}

export function templatePrice(
  p: {
    inputPerM: number | null;
    outputPerM: number | null;
  } | null,
): string {
  if (!p || (p.inputPerM == null && p.outputPerM == null)) return 'price varies';
  if (p.inputPerM === 0 && p.outputPerM === 0) return 'Free';
  return `${formatUsdPerM(p.inputPerM)} · ${formatUsdPerM(p.outputPerM)} /M`;
}

function extendFromPool(pool: string, base: readonly ModelChoice[]): readonly ModelChoice[] {
  const seen = new Set(base.map((c) => c.id));
  const out: ModelChoice[] = [...base];
  for (const e of CURATED_MODEL_POOLS) {
    if (e.pool !== pool) continue;
    const route = e.routes.find((r) => r.provider === 'openrouter');
    if (!route || seen.has(route.model)) continue;
    seen.add(route.model);
    out.push({
      id: route.model,
      name: e.name,
      blurb: e.note
        ? e.note.charAt(0).toUpperCase() + e.note.slice(1)
        : 'From the shipped curated model pool.',
      price: templatePrice(e.pricing),
    });
  }
  return out;
}

/** Top-tier choices for the assistant: policy head + the curated `agents` pool. */
export const ASSISTANT_MODEL_CHOICES: readonly ModelChoice[] = extendFromPool(
  'agents',
  BASE_ASSISTANT_CHOICES,
);

/** Fast/cheap worker choices: policy head + the curated `summarizer` pool
 *  (the shared workhorse shortlist). */
export const WORKER_MODEL_CHOICES: readonly ModelChoice[] = extendFromPool(
  'summarizer',
  BASE_WORKER_CHOICES,
);

/** Is this worker pick the recommended card? That card stands for the
 *  manifest's own default of each worker (they differ per kind), so picking
 *  it keeps them; any other card puts every WORKER_MODEL_KINDS worker on
 *  that one model (onboarding-provision.ts). */
export function isShippedWorkerDefaults(workerModel: string): boolean {
  return WORKER_MODEL_CHOICES.find((c) => c.recommended)?.id === workerModel;
}

/** Worker kinds the onboarding "worker model" pick applies to — the text
 *  indexing pipeline. Modality workers (tts/stt/vision/image_gen/search)
 *  keep their manifest defaults; they're tuned per-modality in Settings. */
export const WORKER_MODEL_KINDS = [
  'extractor',
  'summarizer',
  'reflector',
  'document',
  'narrator',
  'suggester',
] as const;

/** Azure deployment name for a curated slug (`openai/gpt-5.4` → `gpt-5.4`). */
export function azureDeploymentName(slug: string): string {
  return slug.replace(/^openai\//, '');
}
