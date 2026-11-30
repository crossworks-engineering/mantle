/**
 * Adapter barrel + self-registration.
 *
 * Importing this module is enough to wire up every built-in adapter.
 * The package's `index.ts` re-exports from here, so the first call
 * site that pulls anything from `@mantle/voice` ends up touching this
 * file and registering the OpenAI adapters.
 *
 * Adding a new built-in adapter:
 *   1. Create `./openai-something.ts` (or `./elevenlabs-tts.ts`).
 *   2. `import { foo } from './elevenlabs-tts';`
 *   3. `registerTtsAdapter(foo);` (or whichever capability).
 *   4. The UI picks it up automatically because the registry drives
 *      the `isProviderWired` flag in the providers catalog.
 */

import {
  findAdapterCatalogDrift,
  registerChatAdapter,
  registerDecisionAdapter,
  registerEmbeddingAdapter,
  registerImageGenAdapter,
  registerRerankAdapter,
  registerSttAdapter,
  registerTtsAdapter,
  registerVisionAdapter,
} from './registry';
import { SUPPORTED_PROVIDERS } from '../providers';
import { openAiTtsAdapter } from './openai-tts';
import { openAiSttAdapter } from './openai-stt';
import { xaiChatAdapter } from './xai-chat';
import { huggingfaceChatAdapter } from './huggingface-chat';
import { anthropicChatAdapter } from './anthropic-chat';
import { googleChatAdapter } from './google-chat';
import { openrouterChatAdapter } from './openrouter-chat';
import { deepseekChatAdapter } from './deepseek-chat';
import { mammouthChatAdapter } from './mammouth-chat';
import { foundryChatAdapter } from './foundry-chat';
import { copilotChatAdapter } from './copilot-chat';
import { customChatAdapter } from './custom-chat';
import { googleTtsAdapter } from './google-tts';
import { googleSttAdapter } from './google-stt';
import { xaiTtsAdapter } from './xai-tts';
import { xaiSttAdapter } from './xai-stt';
import { elevenLabsTtsAdapter } from './elevenlabs-tts';
import { elevenLabsSttAdapter } from './elevenlabs-stt';
import { deepgramSttAdapter } from './deepgram-stt';
import { assemblyAiSttAdapter } from './assemblyai-stt';
import { openAiVisionAdapter } from './openai-vision';
import { anthropicVisionAdapter } from './anthropic-vision';
import { googleVisionAdapter } from './google-vision';
import { xaiVisionAdapter } from './xai-vision';
import { openrouterVisionAdapter } from './openrouter-vision';
import { openrouterTtsAdapter } from './openrouter-tts';
import { openrouterSttAdapter } from './openrouter-stt';
import { openrouterImageAdapter } from './openrouter-image';
import { openAiImageAdapter } from './openai-image';
import { xaiImageAdapter } from './xai-image';
import { googleImageAdapter } from './google-image';
import { huggingfaceImageAdapter } from './huggingface-image';
import { openrouterEmbedding } from './openrouter-embedding';
import { openaiEmbedding } from './openai-embedding';
import { googleEmbedding } from './google-embedding';
import { mistralEmbedding } from './mistral-embedding';
import { cohereEmbedding } from './cohere-embedding';
import { localEmbedding } from './local-embedding';
import { localChatAdapter } from './local-chat';
import { openrouterDecisionAdapter } from './openrouter-decision';
import { openrouterRerankAdapter } from './openrouter-rerank';

// Built-in adapters. Order doesn't matter — these are just into a
// Map keyed by providerId.
registerTtsAdapter(openAiTtsAdapter);
registerTtsAdapter(openrouterTtsAdapter);
registerTtsAdapter(elevenLabsTtsAdapter);
registerTtsAdapter(xaiTtsAdapter);
registerTtsAdapter(googleTtsAdapter);
registerSttAdapter(openAiSttAdapter);
registerSttAdapter(openrouterSttAdapter);
registerSttAdapter(xaiSttAdapter);
registerSttAdapter(elevenLabsSttAdapter);
registerSttAdapter(deepgramSttAdapter);
registerSttAdapter(assemblyAiSttAdapter);
registerSttAdapter(googleSttAdapter);
registerChatAdapter(xaiChatAdapter);
registerChatAdapter(huggingfaceChatAdapter);
registerChatAdapter(anthropicChatAdapter);
registerChatAdapter(googleChatAdapter);
registerChatAdapter(openrouterChatAdapter);
registerChatAdapter(deepseekChatAdapter);
registerChatAdapter(mammouthChatAdapter);
registerChatAdapter(foundryChatAdapter);
registerChatAdapter(copilotChatAdapter);
registerChatAdapter(customChatAdapter);
registerChatAdapter(localChatAdapter);
registerVisionAdapter(openAiVisionAdapter);
registerVisionAdapter(anthropicVisionAdapter);
registerVisionAdapter(googleVisionAdapter);
registerVisionAdapter(xaiVisionAdapter);
registerVisionAdapter(openrouterVisionAdapter);
registerImageGenAdapter(openAiImageAdapter);
registerImageGenAdapter(openrouterImageAdapter);
registerImageGenAdapter(xaiImageAdapter);
registerImageGenAdapter(googleImageAdapter);
registerImageGenAdapter(huggingfaceImageAdapter);
registerEmbeddingAdapter(openrouterEmbedding);
registerEmbeddingAdapter(openaiEmbedding);
registerEmbeddingAdapter(googleEmbedding);
registerEmbeddingAdapter(mistralEmbedding);
registerEmbeddingAdapter(cohereEmbedding);
registerEmbeddingAdapter(localEmbedding);
registerDecisionAdapter(openrouterDecisionAdapter);
registerRerankAdapter(openrouterRerankAdapter);

