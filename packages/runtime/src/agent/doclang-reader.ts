/**
 * The DocLang reader (docs/ai-workers.md, "The DocLang reader"): one page
 * picture in; its DocLang document, the model and whether the answer was cut
 * out, from the brain's `doclang_reader` worker (IBM Granite Docling V2).
 * Only the Agent pdf-doclang-read asks it, on demand
 * (server/api/src/agent/extract/pipeline-ask.ts holds the guards).
 *
 * The route is the worker's: any chat provider, in practice `custom` (an
 * OpenAI-compatible `/chat/completions` at the worker's Base URL, with its
 * key). Today that is a Hugging Face Inference Endpoint that runs vLLM;
 * later it can be our own GPU box, with no change here. Nothing in this file
 * is particular to a host.
 *
 * The request is the model card's: the picture, then the fixed prompt
 * `<doclang>` (the whole page, with each element's box), temperature 0, an
 * answer cap of 16,384 tokens, and `skip_special_tokens: false`, or vLLM
 * drops the table and box tokens. The answer is kept as it is: the parser
 * (@mantle/content doclang.ts) reads it later, so a better parse costs no
 * model call.
 *
 * One call a page. A provider's "not now" (a 503 while the endpoint wakes
 * from zero, a 429, no credit: @mantle/std provider-wait.ts) is no answer:
 * `wait` says so, and the caller's run waits and asks again later. A paid
 * answer is kept before it is returned (@mantle/db answer-cache.ts), so a
 * try again pays nothing twice. The chat adapter records the call's spend
 * on the trace step in context (docs/spend-recording.md). With no worker
 * nothing is called (`attempted: false`, `model: null`).
 */
import { resolveDefaultWorker } from '@mantle/api-keys';
import { bumpWorkerUsage } from '@mantle/db';
import { answerKey, bytesKey, keepAnswer, keptAnswer } from '@mantle/db/answer-cache';
import { getChatAdapter } from '@mantle/voice';
import { providerWaitOf, publicProviderErrorMessage, type ProviderWait } from '@mantle/std';

/** The prompt of a whole page: every element with its type, box and
 *  content (the model card). Exact: no other text, no task list. */
export const DOCLANG_PROMPT = '<doclang>';

/** The answer cap, in tokens: the model card's. A page past it is cut. */
export const DOCLANG_MAX_TOKENS = 16_384;

/** The sampling of a read: none (the model card's temperature 0). */
export const DOCLANG_TEMPERATURE = 0;

/** The extra field of the request: keep the special tokens (the boxes, the
 *  table cells). */
export const DOCLANG_REQUEST_EXTRA: Readonly<Record<string, unknown>> = {
  skip_special_tokens: false,
};

export type DoclangReaderResult = {
  /** True when the provider answered (the text may still be empty). */
  ran: boolean;
  /** True when a call went out (it may have failed and may be billed). */
  attempted: boolean;
  /** The DocLang as the model wrote it; '' with no answer. */
  text: string;
  /** The answer stopped at the cap: the page is read in part. */
  cut: boolean;
  /** The model that answered; null when the brain has no worker. */
  model: string | null;
  /** Why there is no text, or why the call did not run. */
  note: string | null;
  tokensIn?: number;
  tokensOut?: number;
  /** The provider said "not now": no answer, try again later. Only with
   *  `ran: false`. */
  wait?: ProviderWait;
};

/** The answer as kept (@mantle/db answer-cache.ts). */
type KeptRead = {
  text: string;
  cut: boolean;
  model: string;
  tokensIn?: number;
  tokensOut?: number;
};

const notRun = (note: string, model: string | null, attempted = false): DoclangReaderResult => ({
  ran: false,
  attempted,
  text: '',
  cut: false,
  model,
  note,
});

/**
 * Read one page picture (PNG, JPEG or WebP) with the brain's DocLang
 * reader. `input`: what the picture is, for the kept answer's key (default:
 * the sha256 of `bytes`). Never throws for a provider failure.
 */
export async function runDoclangReader(opts: {
  ownerId: string;
  bytes: Buffer;
  mimeType: string;
  input?: string;
}): Promise<DoclangReaderResult> {
  if (!opts.bytes?.length) return notRun('No page to read.', null);
  const route = await resolveDefaultWorker(
    opts.ownerId,
    'doclang_reader',
    (w) => getChatAdapter(w.provider) !== null,
  );
  if (!route.ok) {
    if (route.why === 'none') return notRun('No DocLang reader worker.', null);
    if (route.why === 'no_key') {
      return notRun(`DocLang reader worker '${route.worker.slug}' has no key.`, null);
    }
    return notRun(
      route.why === 'unusable'
        ? `DocLang reader provider '${route.worker.provider}' has no chat adapter.`
        : `DocLang reader worker '${route.worker.slug}' api_key could not be decrypted.`,
      route.worker.model,
    );
  }
  const { worker, credential } = route;
  const adapter = getChatAdapter(worker.provider)!;
  // The host is part of what was asked: a new endpoint reads again.
  const key = answerKey('doclang_reader', [
    worker.provider,
    worker.model,
    worker.baseUrl ?? '',
    DOCLANG_PROMPT,
    DOCLANG_MAX_TOKENS,
    opts.input ?? bytesKey(opts.bytes),
  ]);
  const resultOf = (a: KeptRead): DoclangReaderResult => ({
    ran: true,
    attempted: true,
    text: a.text,
    cut: a.cut,
    model: a.model,
    note: a.text ? null : 'DocLang reader returned no text.',
    ...(a.tokensIn !== undefined ? { tokensIn: a.tokensIn } : {}),
    ...(a.tokensOut !== undefined ? { tokensOut: a.tokensOut } : {}),
  });
  const kept = await keptAnswer<KeptRead>(key);
  if (kept) return resultOf(kept);
  try {
    const r = await adapter.chat({
      ...credential,
      model: worker.model,
      ...(worker.baseUrl ? { baseUrl: worker.baseUrl } : {}),
      ...(worker.viaTailnet ? { viaTailnet: true } : {}),
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image_url',
              imageUrl: { url: `data:${opts.mimeType};base64,${opts.bytes.toString('base64')}` },
            },
            { type: 'text', text: DOCLANG_PROMPT },
          ],
        },
      ],
      temperature: DOCLANG_TEMPERATURE,
      maxTokens: DOCLANG_MAX_TOKENS,
      extra: { ...DOCLANG_REQUEST_EXTRA },
    });
    void bumpWorkerUsage(worker.id);
    const answer: KeptRead = {
      text: r.text ?? '',
      cut: r.finishReason === 'length',
      model: r.model || worker.model,
      ...(r.tokensIn !== undefined ? { tokensIn: r.tokensIn } : {}),
      ...(r.tokensOut !== undefined ? { tokensOut: r.tokensOut } : {}),
    };
    // Kept before it is returned: a try again after a wait pays nothing.
    await keepAnswer('doclang_reader', key, answer, answer.text !== '');
    return resultOf(answer);
  } catch (err) {
    const wait = providerWaitOf(err);
    return {
      ...notRun(
        `DocLang reader failed: ${publicProviderErrorMessage(err, 'doclang-reader')}`,
        worker.model,
        true,
      ),
      ...(wait ? { wait } : {}),
    };
  }
}
