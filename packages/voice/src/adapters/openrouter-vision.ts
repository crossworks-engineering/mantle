/**
 * OpenRouter vision adapter — image OCR (`extract`) AND native PDF
 * (`extractDocument`) through OpenRouter's OpenAI-compatible chat endpoint.
 *
 * Why this matters: with only an OpenRouter key, the whole text+vision brain
 * is functional — chat (responder/extractor/summarizer/reflector), embeddings,
 * and now image + document extraction all route through OR. (TTS/STT/image-gen
 * still need a direct provider — OR doesn't proxy audio or image generation.)
 *
 * - `extract(image)`: a single user turn with an `image_url` content block,
 *   exactly like the chat adapter's vision turns.
 * - `extractDocument(pdf)`: a `file` content block + OR's `file-parser` plugin
 *   with `engine: 'native'`, so OR hands the PDF to a model that reads it
 *   natively (Claude/Gemini). Non-native models error → the caller rasterizes.
 *
 * Raw fetch (not the SDK) so we control the multimodal content shape directly;
 * mirrors the openai-compat dialect OR speaks. Auth + attribution headers match
 * openrouter-chat so OR's dashboard sees one fingerprint.
 */

import type {
  VisionDispatcher,
  VisionExtractOptions,
  VisionExtractResult,
  VisionModelInfo,
  VisionParsePdfOptions,
  ProviderCredential,
} from './types';
import type { DiscoveryResult } from '../discover';
import { OPENROUTER_BASE_URL, OPENROUTER_VISION_MODELS } from '../catalogs/openrouter';
import { errorMessage, PROVIDER_TIMEOUTS, ProviderHttpError } from '@mantle/std';
import { providerFetch } from './provider-fetch';
import { log } from '@mantle/tracing';
import { reportedCost } from './reported-cost';

const DEFAULT_MODEL = 'anthropic/claude-sonnet-5';

type OrChatResponse = {
  model?: string;
  choices?: Array<{
    message?: { content?: unknown; annotations?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
};

/**
 * The parsed text of the file annotations of a reply (OpenRouter's PDF
 * parser: `message.annotations[]`, each `{type: 'file', file: {content: [
 * {type: 'text', text}, ...]}}`), joined in order. Pictures the parser cut
 * out are left out.
 */
export function fileAnnotationText(annotations: unknown): string {
  if (!Array.isArray(annotations)) return '';
  const parts: string[] = [];
  for (const a of annotations) {
    if (!a || typeof a !== 'object' || (a as { type?: unknown }).type !== 'file') continue;
    const content = (a as { file?: { content?: unknown } }).file?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) {
      if (c && typeof c === 'object' && (c as { type?: unknown }).type === 'text') {
        const t = (c as { text?: unknown }).text;
        if (typeof t === 'string') parts.push(t);
      }
    }
  }
  return parts.join('\n');
}

/** OpenRouter's list fee of its `mistral-ocr` PDF parser: $2 per 1,000
 *  pages ($2.20 in the US region). The cost of a call whose model refused
 *  after the parse: the parser is billed all the same, and the error
 *  reports no cost. The one place this fee is written. */
export const MISTRAL_OCR_PAGE_USD = 0.002;

/** The parsed text an OpenRouter error body carries for a file the parser
 *  read before the model failed (`error.metadata.file_annotations`). */
function errorAnnotationText(body: string | undefined): string {
  if (!body) return '';
  try {
    const parsed = JSON.parse(body) as { error?: { metadata?: { file_annotations?: unknown } } };
    return fileAnnotationText(parsed.error?.metadata?.file_annotations).trim();
  } catch {
    return '';
  }
}

/** The provider's error code in an OpenRouter error body (`error.code`), or
 *  `none`; never any other part of the body. */
function errorCodeOf(body: string | undefined): string {
  try {
    const code = (JSON.parse(body ?? '') as { error?: { code?: unknown } }).error?.code;
    return typeof code === 'string' || typeof code === 'number' ? String(code) : 'none';
  } catch {
    return 'none';
  }
}

function headers(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    'HTTP-Referer': 'https://mantle-ai.tech',
    'X-Title': 'Mantle',
    'Content-Type': 'application/json',
  };
}