// Surface drift between registered adapters and the providers catalog
// at module-load time. The catalog drives UI dropdown filters via
// providersForCapability; a registered adapter whose catalog entry
// doesn't declare the capability would invisibly disappear from the
// worker form (precisely the bug that hit when xai-tts + google-tts
// shipped — adapters registered, catalog still chat-only). The
// catalog-consistency.test.ts asserts the same thing at CI time.
// Warn rather than throw: a single typo shouldn't take down the
// agent process in production.
{
  const drift = findAdapterCatalogDrift(SUPPORTED_PROVIDERS);
  if (drift.length > 0) {
    for (const msg of drift) {
      console.warn(`[mantle/voice] adapter↔catalog drift: ${msg}`);
    }
  }
}

export {
  extractImages,
  multiImageProvider,
  type ImagesRequestExtra,
  type ImagesResult,
  type VisionImage,
} from './vision-images';
// Which provider and capability pairs return their own billed cost: read by
// the shipped-defaults pricing test (docs/spend-recording.md, "Cost").
export { REPORTS_COST } from './spend';

export {
  findAdapterCatalogDrift,
  registerChatAdapter,
  getChatAdapter,
  listChatAdapters,
  registerTtsAdapter,
  getTtsAdapter,
  listTtsAdapters,
  registerSttAdapter,
  getSttAdapter,
  listSttAdapters,
  registerVisionAdapter,
  getVisionAdapter,
  nativeDocumentProviders,
  registerImageGenAdapter,
  getImageGenAdapter,
  registerEmbeddingAdapter,
  getEmbeddingAdapter,
  listEmbeddingAdapters,
  registerDecisionAdapter,
  getDecisionAdapter,
  registerRerankAdapter,
  getRerankAdapter,
  isProviderWired,
  wiredCapabilitiesFor,
} from './registry';

export {
  type ChatAssistantMessage,
  type ChatCacheControl,
  type ChatDispatcher,
  type ChatFinishReason,
  type ChatModelInfo,
  type ChatOptions,
  type ChatResult,
  type ChatStreamDelta,
  type ChatStreamSink,
  type ChatToolCall,
  type ChatToolDefinition,
  type ReasoningDetail,
  type ChatSystemContentPart,
  type ChatToolLoopMessage,
  type ChatToolMessage,
  type ChatUserContentPart,
  type TtsDispatcher,
  type SttDispatcher,
  type VisionDispatcher,
  type VisionExtractOptions,
  type VisionExtractResult,
  type VisionModelInfo,
  type VisionParsePdfOptions,
  type ImageGenDispatcher,
  type ImageGenModelInfo,
  type ImageGenParam,
  type ImageGenWarning,
  type ImageGenInput,
  type GenerateImageOptions,
  type GenerateImageResult,
  type EmbeddingDispatcher,
  type EmbeddingModelInfo,
  type EmbedInput,
  type EmbedRequest,
  type EmbedResult,
  type DecisionAnswer,
  type DecisionDispatcher,
  type DecisionOptions,
  type DecisionPrivacy,
  type DecisionQuestion,
  type DecisionResult,
  type RerankDispatcher,
  type RerankOptions,
  type RerankResult,
  type AdapterMeta,
  type ProviderCredential,
} from './types';
export { credentialOf } from '@mantle/voice-client/provider-credential';
export { MISTRAL_OCR_PAGE_USD } from './openrouter-vision';

// Tailnet proxy dispatch — exposed so callers/UI can check whether a tailnet
// proxy is configured. `tailnetFetch` is consumed internally by the `local`
// adapters when a route is flagged "via tailnet".
export { tailnetFetch, tailnetProxyConfigured } from './tailnet';

// The one "is the local model up" probe.
export { providerHealth, sameLocalModel, type ProviderHealth } from './provider-health';

