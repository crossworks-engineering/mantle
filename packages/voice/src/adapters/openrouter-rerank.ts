/**
 * OpenRouter rerank adapter: `POST /api/v1/rerank` (not chat completions).
 *
 * A query and passages in, their indexes best first with a relevance score
 * out (Cohere Rerank and the other models OpenRouter lists with output
 * modality `rerank`). One call, no retry: the search reranker in
 * @mantle/search sits after a search that already has its order, and any
 * throw here means that order is kept.
 *
 * Privacy: every call asks for no data collection (`data_collection: 'deny'`),
 * as the decider's least level does. The passages are the owner's text.
 */
import type { RerankDispatcher, RerankOptions, RerankResult } from './types';
import { OPENROUTER_BASE_URL } from '../catalogs/openrouter';
import { providerFetch } from './provider-fetch';
import { PROVIDER_TIMEOUTS, ProviderHttpError } from '@mantle/std';

const RERANK_URL = `${OPENROUTER_BASE_URL.replace(/\/$/, '')}/rerank`;

type WireResponse = {
  id?: string;
  model?: string;
  results?: Array<{ index?: unknown; relevance_score?: unknown }>;
  usage?: { total_tokens?: unknown; search_units?: unknown; cost?: unknown };
  error?: { code?: number; message?: string };
};

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** Build the request body. Exported for the wire-shape test. */
export function buildRerankBody(opts: RerankOptions): Record<string, unknown> {
  return {
    model: opts.model,
    query: opts.query,
    documents: [...opts.documents],
    top_n: opts.documents.length,
    provider: { data_collection: 'deny' },
  };
}

/** The wire results as an order (pure): an index out of range, or seen
 *  twice, is left out. Exported for the wire-shape test. */
export function rerankOrder(
  results: WireResponse['results'],
  count: number,
): Array<{ index: number; score: number }> {
  const seen = new Set<number>();
  const out: Array<{ index: number; score: number }> = [];
  for (const r of results ?? []) {
    const i = r?.index;
    if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= count || seen.has(i)) {
      continue;
    }
    seen.add(i);
    out.push({ index: i, score: num(r.relevance_score) });
  }
  return out;
}

export const openrouterRerankAdapter: RerankDispatcher = {
  providerId: 'openrouter',
  adapterName: 'openrouter-rerank',

  async rerank(opts: RerankOptions): Promise<RerankResult> {
    const res = await providerFetch(
      RERANK_URL,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          'HTTP-Referer': 'https://mantle-ai.tech',
          'X-Title': 'Mantle',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(buildRerankBody(opts)),
      },
      { timeoutMs: opts.timeoutMs ?? PROVIDER_TIMEOUTS.rerank },
    );
    const text = await res.text();
    let json: WireResponse | null;
    try {
      json = JSON.parse(text) as WireResponse;
    } catch {
      json = null;
    }
    if (!res.ok) {
      throw new ProviderHttpError({
        provider: 'openrouter',
        status: res.status,
        body: text,
        message: `openrouter-rerank ${res.status}: ${json?.error?.message ?? text.slice(0, 300)}`,
      });
    }
    if (!json || !Array.isArray(json.results)) {
      throw new Error('openrouter-rerank: response carried no results');
    }
    return {
      order: rerankOrder(json.results, opts.documents.length),
      model: json.model ?? opts.model,
      tokensIn: num(json.usage?.total_tokens),
      reportedCostUsd: num(json.usage?.cost) || undefined,
    };
  },
};