/** message.content can be a string or an array of blocks — concatenate text. */
function replyText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) =>
        c &&
        typeof c === 'object' &&
        'text' in c &&
        typeof (c as { text?: unknown }).text === 'string'
          ? (c as { text: string }).text
          : '',
      )
      .join('');
  }
  return '';
}

async function post(
  apiKey: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<VisionExtractResult & { _model: string; finishReason?: string; annotations?: unknown }> {
  const res = await providerFetch(
    `${OPENROUTER_BASE_URL}/chat/completions`,
    {
      method: 'POST',
      headers: headers(apiKey),
      body: JSON.stringify(body),
    },
    { timeoutMs },
  );
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new ProviderHttpError({
      provider: 'openrouter',
      status: res.status,
      body: errBody,
      message: `openrouter-vision ${res.status}: ${errBody.slice(0, 400)}`,
    });
  }
  const parsed = (await res.json()) as OrChatResponse;
  const text = replyText(parsed.choices?.[0]?.message?.content).trim();
  const model = parsed.model || String(body.model);
  const finish = parsed.choices?.[0]?.finish_reason;
  const annotations = parsed.choices?.[0]?.message?.annotations;
  return {
    text,
    model,
    tokensIn: parsed.usage?.prompt_tokens,
    tokensOut: parsed.usage?.completion_tokens,
    _model: model,
    ...(typeof finish === 'string' && finish ? { finishReason: finish } : {}),
    ...reportedCost(parsed.usage),
    ...(annotations !== undefined ? { annotations } : {}),
  };
}

type OrListModelsResponse = {
  data?: Array<{
    id: string;
    name?: string;
    description?: string;
    context_length?: number;
    top_provider?: { context_length?: number };
    pricing?: { prompt?: string; completion?: string };
    architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  }>;
};

function perMillion(v: unknown): number | undefined {
  if (v == null) return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.round(n * 1_000_000 * 10_000) / 10_000 : undefined;
}

/**
 * An image READER accepts pictures and answers in TEXT. Filtering on image
 * INPUT alone (what this did until 2026-09-02) also matched every image
 * GENERATOR — Nano Banana Pro, GPT Image and friends all take an image in —
 * so the vision dropdown offered generators, which bill image-generation
 * tokens and return a picture this adapter's text parser reads as empty.
 * The output side is the decider; routers (`openrouter/auto`) advertise the
 * union of everything they might route to, so they are excluded too.
 */
function isImageReader(
  arch: { input_modalities?: string[]; output_modalities?: string[] } | undefined,
): boolean {
  const inputs = arch?.input_modalities ?? [];
  const outputs = arch?.output_modalities ?? [];
  if (!inputs.includes('image')) return false;
  if (outputs.length === 0) return true; // no output info — trust the input side
  return outputs.includes('text') && !outputs.includes('image');
}

/**
 * What a read returns from a reply: its text, the served model, the usage
 * and the billed cost. The one builder of `extract`, `extractDocument` and
 * the several-image read, so none of them can leave the cost behind (they
 * each built their own until 2026-11-26, and every OpenRouter vision call
 * was priced from the table, most at $0).
 */
function answered(r: Awaited<ReturnType<typeof post>>): ImagesResult {
  return {
    text: r.text,
    model: r.model,
    tokensIn: r.tokensIn,
    tokensOut: r.tokensOut,
    ...(r.finishReason ? { finishReason: r.finishReason } : {}),
    ...(r.reportedCostUsd !== undefined ? { reportedCostUsd: r.reportedCostUsd } : {}),
  };
}

/** The read's temperature when the caller gives one. OpenRouter drops a
 *  setting the served model does not take, so a model that refuses a
 *  temperature (a reasoning model) gets no 400 from it. */
function temperatureOf(opts: VisionExtractOptions): { temperature?: number } {
  return typeof opts.temperature === 'number' ? { temperature: opts.temperature } : {};
}

/** What a several-image request may add: a cap on the model's reasoning
 *  tokens (OpenRouter's `reasoning.max_tokens`, so a thinking model leaves
 *  room in `maxTokens` for the answer itself). */
export type ImagesRequestExtra = { reasoningMaxTokens?: number };

/** A several-image reply, with why the model stopped (`length`: cut off at
 *  the token cap) when the provider says. */
