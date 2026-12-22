/**
 * xAI (Grok) static catalog.
 *
 * The xAI docs don't officially publish a /v1/models programmatic
 * listing — operators have to consult the console. We mirror what's
 * documented at https://docs.x.ai/developers/models so the dropdown
 * has rich descriptions and capability flags. The adapter still
 * attempts a live `GET /v1/models` call (the API is OpenAI-compatible
 * so it almost always implements it), and if that succeeds we
 * intersect with this catalog to narrow to "what this key can use."
 *
 * Maintenance: when xAI ships a new Grok variant, add an entry here.
 * Anything missing falls through to plain text-input ("Custom model
 * id — make sure your key has access") rather than blocking the user.
 * `bun run --cwd server/web models:drift` reports what xAI serves that this
 * file doesn't list — grok-4.5 went unlisted long enough to be found by
 * reading @ai-sdk/xai's model union, which is what prompted that task.
 *
 * ⚠️ Pricing here is the SUB-200k-prompt tier. xAI doubles both rates
 * once the prompt crosses 200k tokens, and `ChatModelInfo` carries one
 * rate per direction, so a long-context turn costs twice what the cost
 * dashboard attributes to it. Noted per-model where the window makes
 * that reachable.
 *
 * Pricing reference (August 2026 docs, https://docs.x.ai/docs/models):
 * grok-4.5 = $2.00/$6.00 per 1M, 500k context. grok-4.3 = $1.25/$2.50,
 * 1M context. Older grok-3 variants redirect to grok-4.3 since May 15.
 */

import type { ChatModelInfo } from '../adapters/types';

export const XAI_CHAT_MODELS: readonly ChatModelInfo[] = [
  {
    id: 'grok-4.5',
    label: 'Grok 4.5',
    description:
      "xAI's most capable model. reasoning_effort steers depth here and cannot be disabled. Rates DOUBLE above a 200k-token prompt ($4.00/$12.00), which its 500k window makes easy to reach.",
    contextTokens: 500_000,
    capabilities: ['vision', 'function_calling', 'json_mode', 'reasoning'],
    inputPricePer1M: 2.0,
    outputPricePer1M: 6.0,
  },
  {
    id: 'grok-4.3',
    label: 'Grok 4.3',
    description:
      'Aliased from any deprecated grok-3/4 model id. Rates double above a 200k-token prompt ($2.50/$5.00).',
    contextTokens: 1_000_000,
    capabilities: ['vision', 'function_calling', 'json_mode'],
    inputPricePer1M: 1.25,
    outputPricePer1M: 2.5,
  },
  {
    id: 'grok-4.20-0309-reasoning',
    label: 'Grok 4.20 (reasoning)',
    description:
      'Reasoning variant — depth is fixed by the model id, not steerable with reasoning_effort.',
    contextTokens: 1_000_000,
    capabilities: ['reasoning', 'function_calling', 'json_mode'],
    inputPricePer1M: 1.25,
    outputPricePer1M: 2.5,
  },
  {
    id: 'grok-4.20-0309-non-reasoning',
    label: 'Grok 4.20 (no reasoning)',
    description: 'Faster, cheaper variant of 4.20 without reasoning tokens.',
    contextTokens: 1_000_000,
    capabilities: ['function_calling', 'json_mode'],
    inputPricePer1M: 1.25,
    outputPricePer1M: 2.5,
  },
  {
    id: 'grok-4.20-multi-agent-0309',
    label: 'Grok 4.20 (multi-agent)',
    description:
      '2M context, designed for multi-agent workflows with shared state. reasoning_effort selects the agent COUNT here (4 or 16), not depth.',
    contextTokens: 2_000_000,
    capabilities: ['function_calling', 'json_mode'],
    inputPricePer1M: 1.25,
    outputPricePer1M: 2.5,
  },
  {
    id: 'grok-3',
    label: 'Grok 3 (alias)',
    description:
      'Alias — requests redirect to grok-4.3 and bill at grok-4.3 rates as of May 15, 2026.',
    contextTokens: 1_000_000,
    capabilities: ['vision', 'function_calling'],
    inputPricePer1M: 1.25,
    outputPricePer1M: 2.5,
  },
];

export const XAI_BASE_URL = 'https://api.x.ai/v1';

// ─── xAI TTS (Grok voice) ────────────────────────────────────────────
//
// Endpoint: POST {XAI_BASE_URL}/tts
// Auth:     Authorization: Bearer $XAI_API_KEY
// Body:     {text, voice_id, language, output_format: {codec, sample_rate, bit_rate}}
//
// 5 voices, 20+ languages auto-detected, inline + wrapping speech tags.

import type { AudioTag, WrappingTag } from '../adapters/types';

