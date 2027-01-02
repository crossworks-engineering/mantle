/**
 * PDF → PNG rasterization for the OCR fallback.
 *
 * A scanned / image-only PDF has no text layer, so `parseDocumentBytes`
 * (pdf-parse) yields nothing. The extractor renders its pages to PNG here and
 * runs each through the vision worker (OCR), the same path images already
 * take. Pure Node: pdfjs draws onto an `@napi-rs/canvas` canvas (prebuilt
 * native binaries), no system packages required.
 *
 * Bounded on every axis that can blow the process up: the document is opened
 * through `withPdf`, so pdfjs drops an embedded image that declares more than
 * `PDF_MAX_IMAGE_PIXELS` instead of decoding it, and each page's canvas is
 * held to
 * `MAX_RENDER_PIXELS` by lowering that page's scale. One page renders at a
 * time, so one canvas is alive at a time.
 *
 * A page whose only content was such an image is not rendered: with the image
 * dropped it would come out blank and be read as a blank scan. It counts as
 * too large, like a page past the canvas cap. (A page with other content
 * beside the dropped image still renders, without it.)
 *
 * Runs in the parser service (server/parser) only, whose container memory
 * limit and job deadline stand behind these bounds.
 */

import {
  declaresOversizeImage,
  isPdfLimitError,
  PDF_MAX_BYTES,
  PDF_MAX_IMAGE_PIXELS,
  PDF_WINDOW_MAX_IMAGE_PIXELS,
  pdfjsAssetDir,
  PdfLimitError,
  withPdf,
} from './pdf-open';

export {
  declaresOversizeImage,
  isPdfLimitError,
  PdfLimitError,
  PDF_MAX_BYTES,
  PDF_MAX_IMAGE_PIXELS,
  PDF_WINDOW_MAX_IMAGE_PIXELS,
};

/** Default page cap: bounds rasterization memory + per-page vision spend.
 *  A passport is one page; a long scanned doc is capped here. */
export const DEFAULT_MAX_OCR_PAGES = 10;

/** The largest canvas one page may render to, in pixels (4096 x 4096, so
 *  64 MB of RGBA). An A1 sheet at the default scale 2 fits; a bigger sheet
 *  renders at a lower scale rather than a bigger canvas. */
export const MAX_RENDER_PIXELS = 4096 * 4096;

/** A page that would need a scale below this to fit `MAX_RENDER_PIXELS` is
 *  not a page anyone can read: its area is past 16 x the cap in PDF points,
 *  beyond the 14400 x 14400 pt the PDF spec allows (only a `UserUnit` or a
 *  broken MediaBox gets there). It is skipped, not rendered. */
const MIN_RENDER_SCALE = 0.25;

/** A page whose PNG is larger than this is sent as JPEG instead (a dense
 *  scan or photo page: PNG is the wrong format for it, and the answer
 *  carries every page in memory). */
export const PAGE_PNG_MAX_BYTES = 12 * 1024 * 1024;

export type RasterPage = {
  /** 1-based page number within the PDF. */
  pageNumber: number;
  /** The rendered page's encoded bytes: PNG, or JPEG when `mime` says so. */
  png: Buffer;
  mime: 'image/png' | 'image/jpeg';
};

/**
 * The scale to render a page at, given its size at scale 1 (PDF points times
 * its UserUnit) and the scale the caller asked for: the asked-for scale, or
 * lower if that would pass `MAX_RENDER_PIXELS`. Null for a page to skip (no
 * area, non-finite, or absurdly large).
 */
export function pageRenderScale(width: number, height: number, wanted: number): number | null {
  const area = width * height;
  if (!(width > 0 && height > 0 && Number.isFinite(area))) return null;
  const fit = Math.sqrt(MAX_RENDER_PIXELS / area);
  if (fit < MIN_RENDER_SCALE) return null;
  const scale = Math.min(wanted, fit);
  if (Math.floor(width * scale) < 1 || Math.floor(height * scale) < 1) return null;
  return scale;
}

/** The `getDocument` settings a render uses: those of the previous renderer
 *  (pdf-to-png-converter), so a normal page renders to the same pixels. A
 *  function because the asset paths are resolved at call time. */
function renderParams() {
  return {
    cMapUrl: pdfjsAssetDir('cmaps'),
    standardFontDataUrl: pdfjsAssetDir('standard_fonts'),
    cMapPacked: true,
    useSystemFonts: false,
    enableXfa: true,
    verbosity: 0,
  };
}

/** pdfjs operators that put something on the page: image paints, painted
 *  paths, shadings and text. Looked up by name so a renamed operator drops
 *  out rather than matching the wrong one. */