export type ImagesResult = VisionExtractResult & { finishReason?: string };

/**
 * Several images in ONE request: a text block, then each image after its
 * own short caption ("Image 3: ..."), so the model can answer per image.
 * Used through `extractImages` (./vision-images.ts), which records spend.
 */
export async function openrouterExtractImages(
  images: readonly { bytes: Buffer; mimeType: string; caption?: string }[],
  opts: VisionExtractOptions,
  extra: ImagesRequestExtra = {},
): Promise<ImagesResult> {
  if (!opts.apiKey) throw new Error('openrouter-vision: apiKey required');
  if (!images.length || images.some((i) => !i.bytes?.length)) {
    throw new Error('openrouter-vision: an empty image buffer');
  }
  const model = opts.model || DEFAULT_MODEL;
  const content: Record<string, unknown>[] = [{ type: 'text', text: opts.prompt }];
  for (const img of images) {
    if (img.caption) content.push({ type: 'text', text: img.caption });
    content.push({
      type: 'image_url',
      image_url: { url: `data:${img.mimeType};base64,${img.bytes.toString('base64')}` },
    });
  }
  const r = await post(
    opts.apiKey,
    {
      model,
      max_tokens: opts.maxTokens ?? 2000,
      ...temperatureOf(opts),
      ...(extra.reasoningMaxTokens ? { reasoning: { max_tokens: extra.reasoningMaxTokens } } : {}),
      messages: [
        ...(opts.systemPrompt?.trim() ? [{ role: 'system', content: opts.systemPrompt }] : []),
        { role: 'user', content },
      ],
    },
    PROVIDER_TIMEOUTS.visionImages,
  );
  return answered(r);
}