/** Grok TTS model — xAI publishes "grok-voice-latest" as the alias. */
export const XAI_TTS_MODEL_ID = 'grok-voice-latest';

/** Voice catalog for Grok TTS. 5 voices, gender/character hints from
 *  the xAI launch blog. Operators see these in the worker form. */
export const XAI_TTS_VOICES = [
  { id: 'eve', description: 'female, warm — Grok default' },
  { id: 'ara', description: 'female, clear and bright' },
  { id: 'rex', description: 'male, deep and grounded' },
  { id: 'sal', description: 'male, neutral and friendly' },
  { id: 'leo', description: 'male, animated and energetic' },
] as const;

/**
 * Inline speech tags Grok TTS honours. Square-bracket form, same shape
 * as ElevenLabs's `[laughs]`. Pulled from
 *   https://docs.x.ai/developers/rest-api-reference/inference/voice
 *
 * Wrapping (span-styling) tags live separately — see
 * {@link XAI_WRAPPING_TAGS} below.
 */
export const XAI_AUDIO_TAGS: readonly AudioTag[] = [
  // Reactions / human sounds.
  { tag: '[laugh]', description: 'a hearty laugh', category: 'reaction' },
  { tag: '[chuckle]', description: 'a short, dry amusement', category: 'reaction' },
  { tag: '[giggle]', description: 'a light, playful laugh', category: 'reaction' },
  { tag: '[sigh]', description: 'a resigned or reflective exhale', category: 'reaction' },
  { tag: '[cry]', description: 'a sob or weeping; use rarely', category: 'reaction' },
  { tag: '[tsk]', description: 'a disapproving cluck', category: 'reaction' },
  {
    tag: '[tongue-click]',
    description: 'a sharp tongue cluck — punctuation',
    category: 'reaction',
  },
  { tag: '[lip-smack]', description: 'a soft mouth sound; thoughtful beat', category: 'reaction' },
  { tag: '[hum-tune]', description: 'a short hummed melody', category: 'reaction' },

  // Breath.
  { tag: '[breath]', description: 'a soft audible breath', category: 'reaction' },
  {
    tag: '[inhale]',
    description: 'a sharp inhale; surprise or anticipation',
    category: 'reaction',
  },
  { tag: '[exhale]', description: 'a deliberate exhale; release', category: 'reaction' },

  // Pacing.
  { tag: '[pause]', description: 'a short pause', category: 'cognitive' },
  { tag: '[long-pause]', description: 'a longer pause for emphasis', category: 'cognitive' },
];

/**
 * Returns the tag set for a given Grok TTS model. xAI publishes one
 * voice model today (grok-voice-latest); future variants would branch
 * here.
 */
export function audioTagsForXaiTtsModel(modelId: string): readonly AudioTag[] {
  if (modelId === XAI_TTS_MODEL_ID || modelId === 'grok-voice') {
    return XAI_AUDIO_TAGS;
  }
  return [];
}

/**
 * Wrapping speech tags Grok TTS honours. Angle-bracket pairs that style
 * the whole phrase they surround, e.g. `<whisper>it's a secret</whisper>`.
 * Distinct from the inline `[bracket]` cues above — these apply a
 * delivery style across a span rather than firing at a point.
 *
 * Source: https://docs.x.ai/developers/model-capabilities/audio/text-to-speech
 * (the "speech tags" section — wrapping tags). Keep this list in sync
 * with the docs; the names map directly to `<name>…</name>`.
 */
export const XAI_WRAPPING_TAGS: readonly WrappingTag[] = [
  // Volume.
  { name: 'loud', description: 'speak the wrapped phrase loudly', category: 'volume' },
  { name: 'soft', description: 'speak the wrapped phrase quietly and gently', category: 'volume' },
  {
    name: 'whisper',
    description: 'whisper the wrapped phrase — for secrets / asides',
    category: 'volume',
  },
  // Pitch.
  { name: 'high', description: 'raise the pitch across the wrapped phrase', category: 'pitch' },
  // Pacing.
  { name: 'slow', description: 'slow the delivery of the wrapped phrase down', category: 'pacing' },
  // Style.
  {
    name: 'singing',
    description: 'sing the wrapped phrase rather than speak it; use rarely',
    category: 'style',
  },
];

/**
 * Returns the wrapping-tag set for a given Grok TTS model. Mirrors
 * {@link audioTagsForXaiTtsModel} — one voice model today; future
 * variants branch here.
 */
export function wrappingTagsForXaiTtsModel(modelId: string): readonly WrappingTag[] {
  if (modelId === XAI_TTS_MODEL_ID || modelId === 'grok-voice') {
    return XAI_WRAPPING_TAGS;
  }
  return [];
}

