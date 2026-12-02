/**
 * Extractor: Resolving the extractor worker and calling the model (summary + facts, classifier).
 *
 * Split out of extractor.ts on 2026-09-02 (audit, bloat B1) with behaviour
 * unchanged; the sequencer in ../extractor.ts calls into here.
 */

import {
  getDefaultWorker,
  hasSummary,
  nodes,
  type AiWorker,
  type ExtractorParams,
} from '@mantle/db';
import { log, step } from '@mantle/tracing';
import { answerKey, bytesKey, keepAnswer, keptAnswer } from '@mantle/db/answer-cache';
import { fileDbSqlitePath, isFileSha256, pdfKindNote } from '@mantle/files';
import { storedPdfOf } from '@mantle/content/pdf-read';
import { backgroundFence, withFenceNote } from '@mantle/std';
import { chatWithFailover, resolveChatRoutes, type ChatRoutes } from '@mantle/runtime/agent';
import { type ChatResult } from '@mantle/voice';
import { noteProviderFailure, noteProviderSuccess, tagProviderSubject } from '@mantle/embeddings';
import {
  extractorReplyIsJson,
  parseExtractorOutput,
  type ExtractorOutput,
} from '../extractor-parse';
import { DEFAULT_EXTRACTOR_PROMPT, SUMMARY_OF_PARTS_PROMPT } from './prompts';
import { textWindows } from './text';
import { extractWithPicture, presentPictureForPass } from './present-picture';

export async function resolveExtractor(ownerId: string): Promise<AiWorker | null> {
  return await getDefaultWorker(ownerId, 'extractor');
}

/**
 * Single-turn chat completion through the adapter registry.
 *
 * Phase-3 shape: the extractor used to construct `new OpenRouter()`
 * directly and call `client.chat.send` regardless of what the worker
 * said. Now it resolves the chat adapter for `worker.provider` and
 * goes through `adapter.chat()` — so a worker configured for direct
 * Anthropic / direct Google / xAI / HF actually routes there instead
 * of falling through to OpenRouter.
 *
 * Returns the typed ChatResult. Its usage is recorded where every
 * provider call's is: the adapter registry (docs/spend-recording.md).
 */
export async function chatComplete(
  ownerId: string,
  routes: ChatRoutes,
  systemPrompt: string,
  userText: string,
  params: ExtractorParams,
): Promise<ChatResult> {
  const { result, failedOver, usedProvider } = await chatWithFailover(
    ownerId,
    routes,
    {
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userText },
      ],
      // The extractor's system prompt is identical across every node
      // ingest (modulo per-worker customisation, which is also static
      // per worker). Mark it cacheable — Anthropic-direct workers get
      // ~10× cheaper input on the second+ call within the 5-min TTL;
      // non-cache-aware providers (Google, xAI, HF) ignore the field.
      // During a backfill or active ingest hour this is the dominant
      // cost-saving knob.
      cacheControl: { systemPrompt: true },
      ...(typeof params.temperature === 'number' ? { temperature: params.temperature } : {}),
      ...(typeof params.max_tokens === 'number' ? { maxTokens: params.max_tokens } : {}),
      ...(typeof params.top_p === 'number' ? { topP: params.top_p } : {}),
    },
    (m) => console.warn(`[extractor] ${m}`),
  ).catch((err: unknown) => {
    // The provider-alert store (docs/embeddings.md "Provider outages"): an
    // account or outage error is recorded for admins, and tagged so the
    // extract queue's circuit knows it came from the extraction model.
    tagProviderSubject(err, 'extraction', routes.primary.provider);
    noteProviderFailure(ownerId, 'extraction', err, {
      provider: routes.primary.provider,
      model: routes.primary.model,
    });
    throw err;
  });
  noteProviderSuccess(ownerId, 'extraction');
  if (failedOver) console.warn(`[extractor] completed via backup route (${usedProvider})`);
  return result;
}

/**
 * The outage probe for the extraction model (server/api provider-circuit.ts):
 * ONE tiny chat call through the extractor worker's routes (primary, then the
 * backup on failover). A few tokens. Throws the provider's error on failure;
 * a success closes the extraction alert. No extractor worker = nothing to
 * probe, which counts as working (extraction skips with its own trace).
 */
export async function probeExtractionModel(ownerId: string): Promise<void> {
  const worker = await resolveExtractor(ownerId);
  if (!worker) return;
  await chatComplete(
    ownerId,
    resolveChatRoutes(worker),
    'You are a health check.',
    'Reply with the word OK.',
    { max_tokens: 16 },
  );
}