const DRAWING_OP_NAMES = [
  'paintImageXObject',
  'paintInlineImageXObject',
  'paintInlineImageXObjectGroup',
  'paintImageXObjectRepeat',
  'paintImageMaskXObject',
  'paintImageMaskXObjectGroup',
  'paintImageMaskXObjectRepeat',
  'paintSolidColorImageMask',
  'shadingFill',
  'showText',
  'showSpacedText',
  'nextLineShowText',
  'nextLineSetSpacingShowText',
] as const;

type OperatorList = { fnArray: number[]; argsArray: unknown[] };

/**
 * Whether a page's operator list draws anything. pdfjs drops an over-cap
 * image and carries on without saying so where a caller can see it (even in
 * strict mode its operator list and render resolve with what was built), so
 * a page whose only content was such an image is a list that draws nothing:
 * rendered, it is a blank canvas that OCR files as a blank scan. A path
 * counts when it is painted; a clip-only path (`re W n`, pdfjs's `endPath`)
 * draws nothing.
 */
function drawsSomething(ops: OperatorList, OPS: Record<string, number>): boolean {
  const drawing = new Set(
    DRAWING_OP_NAMES.map((n) => OPS[n]).filter((v): v is number => typeof v === 'number'),
  );
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i]!;
    if (drawing.has(fn)) return true;
    if (fn === OPS.constructPath) {
      const paint = (ops.argsArray[i] as unknown[] | undefined)?.[0];
      if (paint !== OPS.endPath) return true;
    }
  }
  return false;
}

/**
 * Render up to `maxPages` pages of a PDF to PNG buffers. `viewportScale` 2
 * roughly doubles resolution for cleaner OCR; a page too big for
 * `MAX_RENDER_PIXELS` at that scale renders at the largest scale that fits.
 * Throws on an unrenderable / corrupt PDF, a `PdfLimitError` when the file is
 * over `PDF_MAX_BYTES` or every page asked for was too large to render (past
 * the canvas cap, or holding an image past `PDF_MAX_IMAGE_PIXELS`). Callers
 * wrap this in a trace step and treat a throw or an empty result as
 * "couldn't OCR".
 */
export async function rasterizePdfToPngs(
  bytes: Buffer,
  opts?: {
    maxPages?: number;
    viewportScale?: number;
    /** All pages' encoded bytes together: the page that would pass it, and
     *  every page after, is not rendered (`onBudget` hears how many). */
    maxTotalBytes?: number;
    onBudget?: (pagesLeftOut: number) => void;
  },
): Promise<RasterPage[]> {
  const maxPages = Math.max(1, opts?.maxPages ?? DEFAULT_MAX_OCR_PAGES);
  const wanted = opts?.viewportScale ?? 2.0;
  const { createCanvas } = await import('@napi-rs/canvas');
  return withPdf(bytes, renderParams(), async ({ pdfjs, doc }) => {
    // Only a file that declares an over-cap image pays for the extra operator
    // list below; every other PDF skips it. Read here, after
    // `withPdf` has refused a file over `PDF_MAX_BYTES`, so such a file is
    // never scanned.
    const mayDropImages = declaresOversizeImage(bytes);
    const count = Math.min(doc.numPages, maxPages);
    const out: RasterPage[] = [];
    const tooLarge: string[] = [];
    let total = 0;
    for (let pageNumber = 1; pageNumber <= count; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      try {
        const base = page.getViewport({ scale: 1 });
        const scale = pageRenderScale(base.width, base.height, wanted);
        if (scale === null) {
          tooLarge.push(
            `page ${pageNumber} is ${Math.round(base.width)}x${Math.round(base.height)} pt`,
          );
          continue;
        }
        if (
          mayDropImages &&
          !drawsSomething(
            await page.getOperatorList(),
            pdfjs.OPS as unknown as Record<string, number>,
          )
        ) {
          tooLarge.push(
            `page ${pageNumber} draws nothing once an embedded image over ${PDF_MAX_IMAGE_PIXELS} pixels is dropped`,
          );
          continue;
        }
        const viewport = page.getViewport({ scale });
        const canvas = createCanvas(Math.floor(viewport.width), Math.floor(viewport.height));
        const context = canvas.getContext('2d');
        await page.render({
          // pdfjs types these as the DOM canvas; in Node it draws on
          // @napi-rs/canvas, which is what its own canvas factory makes.
          canvas: canvas as unknown as HTMLCanvasElement,
          canvasContext: context as unknown as CanvasRenderingContext2D,
          viewport,
        }).promise;
        let encoded = await canvas.encode('png');
        let mime: RasterPage['mime'] = 'image/png';
        if (encoded.length > PAGE_PNG_MAX_BYTES) {
          encoded = await canvas.encode('jpeg', 85);
          mime = 'image/jpeg';
        }
        // Let go of the page's pixels now rather than whenever the GC
        // gets to the canvas.
        canvas.width = 0;
        if (opts?.maxTotalBytes !== undefined && total + encoded.length > opts.maxTotalBytes) {
          opts.onBudget?.(count - pageNumber + 1);
          break;
        }
        total += encoded.length;
        out.push({ pageNumber, png: encoded, mime });
      } finally {
        page.cleanup();
      }
    }
    if (out.length === 0 && tooLarge.length > 0) {
      throw new PdfLimitError(
        `PDF pages too large to render (${tooLarge.join('; ')}); the limits are ${MAX_RENDER_PIXELS} pixels a page and ${PDF_MAX_IMAGE_PIXELS} pixels an embedded image`,
      );
    }
    return out;
  });
}

