/**
 * The recording point (docs/spend-recording.md): every adapter the
 * registry hands out is wrapped here, per capability, so each provider call
 * that returns writes its usage through the one recorder (@mantle/tracing
 * recordUsage). Callers record nothing by hand; which trace and step the
 * usage lands on comes from context.
 *
 * A call that throws records nothing (no usage came back). The chat wrapper
 * sits OUTSIDE the retry wrapper, so a call retried three times is one
 * recording: the attempt that answered.
 *
 * The same wrappers are where the box policy's model check runs
 * (model-policy.ts): before each call, so a blocked provider or model is
 * refused before a byte leaves the box, on every capability.
 *
 * Recording never costs a call its result: every recording, from reading the
 * result and the options to the recorder itself, runs inside `record`, which
 * swallows and logs any throw. A paid result is always returned, so a broken
 * recording can never turn into a retry that pays again.
 */
import { errorMessage } from '@mantle/std';
import { assertModelAllowed } from './model-policy';
import { recordUsage, type ProviderUsage, type SpendCapability } from '@mantle/tracing';
import type {
  ChatDispatcher,
  ChatOptions,
  ChatResult,
  ChatStreamSink,
  DecisionDispatcher,
  EmbeddingDispatcher,
  ImageGenDispatcher,
  RerankDispatcher,
  SttDispatcher,
  TtsDispatcher,
  VisionDispatcher,
  VisionExtractOptions,
  VisionExtractResult,
  VisionParsePdfOptions,
} from './types';

/** Record one call's usage, built by `build` after the call returned. Never
 *  throws: a throw while building or recording is logged and dropped. */
export function record(build: () => ProviderUsage): void {
  try {
    recordUsage(build());
  } catch (err) {
    console.error(`[voice] record spend: ${errorMessage(err)}`);
  }
}

/**
 * The provider and capability pairs whose adapter returns the provider's own
 * billed cost with every answer, so the call needs no row in the price table
 * (@mantle/tracing pricing.ts). `openrouter-cost.test.ts` holds every pair
 * to it with a made-up reply; the shipped-defaults test
 * (server/web/lib/system-manifest) asks for a price row for any shipped
 * model outside this list. OpenRouter speech is not here: its reply is raw
 * audio with no cost. `research` is the research tool's own OpenRouter call
 * (captureLlmUsage). Mammouth is not here either: its adapter prices the
 * models of its own catalog, not every answer.
 */
export const REPORTS_COST: Readonly<Record<string, readonly SpendCapability[]>> = {
  openrouter: ['chat', 'decision', 'embedding', 'vision', 'image_gen', 'stt', 'research', 'rerank'],
};

/** A result's reported cost, as the usage field. */
function reported(r: { reportedCostUsd?: number }): { reportedCostUsd?: number } {
  return r.reportedCostUsd !== undefined ? { reportedCostUsd: r.reportedCostUsd } : {};
}

function recordChat(provider: string, opts: ChatOptions, r: ChatResult): void {
  record(() => ({
    capability: 'chat',
    provider,
    model: r.model || opts.model,
    priceAs: [opts.model, r.model],
    inputTokens: r.tokensIn ?? 0,
    outputTokens: r.tokensOut ?? 0,
    cacheReadTokens: r.cacheReadTokens ?? 0,
    ...(r.cacheWriteTokens ? { cacheWriteTokens: r.cacheWriteTokens } : {}),
    ...reported(r),
  }));
}

/** One vision call's usage. Exported for ./vision-images.ts, whose
 *  several-image call is not on a dispatcher. */
export function recordVision(
  provider: string,
  opts: VisionExtractOptions,
  r: VisionExtractResult,
): void {
  record(() => ({
    capability: 'vision',
    provider,
    // The configured id, as the vision workers always recorded it.
    model: opts.model || r.model,
    priceAs: [opts.model, r.model],
    inputTokens: r.tokensIn ?? 0,
    outputTokens: r.tokensOut ?? 0,
    ...reported(r),
  }));
}

/** A vision call that timed out: no usage came back, but the provider may
 *  still bill it, so the attempt is recorded with no tokens and no cost,
 *  marked timed out. Exported for ./vision-images.ts. */
export function recordVisionTimeout(provider: string, opts: VisionExtractOptions): void {
  record(() => ({
    capability: 'vision',
    provider,
    model: opts.model ?? '',
    priceAs: [opts.model],
    inputTokens: 0,
    outputTokens: 0,
    timedOut: true,
  }));
}

const wrapped = new WeakMap<object, object>();

function once<T extends object>(adapter: T, wrap: (a: T) => T): T {
  const hit = wrapped.get(adapter);
  if (hit) return hit as T;
  const made = wrap(adapter);
  wrapped.set(adapter, made);
  return made;
}