// ─── Entity reconciliation ──────────────────────────────────────────────────

/**
 * The kind of a PDF file node as its database names it, in one sentence
 * (`A piping isometric.`, pdfKindNote), or null: not a PDF with a database
 * of its bytes, or `unsure`, which says nothing. A fact for the summary
 * (buildExtractorInput), read with no model from the File tab.
 */
export async function pdfKindFactOf(node: {
  id: string;
  type: string;
  data: unknown;
}): Promise<string | null> {
  if (node.type !== 'file') return null;
  const sha = (node.data as Record<string, unknown> | null)?.sha256;
  if (!isFileSha256(sha)) return null;
  const abs = await fileDbSqlitePath(node.id, sha);
  const file = abs ? await storedPdfOf(abs) : null;
  return file && file.kind !== 'unsure' ? pdfKindNote(file.kind) : null;
}

/** The fence's nonce in the answer cache's key of the extractor's call:
 *  fixed, so a try again of the same ask has the same key. Never sent. */
const ANSWER_KEY_NONCE = '0000000000000000';

/**
 * What the item is, said outside the fence before its text: a Table, a
 * canvas, or a PDF whose kind its read names (pdfKindFactOf). Ours, never
 * the item's own words. '' for any other item.
 */
function kindHintOf(node: { type: string }, pdfKind: string | null): string {
  // Tables get a targeted L2 brief: the body is already profile + leading
  // rows (built at commit), so steer the summary toward what the table
  // contains, per-column meaning, and the questions it can answer.
  return node.type === 'table'
    ? 'This is a structured data table (its column profile and leading rows follow). Describe what the table contains, what each column means, and what questions it can answer.\n\n'
    : node.type === 'present'
      ? 'This is a Present canvas (a deck, a diagram or a dashboard; its visible text follows). In the summary say what it is, who it is for and what it shows.\n\n'
      : pdfKindHintOf(pdfKind);
}

/** A PDF's kind as its read names it, as a line before its text (or its
 *  part summaries); '' when its read names none. */
function pdfKindHintOf(pdfKind: string | null): string {
  return pdfKind
    ? `This is a PDF file. Its read with no model names its kind: ${pdfKind} In the summary name it by this kind, and do not call it another kind of drawing.\n\n`
    : '';
}

/**
 * The extractor's model input: its system prompt, the node's type, and its
 * title and body fenced as untrusted. The body is all of what the caller
 * gives: one window of the text (./text.ts textWindows, at most
 * BODY_MAX_CHARS). A cut here, at 8,000 characters, once threw away most of
 * a long document with no record. Pure, so the prompt can be pinned
 * (background-prompts.test.ts). `pdfKind`: a PDF drawing's kind as its read
 * names it (pdfKindFactOf), a fact the summary keeps; it is ours, so it
 * stays outside the fence. `part`: which window of a long text this is
 * (1 based); ours too. Null for a text of one window: its input is the same
 * as before windows, so its kept answer and its pin stay.
 */
export function buildExtractorInput(
  workerSystemPrompt: string | null | undefined,
  node: { title: string; type: string },
  body: string,
  fence = backgroundFence(),
  pdfKind: string | null = null,
  part: { index: number; count: number } | null = null,
): { system: string; user: string } {
  const tableHint = kindHintOf(node, pdfKind);
  const partHint = part
    ? `This text is long, so it is read in ${part.count} parts, in order. This is part ${part.index} of ${part.count}. Give the facts, the entities and the relations of this part, and a summary of this part. A long document holds many specifics a person may ask about later: keep each specific value of this part as its own fact, with what it is for (a number with its unit, a limit, a time or a date, and who must do or approve what), at most 25 facts, the ones a person is most likely to ask about.\n\n`
    : '';
  // The node's title and text came from outside (an email subject and body,
  // a fetched page, an upload's filename, other people's words): both are
  // fenced (markers carrying a per-call nonce), their forged markers
  // defanged, and the system prompt says what the fence means.
  // The type and the table hint are ours and stay outside.
  return {
    system: withFenceNote(workerSystemPrompt || DEFAULT_EXTRACTOR_PROMPT, fence),
    user: `Type: ${node.type}\n\n${tableHint}${partHint}${fence.wrap(`Title: ${node.title}\n\nBody:\n${body}`)}`,
  };
}