/** A part of a page to render: the whole page, or a window of it. */
export type PageWindow = {
  /** 1-based page number. */
  pageNumber: number;
  /** The window in the shown page's frame (origin top left, fractions of
   *  the width and height): x0, y0, x1, y1. The whole page when left out. */
  box?: [number, number, number, number];
  /** Degrees clockwise to turn the shown page before it is drawn (a scan
   *  put in sideways: the tab Pages' Turn, ./pipelines/contract.ts pageTurnOf).
   *  `box` is in the turned page. Left out: as shown. */
  turn?: 90 | 270;
  /** Pixels a point (1/72 inch) wanted: 2 is 144 DPI, 300 / 72 is 300 DPI. */
  scale: number;
  /** The longest side of the picture in pixels, at most: the scale is
   *  lower when the window at `scale` is longer. Left out: no cap but
   *  `MAX_RENDER_PIXELS`. */
  maxSide?: number;
  /** The most bytes of the picture as a PNG: a PNG past it is given as a
   *  JPEG (quality 90) of the same pixels, so a scan of grey noise fits a
   *  model's limit. Left out: always a PNG. */
  maxBytes?: number;
  /** Decode an embedded image up to `PDF_WINDOW_MAX_IMAGE_PIXELS` (a CAD
   *  sheet exported as one large picture), not `PDF_MAX_IMAGE_PIXELS`. The
   *  open is one for all the windows of a call: one window that asks for
   *  it raises the cap for all. Only the sheet read of the PDF Agent asks;
   *  the Reader's eye and pieces keep the cap of every open. */
  largeImages?: boolean;
  /** Give the picture as a grey JPEG of this quality (1 to 100), whatever
   *  its size: the page picture of a page ask (the router's page types,
   *  ./pdf-page-kinds.ts). The grey is OpenCV's (0.299 R + 0.587 G +
   *  0.114 B), as the bench measured it. Left out: a PNG (see `maxBytes`). */
  grayJpeg?: number;
};

/** Pixels in place as grey (OpenCV's weights), alpha left as it is. */
export function toGray(rgba: Uint8ClampedArray): void {
  for (let i = 0; i + 2 < rgba.length; i += 4) {
    const y = Math.round(0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!);
    rgba[i] = y;
    rgba[i + 1] = y;
    rgba[i + 2] = y;
  }
}

/** The image cap of one call of {@link renderPdfWindows}. */
export function windowsImageCapOf(windows: readonly PageWindow[]): number {
  return windows.some((w) => w.largeImages === true)
    ? PDF_WINDOW_MAX_IMAGE_PIXELS
    : PDF_MAX_IMAGE_PIXELS;
}

export type RenderedWindow = {
  /** The picture: a PNG, or a JPEG when the window's `maxBytes` or
   *  `grayJpeg` said so (read its type from its first bytes). */
  png: Buffer;
  widthPx: number;
  heightPx: number;
  /** The scale used: `scale`, or less when the window at `scale` would
   *  pass `MAX_RENDER_PIXELS`. */
  scale: number;
  /** The window's size on paper, millimetres. */
  widthMm: number;
  heightMm: number;
  /** Every pixel of the picture is white: the page drew nothing there (an
   *  empty page, or an image pdfjs dropped as too large). A model must
   *  never get such a picture for a read. */
  blank?: true;
};

/** Whether every pixel of a canvas's RGBA pixels is opaque white: what
 *  pdfjs gives for a window it drew nothing in (it fills white first). */
export function isBlank(rgba: Uint8ClampedArray): boolean {
  const words = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength >>> 2);
  for (let i = 0; i < words.length; i++) if (words[i] !== 0xffffffff) return false;
  return true;
}