export function recordingChat(adapter: ChatDispatcher): ChatDispatcher {
  return once(adapter, (a) => {
    const chat = async (opts: ChatOptions): Promise<ChatResult> => {
      assertModelAllowed('chat', a.providerId, opts.model, opts.baseUrl);
      const r = await a.chat(opts);
      recordChat(a.providerId, opts, r);
      return r;
    };
    const inner = a.chatStream?.bind(a);
    const chatStream = inner
      ? async (opts: ChatOptions, onDelta: ChatStreamSink): Promise<ChatResult> => {
          assertModelAllowed('chat', a.providerId, opts.model, opts.baseUrl);
          const r = await inner(opts, onDelta);
          recordChat(a.providerId, opts, r);
          return r;
        }
      : undefined;
    return { ...a, chat, ...(chatStream ? { chatStream } : {}) };
  });
}

export function recordingDecision(adapter: DecisionDispatcher): DecisionDispatcher {
  return once(adapter, (a) => ({
    ...a,
    decide: async (opts) => {
      assertModelAllowed('decision', a.providerId, opts.model);
      const r = await a.decide(opts);
      record(() => ({
        capability: 'decision',
        provider: a.providerId,
        model: r.model || opts.model,
        priceAs: [opts.model, r.model],
        inputTokens: r.tokensIn ?? 0,
        outputTokens: r.tokensOut ?? 0,
        cacheReadTokens: 0,
        ...reported(r),
      }));
      return r;
    },
  }));
}

export function recordingRerank(adapter: RerankDispatcher): RerankDispatcher {
  return once(adapter, (a) => ({
    ...a,
    rerank: async (opts) => {
      assertModelAllowed('rerank', a.providerId, opts.model);
      const r = await a.rerank(opts);
      record(() => ({
        capability: 'rerank',
        provider: a.providerId,
        model: opts.model,
        priceAs: [opts.model, r.model],
        inputTokens: r.tokensIn ?? 0,
        outputTokens: 0,
        ...reported(r),
      }));
      return r;
    },
  }));
}

export function recordingEmbedding(adapter: EmbeddingDispatcher): EmbeddingDispatcher {
  return once(adapter, (a) => ({
    ...a,
    embed: async (req) => {
      assertModelAllowed('embedding', a.providerId, req.model, req.baseUrl);
      const r = await a.embed(req);
      record(() => ({
        capability: 'embedding',
        provider: a.providerId,
        model: req.model,
        priceAs: [req.model, r.model],
        inputTokens: r.tokensIn ?? 0,
        outputTokens: 0,
        ...reported(r),
      }));
      return r;
    },
  }));
}

export function recordingVision(adapter: VisionDispatcher): VisionDispatcher {
  return once(adapter, (a) => {
    const extractDocument = a.extractDocument?.bind(a);
    const parsePdf = a.parsePdf?.bind(a);
    return {
      ...a,
      extract: async (image, opts) => {
        assertModelAllowed('vision', a.providerId, opts.model);
        const r = await a.extract(image, opts);
        recordVision(a.providerId, opts, r);
        return r;
      },
      ...(extractDocument
        ? {
            extractDocument: async (doc: Buffer, opts: VisionExtractOptions) => {
              assertModelAllowed('vision', a.providerId, opts.model);
              const r = await extractDocument(doc, opts);
              recordVision(a.providerId, opts, r);
              return r;
            },
          }
        : {}),
      ...(parsePdf
        ? {
            parsePdf: async (pdf: Buffer, opts: VisionParsePdfOptions) => {
              assertModelAllowed('vision', a.providerId, opts.model);
              const r = await parsePdf(pdf, opts);
              // The parser's fee is in the billed cost (reportedCostUsd).
              recordVision(a.providerId, { ...opts, mimeType: 'application/pdf', prompt: '' }, r);
              return r;
            },
          }
        : {}),
    };
  });
}

export function recordingImageGen(adapter: ImageGenDispatcher): ImageGenDispatcher {
  return once(adapter, (a) => ({
    ...a,
    generate: async (opts) => {
      assertModelAllowed('image_gen', a.providerId, opts.model);
      const r = await a.generate(opts);
      record(() => ({
        capability: 'image_gen',
        provider: a.providerId,
        model: r.model || opts.model || '',
        units: { kind: 'images', count: 1 },
        ...reported(r),
      }));
      return r;
    },
  }));
}

export function recordingTts(adapter: TtsDispatcher): TtsDispatcher {
  return once(adapter, (a) => ({
    ...a,
    synthesize: async (opts) => {
      assertModelAllowed('tts', a.providerId, opts.model);
      const r = await a.synthesize(opts);
      record(() => ({
        capability: 'tts',
        provider: a.providerId,
        model: r.model || opts.model || '',
        units: { kind: 'characters', count: opts.text.length },
      }));
      return r;
    },
  }));
}

export function recordingStt(adapter: SttDispatcher): SttDispatcher {
  return once(adapter, (a) => ({
    ...a,
    transcribe: async (audio, opts) => {
      assertModelAllowed('stt', a.providerId, opts.model);
      const r = await a.transcribe(audio, opts);
      record(() => ({
        capability: 'stt',
        provider: a.providerId,
        model: r.model || opts.model || '',
        ...(typeof r.durationSeconds === 'number'
          ? { units: { kind: 'audio_seconds' as const, count: r.durationSeconds } }
          : {}),
        ...reported(r),
      }));
      return r;
    },
  }));
}