/**
 * Whether the model step reuses a table's summary instead of calling the
 * model: a table that keeps a summary (hasSummary: an empty one is none, so
 * an empty summary runs the model). The gate admits such a table with an
 * 'embed' stamp before the key pre-flight, so this path needs no key and no chat adapter.
 */
export function reusesTableSummary(
  node: { readonly type: string },
  existingData: Record<string, unknown>,
): boolean {
  return node.type === 'table' && hasSummary(existingData);
}

/** What one model call of the extract needs. */
type ExtractCall = {
  node: typeof nodes.$inferSelect;
  ownerId: string;
  worker: AiWorker;
  routes: ChatRoutes;
  params: ExtractorParams;
  pdfKind: string | null;
};

/**
 * Run the extractor LLM over the node body and return the parsed output
 * (summary + facts + entities + relations). Two paths: a shape-unchanged table
 * REUSES its committed summary (no LLM spend), everything else calls the model.
 *
 * The model reads all of the body (the memory audit of 2026-11-28), up to
 * MODEL_TEXT_MAX_CHARS, whose cut the caller records. A body of one window
 * (BODY_MAX_CHARS or less) is one call, as it always was. A longer body is one
 * call for each window, in order, each its own `llm_extract` step with its
 * kept answer; their facts, entities and relations are joined
 * (mergeExtractorParts), and one more call (`llm_summary`) makes one summary
 * from the part summaries. Every call is a paid call of the same admitted
 * extract: the gates, the provider's waits and the kept answers hold for each,
 * and the facts go to the same fact pass and its cost cap.
 */
export async function runExtractorModel(
  node: typeof nodes.$inferSelect,
  ownerId: string,
  worker: AiWorker,
  routes: ChatRoutes,
  params: ExtractorParams,
  body: string,
  existingData: Record<string, unknown>,
): Promise<ExtractorOutput & { model?: string; readChars?: number }> {
  // Shape-hash gate (Tables v2 §6): commitTable KEEPS data.summary when
  // only cell values changed (schema fingerprint unchanged) and clears it
  // when the shape changed. A table arriving here WITH a summary is
  // therefore a cell-edit re-index: reuse the summary, skip the LLM, and
  // refresh only the deterministic layers (profile chunks + embedding).
  if (reusesTableSummary(node, existingData)) {
    return await step(
      {
        name: 'reuse_summary',
        kind: 'compute',
        input: {
          reason: 'table shape unchanged — commit kept the summary; LLM pass skipped',
        },
      },
      async (h) => {
        const kept = keptModelLayer(existingData);
        h.setOutput({ summary_chars: kept.summary.length, entities: kept.entities.length });
        return kept;
      },
    );
  }

  const call: ExtractCall = {
    node,
    ownerId,
    worker,
    routes,
    params,
    pdfKind: await pdfKindFactOf(node),
  };
  // An answer that does not parse twice (a window of a long text, or a text
  // of one window; the second ask says the first did not parse) takes the path of a Table that keeps its summary
  // (`reused`): no fact is retired and no relation edge is rebuilt, and no
  // window after it is asked. The summary and the entity names are those
  // on the item, which an edit or a read again has cleared, so they are
  // most often empty. The text and the passages are still written, and the
  // caller records that the model read none of the text (readChars 0). A
  // new read asks again.
  const windows = textWindows(body);
  const parts: Array<ExtractorOutput & { model: string }> = [];
  for (let i = 0; i < windows.length; i++) {
    const part = windows.length > 1 ? { index: i + 1, count: windows.length } : null;
    let got = await extractWindow(call, windows[i]!, part);
    // An answer that does not parse is most often a small slip (a stray
    // comma, a bad escape): ask once more, saying so (RETRY_NOTE). One part
    // of 42 that slipped once threw away the read of all of them.
    if (!got.parsed) got = await extractWindow(call, windows[i]!, part, true);
    if (!got.parsed) {
      log('extractor').warn(
        `node ${node.id}: ${part ? `part ${part.index} of ${part.count}` : 'the answer'} did not parse; no fact is retired and no window after it is asked`,
      );
      return { ...keptModelLayer(existingData), readChars: 0 };
    }
    parts.push(got.output);
  }
  if (parts.length === 1) return { ...parts[0]!, readChars: windows[0]!.length };
  const merged = mergeExtractorParts(parts);
  // One summary of the parts when two or more parts gave one; one part's
  // own summary is the summary, with no call.
  const summaries = parts.map((p) => p.summary).filter(Boolean);
  const summary =
    summaries.length > 1 ? await summarizeParts(call, summaries) : (summaries[0] ?? '');
  return {
    ...merged,
    summary: summary || merged.summary,
    // The summary is the text worker's, also when a canvas's first window
    // went to the vision worker with its picture.
    model: worker.model,
    readChars: body.length,
  };
}

