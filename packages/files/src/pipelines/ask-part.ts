/**
 * A part of an Agent's asks (docs/pipelines.md, "A desktop agent answers the
 * asks"). A desktop agent takes one or two asks a call, and its client ends
 * a call at 60 seconds. A step that draws every picture of the file for each
 * call can take minutes on large scans, so those files could never be read.
 *
 * So the core names the part it wants in the step's state (`state.askPart`),
 * and the step draws only that: the asks after `after`, `max` at most, for
 * `ms` at most. It answers with `state.askPart.next`, where to go on. The
 * picture of an ask is the same, byte for byte, in a part and in a whole
 * run, so its hash is too. A step that does not know the word gives every
 * ask, as before. A run never names a part: it draws them all.
 */
import { PDF_WINDOW_MAX_IMAGE_PIXELS } from '../pdf-open';
import type { PageWindow, RenderedWindow } from '../rasterize';
import type { StepJob } from './contract';

export type AskPart = {
  /** The key of the ask before the part. Left out: from the first. */
  after?: string;
  /** The most asks to draw. */
  max: number;
  /** The time the step may take, from its start. */
  ms: number;
};

/** What the step says of the part it drew. */
export type AskPartDone = {
  /** `after` named no ask of the file: nothing was drawn. */
  unknown?: true;
  /** The last ask of the part, when more follow it; null at the end. */
  next: string | null;
};

const askPartIn = (state: unknown): Record<string, unknown> | null => {
  const part = (state as { askPart?: unknown } | null | undefined)?.askPart;
  return typeof part === 'object' && part !== null ? (part as Record<string, unknown>) : null;
};

/** The part the core wants; null: every ask (a run). */
export function askPartOf(state: unknown): AskPart | null {
  const part = askPartIn(state);
  if (!part || typeof part.max !== 'number' || typeof part.ms !== 'number') return null;
  return {
    ...(typeof part.after === 'string' ? { after: part.after } : {}),
    max: part.max,
    ms: part.ms,
  };
}

/** What a step answered of its part; null: it gave every ask. */
export function askPartDoneOf(state: unknown): AskPartDone | null {
  const part = askPartIn(state);
  if (!part || (part.next !== null && typeof part.next !== 'string')) return null;
  return { next: part.next, ...(part.unknown === true ? { unknown: true as const } : {}) };
}

/** The child that draws is not started, or is stopped, this close to its
 *  end (server/parser/src/pictures.ts): a picture missing then is late. */
const LATE_MS = 3_000;

export type DrawnAsks<T> =
  | { asks: readonly T[]; drawn: RenderedWindow[]; part?: AskPartDone }
  /** A picture that is there cannot be drawn. */
  | { lost: T };

/**
 * Draw the pictures of a PDF Agent's asks, in the given order: all of them,
 * or the part the core named. `startedAt`: when the step started.
 *
 * All: one that is not drawn is `lost`, and the step fails (an ask left out
 * of a run would drop its paid row). A part: one that is late ends the part
 * before it; only when not one was ready in the time is it `lost`.
 */
export async function drawAsks<T extends { key: string; page: number }>(
  job: Pick<StepJob, 'pdfPictures' | 'pdfShrinkImages' | 'deadline'>,
  all: readonly T[],
  windowOf: (ask: T) => PageWindow,
  part: AskPart | null,
  startedAt: number,
): Promise<DrawnAsks<T>> {
  let asks = all;
  let from = 0;
  if (part) {
    from = part.after === undefined ? 0 : all.findIndex((a) => a.key === part.after) + 1;
    if (from === 0 && part.after !== undefined) {
      return { asks: [], drawn: [], part: { unknown: true, next: null } };
    }
    asks = all.slice(from, from + part.max);
  }
  if (asks.length === 0) return { asks, drawn: [], ...(part ? { part: { next: null } } : {}) };
  const end = part ? Math.min(job.deadline, startedAt + part.ms) : job.deadline;
  // A page scanned as one picture past the cap of the draw is drawn too:
  // only on the pages drawn here, as a book can hold many.
  await job.pdfShrinkImages(PDF_WINDOW_MAX_IMAGE_PIXELS, [...new Set(asks.map((a) => a.page))]);
  const pictures = await job.pdfPictures(asks.map(windowOf), end);
  const missing = asks.findIndex((_, i) => !pictures[i]);
  const ready = missing < 0 ? asks.length : missing;
  if (missing >= 0 && (!part || ready === 0 || Date.now() < end - LATE_MS)) {
    return { lost: asks[missing]! };
  }
  return {
    asks: asks.slice(0, ready),
    drawn: pictures.slice(0, ready) as RenderedWindow[],
    ...(part ? { part: { next: from + ready < all.length ? asks[ready - 1]!.key : null } } : {}),
  };
}