// Chat error classification — exposed so the agent-runtime failover layer
// reuses the SAME transient-vs-permanent predicate the per-adapter retry
// wrapper uses (429 / 5xx / network → transient; 4xx bad-input → permanent).
export { ChatHttpError, classifyChatError, parseRetryAfterMs } from './retry';

// The built-in adapter objects are NOT exported: a raw
// adapter's call records no spend. Callers reach a provider through the
// lookups above, which hand each adapter out wrapped to record its call; a
// test of one adapter imports it from its own module.
export { HUGGINGFACE_ROUTING_POLICIES, type HuggingfaceRoutingPolicy } from './huggingface-chat';

// Catalogues — exposed so the UI can render the static list before
// live discovery completes.
export {
  XAI_CHAT_MODELS,
  XAI_BASE_URL,
  XAI_TTS_MODEL_ID,
  XAI_TTS_VOICES,
  XAI_AUDIO_TAGS,
  XAI_STT_MODELS,
  XAI_VISION_MODELS,
  XAI_IMAGE_MODELS,
  XAI_IMAGE_DEFAULT_MODEL,
  XAI_WRAPPING_TAGS,
  audioTagsForXaiTtsModel,
  wrappingTagsForXaiTtsModel,
} from '../catalogs/xai';
export {
  HUGGINGFACE_CHAT_MODELS,
  HUGGINGFACE_BASE_URL,
  HUGGINGFACE_INFERENCE_BASE_URL,
  HUGGINGFACE_IMAGE_MODELS,
  HUGGINGFACE_IMAGE_DEFAULT_MODEL,
} from '../catalogs/huggingface';
export {
  ANTHROPIC_WORKSPACE_HEADER,
  anthropicHeaders,
  anthropicListError,
} from './anthropic-headers';
export {
  ANTHROPIC_CHAT_MODELS,
  ANTHROPIC_VISION_MODELS,
  ANTHROPIC_BASE_URL,
  ANTHROPIC_API_VERSION,
} from '../catalogs/anthropic';
export {
  OPENROUTER_CHAT_MODELS,
  OPENROUTER_VISION_MODELS,
  OPENROUTER_BASE_URL,
} from '../catalogs/openrouter';
export { DEEPSEEK_CHAT_MODELS, DEEPSEEK_BASE_URL } from '../catalogs/deepseek';
export {
  MAMMOUTH_CHAT_MODELS,
  MAMMOUTH_BASE_URL,
  MAMMOUTH_DEFAULT_CHAT_MODEL,
  mammouthCostUsd,
} from '../catalogs/mammouth';
export {
  FOUNDRY_CHAT_MODELS,
  foundryModelsUrl,
  foundryResourceRoot,
  parseFoundryApiVersion,
} from '../catalogs/foundry';
export {
  GOOGLE_CHAT_MODELS,
  GOOGLE_BASE_URL,
  GOOGLE_TTS_MODELS,
  GOOGLE_TTS_VOICES,
  GOOGLE_AUDIO_TAGS,
  GOOGLE_STT_MODELS,
  GOOGLE_VISION_MODELS,
  GOOGLE_IMAGE_MODELS,
  GOOGLE_IMAGE_DEFAULT_MODEL,
  audioTagsForGoogleTtsModel,
  type GoogleTtsModelId,
} from '../catalogs/google';
export { OPENAI_VISION_MODELS } from '../catalogs/openai-vision';
export { OPENAI_IMAGE_MODELS, OPENAI_IMAGE_DEFAULT_MODEL } from '../catalogs/openai-image';
export {
  ELEVENLABS_TTS_MODELS,
  ELEVENLABS_STT_MODELS,
  ELEVENLABS_BASE_URL,
  ELEVENLABS_OUTPUT_FORMATS,
  ELEVENLABS_PREMADE_VOICES,
  mimeForElevenLabsFormat,
  type ElevenLabsTtsModel,
  type ElevenLabsOutputFormat,
} from '../catalogs/elevenlabs';
export { DEEPGRAM_BASE_URL, DEEPGRAM_STT_MODELS } from '../catalogs/deepgram';
export {
  ASSEMBLYAI_BASE_URL,
  ASSEMBLYAI_STT_MODELS,
  ASSEMBLYAI_POLL_TIMEOUT_SECONDS,
} from '../catalogs/assemblyai';
// The box policy's one model check (MANTLE_POLICY_MODEL_DENY and
// MANTLE_POLICY_PROVIDER_ALLOW): the recording wrappers ask it before every
// call; the web-search tool, which builds its own client, and the pick lists
// and save routes ask it here.
export {
  assertModelAllowed,
  modelAllowed,
  resetModelPolicyAlertThrottleForTests,
  type ModelCapability,
} from './model-policy';