/**
 * The model layer as the read before left it, for a read that calls no
 * model (a Table that keeps its summary) or whose model gave no answer that
 * parses: its summary, its entities by name, and no facts or edges, marked
 * `reused` so the read changes and retires none of them.
 */
function keptModelLayer(existingData: Record<string, unknown>): ExtractorOutput {
  const entities = (Array.isArray(existingData.entities) ? existingData.entities : [])
    .filter((n): n is string => typeof n === 'string')
    .map((name) => ({ name, kind: 'unknown' }));
  return {
    summary: hasSummary(existingData) ? String(existingData.summary) : '',
    facts: [],
    entities,
    relations: [],
    reused: true,
  };
}

/** Said after the item's text when a window is asked again because its
 *  answer did not parse. Ours, so outside the fence. It is part of what is
 *  asked, so the second ask has its own kept answer (a wait's try again
 *  takes it, and pays for neither ask twice). */
export const RETRY_NOTE =
  '\n\nYour answer before to this same text was not valid JSON. Answer with one valid JSON object only, in the form the system prompt gives.';

/**
 * One extractor call over one window of the body, in its own `llm_extract`
 * step. A canvas sends its picture with its first window only. `retry`: the
 * second ask of a window whose first answer did not parse (RETRY_NOTE).
 */
async function extractWindow(
  call: ExtractCall,
  body: string,
  part: { index: number; count: number } | null,
  retry = false,
): Promise<{ output: ExtractorOutput & { model: string }; parsed: boolean }> {
  const { node, ownerId, worker, routes, params, pdfKind } = call;
  const note = retry ? RETRY_NOTE : '';
  const built = buildExtractorInput(worker.systemPrompt, node, body, undefined, pdfKind, part);
  const systemPrompt = built.system;
  const userPayload = built.user + note;
  return await step(
    {
      name: 'llm_extract',
      kind: 'llm_call',
      input: {
        model: worker.model,
        provider: worker.provider,
        // Surface everything the LLM saw. No per-field char caps —
        // the global truncateJson budget (64KB) catches truly
        // runaway bodies and the node itself lives in /files for
        // larger reads. Operators want the full preview when
        // debugging "what did the extractor actually read?".
        title: node.title,
        node_type: node.type,
        ...(part ? { part: part.index, parts: part.count } : {}),
        ...(retry ? { retry: true } : {}),
        body_chars: body.length,
        body_preview: body,
      },
    },
    async (h) => {
      // A canvas: the one call goes to the vision worker with its
      // picture when one is wired, else the text call (Journal v3 J9,
      // present-picture.ts). Never both, never a picture to a text model.
      const picture = part && part.index > 1 ? null : await presentPictureForPass(node, ownerId);
      // The answer of this same ask, kept before (a try again after a
      // wait, an embed's "not now"): taken, no call. The key is what the
      // model is asked, built again with a fixed fence (the call's own
      // nonce is new each call), so a change to the prompt is a new ask.
      const asked = buildExtractorInput(
        worker.systemPrompt,
        node,
        body,
        backgroundFence(ANSWER_KEY_NONCE),
        pdfKind,
        part,
      );
      const key = answerKey('extractor', [
        routes.primary.provider,
        routes.primary.model,
        asked.system,
        asked.user + note,
        params.temperature ?? null,
        params.max_tokens ?? null,
        params.top_p ?? null,
        picture ? bytesKey(picture.png) : null,
      ]);
      let r = await keptAnswer<{ text: string; model: string | null }>(key);
      if (!r) {
        const got = picture
          ? await extractWithPicture(ownerId, systemPrompt, userPayload, picture, params)
          : await chatComplete(ownerId, routes, systemPrompt, userPayload, params);
        r = { text: got.text, model: got.model ?? null };
        // Kept before anything after it (the embeds) can wait. A reply
        // that does not parse to JSON is taken only by a wait's try
        // again (answer-cache.ts): a fresh job asks again.
        await keepAnswer('extractor', key, r, extractorReplyIsJson(r.text));
      }
      const model = (picture && r.model) || worker.model;
      const result = parseExtractorOutput(r.text, { nodeId: node.id, model });
      // Capture the full model output — summary, all entities,
      // all facts. truncateJson at the tracing layer will only
      // bite if the combined JSON exceeds 64KB, which is
      // generous for normal extractor outputs.
      h.setOutput({
        model,
        picture: Boolean(picture),
        summary: result.summary,
        entity_count: result.entities.length,
        entities: result.entities.map((e) => ({
          name: e.name,
          kind: e.kind ?? 'unknown',
        })),
        fact_count: result.facts.length,
        facts: result.facts.map((f) => f.content),
      });
      return { output: { ...result, model }, parsed: extractorReplyIsJson(r.text) };
    },
  );
}