export const openrouterVisionAdapter: VisionDispatcher = {
  providerId: 'openrouter',
  adapterName: 'openrouter-vision',

  async extract(image: Buffer, opts: VisionExtractOptions): Promise<VisionExtractResult> {
    if (!opts.apiKey) throw new Error('openrouter-vision: apiKey required');
    if (!image || image.length === 0) throw new Error('openrouter-vision: empty image buffer');
    const model = opts.model || DEFAULT_MODEL;
    const dataUrl = `data:${opts.mimeType || 'image/jpeg'};base64,${image.toString('base64')}`;
    const r = await post(
      opts.apiKey,
      {
        model,
        max_tokens: opts.maxTokens ?? 2000,
        ...temperatureOf(opts),
        // The least thinking, and none of it sent back: the answer is the
        // text alone (the Scan reader's read was benched so, 2026-12-12).
        ...(opts.leastThinking ? { reasoning: { effort: 'minimal', exclude: true } } : {}),
        messages: [
          ...(opts.systemPrompt?.trim() ? [{ role: 'system', content: opts.systemPrompt }] : []),
          {
            role: 'user',
            content: [
              { type: 'text', text: opts.prompt },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          },
        ],
      },
      opts.timeoutMs ?? PROVIDER_TIMEOUTS.vision,
    );
    return answered(r);
  },

  async extractDocument(pdf: Buffer, opts: VisionExtractOptions): Promise<VisionExtractResult> {
    if (!opts.apiKey) throw new Error('openrouter-vision: apiKey required');
    if (!pdf || pdf.length === 0) throw new Error('openrouter-vision: empty PDF buffer');
    const model = opts.model || DEFAULT_MODEL;
    const dataUrl = `data:application/pdf;base64,${pdf.toString('base64')}`;
    const r = await post(
      opts.apiKey,
      {
        model,
        max_tokens: opts.maxTokens ?? 8000,
        ...temperatureOf(opts),
        // OR's file-parser plugin: 'native' hands the PDF to the model's own
        // PDF reader (Claude/Gemini). Non-native models error → caller falls
        // back to rasterize → image OCR.
        plugins: [{ id: 'file-parser', pdf: { engine: 'native' } }],
        messages: [
          ...(opts.systemPrompt?.trim() ? [{ role: 'system', content: opts.systemPrompt }] : []),
          {
            role: 'user',
            content: [
              { type: 'text', text: opts.prompt },
              { type: 'file', file: { filename: 'document.pdf', file_data: dataUrl } },
            ],
          },
        ],
      },
      PROVIDER_TIMEOUTS.visionDocument,
    );
    return answered(r);
  },

  async parsePdf(pdf: Buffer, opts: VisionParsePdfOptions): Promise<VisionExtractResult> {
    if (!opts.apiKey) throw new Error('openrouter-vision: apiKey required');
    if (!pdf || pdf.length === 0) throw new Error('openrouter-vision: empty PDF buffer');
    if (!opts.engine) throw new Error('openrouter-vision: a PDF parser engine is required');
    const dataUrl = `data:application/pdf;base64,${pdf.toString('base64')}`;
    // The parser reads the file; the model gets its text (and, if the model
    // takes images, up to 8 pictures the parser cut out) as input, and its
    // answer (16 tokens) is not used. `usage.include` asks for the billed
    // cost, which holds the parser's fee.
    let r: Awaited<ReturnType<typeof post>>;
    try {
      r = await post(
        opts.apiKey,
        {
          model: opts.model,
          max_tokens: opts.maxTokens ?? 16,
          temperature: 0,
          usage: { include: true },
          plugins: [{ id: 'file-parser', pdf: { engine: opts.engine } }],
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Reply OK.' },
                {
                  type: 'file',
                  file: { filename: opts.filename ?? 'page.pdf', file_data: dataUrl },
                },
              ],
            },
          ],
        },
        PROVIDER_TIMEOUTS.visionDocument,
      );
    } catch (err) {
      // The model refused or failed after the parser read the page: the
      // error carries the parsed text (`error.metadata.file_annotations`),
      // and the parser's fee is billed all the same. The text is all the
      // read needs, so it is the answer (finish `error`); with none, the
      // error stands. The error reports no cost: the engine's list fee
      // stands for it (mistral-ocr; none known for another engine).
      if (!(err instanceof ProviderHttpError)) throw err;
      const text = errorAnnotationText(err.body);
      if (!text) throw err;
      // One line, so a carrier that refuses every page is seen: the status
      // and the provider's error code only, never the page or its name.
      log('openrouter-vision').warn(
        `${opts.model} refused after the PDF parse ` +
          `(status ${err.status}, code ${errorCodeOf(err.body)}); the parsed text is the read`,
      );
      return {
        text,
        model: opts.model,
        finishReason: 'error',
        ...(opts.engine === 'mistral-ocr' ? { reportedCostUsd: MISTRAL_OCR_PAGE_USD } : {}),
      };
    }
    return {
      text: fileAnnotationText(r.annotations).trim(),
      model: r.model,
      tokensIn: r.tokensIn,
      tokensOut: r.tokensOut,
      ...(r.finishReason ? { finishReason: r.finishReason } : {}),
      ...(r.reportedCostUsd !== undefined ? { reportedCostUsd: r.reportedCostUsd } : {}),
    };
  },

  async discoverModels({ apiKey }: ProviderCredential): Promise<DiscoveryResult<VisionModelInfo>> {
    try {
      const res = await providerFetch(
        `${OPENROUTER_BASE_URL}/models`,
        {
          headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
        },
        { timeoutMs: PROVIDER_TIMEOUTS.discover },
      );
      if (!res.ok) {
        return {
          available: [...OPENROUTER_VISION_MODELS],
          filtered: false,
          error: `openrouter /models ${res.status}`,
        };
      }
      const parsed = (await res.json()) as OrListModelsResponse;
      const vision: VisionModelInfo[] = (parsed.data ?? [])
        .filter((m) => isImageReader(m.architecture))
        .map((m) => ({
          id: m.id,
          label: m.name || m.id,
          description: m.description || `OpenRouter route: ${m.id}`,
          contextTokens: m.top_provider?.context_length ?? m.context_length,
          inputPricePer1M: perMillion(m.pricing?.prompt),
          outputPricePer1M: perMillion(m.pricing?.completion),
        }));
      return {
        available: vision.length > 0 ? vision : [...OPENROUTER_VISION_MODELS],
        filtered: vision.length > 0,
        error: null,
      };
    } catch (err) {
      return {
        available: [...OPENROUTER_VISION_MODELS],
        filtered: false,
        error: errorMessage(err),
      };
    }
  },

  staticCatalog() {
    return OPENROUTER_VISION_MODELS;
  },
};