// ─── xAI STT (Grok transcribe) ───────────────────────────────────────
//
// Endpoint: POST {XAI_BASE_URL}/stt
// Auth:     Authorization: Bearer $XAI_API_KEY
// Body:     multipart/form-data — `format`=true, `language`=<iso>, `file` LAST.
// Response: { text }
//
// Accepts WAV, MP3, WebM, OGG, M4A, MP4. 500 MB max per file.
// Docs: https://docs.x.ai/developers/model-capabilities/audio/speech-to-text

import type { SttModelInfo } from '../catalog';

/** xAI publishes a single transcription model today ("grok-stt"
 *  alias). When variants ship, add entries here — the adapter passes
 *  the model id through but xAI's STT API doesn't take a `model` field
 *  in the multipart body. We surface the id for traces only. */
export const XAI_STT_MODELS: readonly SttModelInfo[] = [
  {
    id: 'grok-stt',
    label: 'grok-stt',
    description:
      'xAI Speech-to-Text. Accepts WAV/MP3/WebM/OGG/M4A/MP4 up to 500 MB, returns formatted text.',
    supportsLanguageHint: true,
    supportsTimestamps: false,
  },
] as const;

// ─── xAI Image Generation ────────────────────────────────────────────
//
// Endpoint: POST {XAI_BASE_URL}/images/generations
// Auth:     Bearer
// Body:     OpenAI-compatible (prompt + model + n + response_format).
//           xAI returns urls by default; we request response_format=
//           'b64_json' so the adapter gets bytes uniformly.
//
// Model history:
//   - `grok-2-image-1212` — original launch model, DEPRECATED
//     2026-02-24. The API returns 404 "no longer accessible via the
//     API. Please use grok-imagine-image instead." Removed from this
//     catalog so the dropdown can't suggest it; the adapter
//     translates lingering-config 404s into a migration hint.
//   - `grok-imagine-image` — current model (Feb 2026 →). Same
//     endpoint shape, slightly improved photo-realism.

import type { ImageGenModelInfo } from '../adapters/types';

export const XAI_IMAGE_MODELS: readonly ImageGenModelInfo[] = [
  {
    id: 'grok-imagine-image',
    label: 'Grok Imagine',
    description:
      'xAI image generator (Feb 2026+). Photo-realistic and editorial styles. Reuses your chat key.',
    // Grok Imagine steers by ASPECT RATIO, not pixel size (docs.x.ai, image
    // generation, checked 2026-08). An earlier entry here claimed a fixed
    // 1024x1024 and no steering at all, which is why the adapter forwarded
    // nothing.
    supportedAspectRatios: [
      'auto',
      '1:1',
      '3:4',
      '4:3',
      '9:16',
      '16:9',
      '2:3',
      '3:2',
      '1:2',
      '2:1',
    ],
    pricePerImage: 0.07,
    tier: 'balanced',
  },
];

export const XAI_IMAGE_DEFAULT_MODEL = 'grok-imagine-image';
/** Old id we still recognise solely to rewrite its API-error
 *  message into a useful migration hint. The catalog no longer
 *  surfaces this id; only the adapter looks at it. */
export const XAI_IMAGE_DEPRECATED_MODELS: readonly string[] = ['grok-2-image-1212'];

// ─── xAI Vision ──────────────────────────────────────────────────────
//
// xAI's chat completions endpoint is OpenAI-compatible — vision is
// just messages[].content with image_url parts. As of May 2026 the
// grok-4.x line is multimodal; grok-3 was image-input-only for vision.
// Discovery cross-references against the chat /v1/models response,
// same as XAI_CHAT_MODELS.

import type { VisionModelInfo } from '../adapters/types';

export const XAI_VISION_MODELS: readonly VisionModelInfo[] = [
  {
    id: 'grok-4.3',
    label: 'Grok 4.3',
    description:
      'Current default. Multimodal across text + image. Reuses your chat key. Recommended.',
    contextTokens: 1_000_000,
    inputPricePer1M: 1.25,
    outputPricePer1M: 2.5,
    tier: 'balanced',
  },
  {
    id: 'grok-4.20-0309-non-reasoning',
    label: 'Grok 4.20 (no reasoning)',
    description:
      'Faster, cheaper variant. Good when the task is plain OCR and you don’t need reasoning over the image.',
    contextTokens: 1_000_000,
    inputPricePer1M: 1.25,
    outputPricePer1M: 2.5,
    tier: 'fast',
  },
  {
    id: 'grok-3',
    label: 'Grok 3 (alias)',
    description:
      'Alias — redirects to grok-4.3. Listed so existing workers configured for it still resolve.',
    contextTokens: 1_000_000,
    tier: 'balanced',
  },
];