/**
 * The parts of a long text as one output: every fact, entity and relation of
 * every part, in order, each once (a fact by its text, an entity by its name,
 * a relation by its three names; case and outer spaces do not count, and the
 * first one wins). The summary is the first part's that is not empty: the
 * summary call (summarizeParts) replaces it, and it stays only when that
 * call gives none. Pure, so the join can be pinned.
 */
export function mergeExtractorParts(parts: readonly ExtractorOutput[]): ExtractorOutput {
  const key = (s: string) => s.trim().toLowerCase();
  const once = <T>(items: T[], keyOf: (t: T) => string): T[] => {
    const seen = new Set<string>();
    return items.filter((t) => {
      const k = keyOf(t);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  return {
    summary: parts.find((p) => p.summary)?.summary ?? '',
    facts: once(
      parts.flatMap((p) => p.facts),
      (f) => key(f.content),
    ),
    entities: once(
      parts.flatMap((p) => p.entities),
      (e) => key(e.name),
    ),
    relations: once(
      parts.flatMap((p) => p.relations),
      (r) => `${key(r.subject)}\u0000${r.relation}\u0000${key(r.object)}`,
    ),
  };
}

/**
 * The model input of the summary of a long text: the part summaries,
 * numbered in order, fenced as untrusted (a model wrote them from text that
 * came from outside), with a PDF's kind line (pdfKindHintOf).
 * Pure, so the prompt can be pinned.
 */
export function buildSummaryOfPartsInput(
  node: { title: string; type: string },
  summaries: readonly string[],
  fence = backgroundFence(),
  pdfKind: string | null = null,
): { system: string; user: string } {
  const list = summaries.map((s, i) => `${i + 1}. ${s}`).join('\n');
  return {
    system: withFenceNote(SUMMARY_OF_PARTS_PROMPT, fence),
    user: `Type: ${node.type}\n\n${pdfKindHintOf(pdfKind)}${fence.wrap(`Title: ${node.title}\n\nPart summaries:\n${list}`)}`,
  };
}

/**
 * One summary of a long text from its part summaries: one more call through
 * the extractor's text routes, in its own `llm_summary` step, with its kept
 * answer. '' when the model gives none (the caller keeps a part's summary).
 */
async function summarizeParts(call: ExtractCall, summaries: readonly string[]): Promise<string> {
  const { node, ownerId, worker, routes, params, pdfKind } = call;
  const { system, user } = buildSummaryOfPartsInput(node, summaries, undefined, pdfKind);
  return await step(
    {
      name: 'llm_summary',
      kind: 'llm_call',
      input: { model: worker.model, provider: worker.provider, parts: summaries.length, user },
    },
    async (h) => {
      const asked = buildSummaryOfPartsInput(
        node,
        summaries,
        backgroundFence(ANSWER_KEY_NONCE),
        pdfKind,
      );
      const key = answerKey('extractor', [
        routes.primary.provider,
        routes.primary.model,
        asked.system,
        asked.user,
        params.temperature ?? null,
        params.max_tokens ?? null,
        params.top_p ?? null,
      ]);
      let r = await keptAnswer<{ text: string; model: string | null }>(key);
      if (!r) {
        const got = await chatComplete(ownerId, routes, system, user, params);
        r = { text: got.text, model: got.model ?? null };
        await keepAnswer('extractor', key, r, extractorReplyIsJson(r.text));
      }
      const summary = parseExtractorOutput(r.text, {
        nodeId: node.id,
        model: worker.model,
      }).summary;
      h.setOutput({ summary });
      return summary;
    },
  );
}
