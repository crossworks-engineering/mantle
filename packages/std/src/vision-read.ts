/**
 * The sampling temperature of every vision READ: a model that reads a
 * drawing, a diagram, a chart, a scanned page or a form gives the same
 * answer for the same picture, not a creative one (owner, 2026-12-08: 0 to
 * 0.3). The one place this number is written.
 *
 * Used by `runVisionWorker` (@mantle/runtime: every call of the box's vision
 * worker, the pipeline asks too) and the several-image check of a circuit
 * trace. Chat with pictures is not a read: the chat adapters do not use it.
 *
 * Sent where the provider takes it (`VisionExtractOptions.temperature`):
 * OpenRouter (it drops a setting the model does not take), Google, and
 * Anthropic for a model that takes sampling settings. OpenAI and xAI leave
 * it out: their reasoning models refuse a temperature other than 1.
 */
export const VISION_READ_TEMPERATURE = 0.1;