/**
 * Render windows of pages to PNG, one open for all of them, in order. The
 * open takes an embedded image up to `PDF_WINDOW_MAX_IMAGE_PIXELS` when a
 * window asks (`largeImages`), and a picture with nothing drawn on it says
 * so (`blank`). Windows of the same page one after the other share the
 * page: its images are decoded one time for all of them. Each
 * window is its own picture under `MAX_RENDER_PIXELS`, so a large sheet is
 * read tile by tile at a resolution one whole-page picture cannot hold. A
 * window that cannot be rendered (a page out of range, an empty or
 * too-small window, a page too large even at the lowest scale, a page whose
 * render throws) gives null in its place: the caller states it, and the
 * others still come back. So does every window not started by `deadline`
 * (a `Date.now()` value). One render cannot be stopped from here: pdfjs
 * draws a page in long steps that no timer gets between. A caller that must
 * hold a time limit runs this in a process it can kill, and takes the
 * pictures `each` wrote before the kill (the parser does:
 * server/parser/src/pictures.ts).
 *
 * `each` is called with a window's picture as soon as it is rendered,
 * before the next one starts, so a caller can use each picture inside one
 * time budget; with it, the pictures are not kept and every entry of the
 * result is null.
 */
export async function renderPdfWindows(
  bytes: Buffer,
  windows: readonly PageWindow[],
  opts: {
    deadline?: number;
    each?: (picture: RenderedWindow, index: number) => Promise<void>;
  } = {},
): Promise<(RenderedWindow | null)[]> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const params = { ...renderParams(), maxImagePixels: windowsImageCapOf(windows) };
  return withPdf(bytes, params, async ({ doc }) => {
    const out: (RenderedWindow | null)[] = [];
    // The page of the window before: kept while the next window is of the
    // same page, so its decoded images are not decoded again.
    let page: Awaited<ReturnType<typeof doc.getPage>> | undefined;
    const letGo = () => {
      page?.cleanup();
      page = undefined;
    };
    for (const [index, w] of windows.entries()) {
      if (
        !Number.isInteger(w.pageNumber) ||
        w.pageNumber < 1 ||
        w.pageNumber > doc.numPages ||
        (opts.deadline !== undefined && Date.now() >= opts.deadline)
      ) {
        out.push(null);
        continue;
      }
      try {
        if (page?.pageNumber !== w.pageNumber) {
          letGo();
          page = await doc.getPage(w.pageNumber);
        }
        const rotation = (page.rotate + (w.turn ?? 0)) % 360;
        const base = page.getViewport({ scale: 1, rotation });
        const [x0, y0, x1, y1] = w.box ?? [0, 0, 1, 1];
        const wPt = (Math.min(1, x1) - Math.max(0, x0)) * base.width;
        const hPt = (Math.min(1, y1) - Math.max(0, y0)) * base.height;
        const wanted =
          w.maxSide !== undefined && w.maxSide > 0
            ? Math.min(w.scale, w.maxSide / Math.max(wPt, hPt, 1e-9))
            : w.scale;
        const scale = wPt > 0 && hPt > 0 ? pageRenderScale(wPt, hPt, wanted) : null;
        if (scale === null) {
          out.push(null);
          continue;
        }
        const widthPx = Math.floor(wPt * scale);
        const heightPx = Math.floor(hPt * scale);
        const viewport = page.getViewport({
          scale,
          rotation,
          offsetX: -Math.max(0, x0) * base.width * scale,
          offsetY: -Math.max(0, y0) * base.height * scale,
        });
        const canvas = createCanvas(widthPx, heightPx);
        const context = canvas.getContext('2d');
        let png: Buffer;
        let blank: boolean;
        try {
          await page.render({
            canvas: canvas as unknown as HTMLCanvasElement,
            canvasContext: context as unknown as CanvasRenderingContext2D,
            viewport,
          }).promise;
          const pixels = context.getImageData(0, 0, widthPx, heightPx);
          blank = isBlank(pixels.data);
          const quality = w.grayJpeg;
          if (
            quality !== undefined &&
            Number.isInteger(quality) &&
            quality >= 1 &&
            quality <= 100
          ) {
            toGray(pixels.data);
            context.putImageData(pixels, 0, 0);
            png = await canvas.encode('jpeg', quality);
          } else {
            png = await canvas.encode('png');
            if (w.maxBytes !== undefined && png.length > w.maxBytes) {
              png = await canvas.encode('jpeg', 90);
            }
          }
        } finally {
          // Let go of the pixels now, on every path.
          canvas.width = 0;
        }
        // The viewport already holds the page's UserUnit (as its rotation
        // and CropBox), so a viewport point is 1/72 inch on paper.
        const mmPerPt = 25.4 / 72;
        const picture: RenderedWindow = {
          png,
          widthPx,
          heightPx,
          scale,
          widthMm: wPt * mmPerPt,
          heightMm: hPt * mmPerPt,
          ...(blank ? { blank: true as const } : {}),
        };
        if (opts.each) await opts.each(picture, index);
        out.push(opts.each ? null : picture);
      } catch {
        // This window only: a page that cannot be drawn must not lose the
        // pictures of the others. Its page is not kept.
        letGo();
        out.push(null);
      }
    }
    letGo();
    return out;
  });
}
