/**
 * Embedded images → standalone image buffers, dispatched by extension.
 *
 * A diagram in a Word doc, a screenshot in a PDF manual, a chart pasted into
 * a spreadsheet: every text parser we have throws these away, because their
 * job is "what does this document *say*". Some answers can't be said — a
 * screenshot of a settings screen has to be *shown*. This module is the one
 * place that pulls those pictures back out, so the extractor can save them as
 * real image files the assistant can show inline in chat and in Pages.
 *
 * Two halves, like the text read:
 *
 *   - The READERS (./embedded-images-read.ts) open the document: docx (via
 *     mammoth's parsed AST), pptx/xlsx/ODF and Visio (they're zips; read the
 *     media parts, each under an inflate cap), pdf (via pdfjs), the formats
 *     anydoc reads (its document model carries their pictures), DWF (the
 *     CAD tier's render, or the sheet thumbnails). They run in the parser
 *     service (server/parser) only, which gates and caps there, so only the
 *     kept pictures come back.
 *   - This module, which the brain imports: the types, the gate, the naming,
 *     and {@link extractEmbeddedImages}, which asks the parser for a
 *     document's pictures (DWG/DXF/DGN take the CAD exchange in ./dwg.ts).
 *     Nothing here opens a document.
 *
 * ## Document order is the product requirement, not a nicety
 *
 * A manual's screenshots are only useful *in sequence* — "step 7" has to be
 * the seventh image. Zip entry names (`image1.png`, `image2.png`) are NOT
 * document order: Word numbers media parts by when they were first embedded,
 * so an image inserted later but positioned earlier sorts wrong, and a reused
 * image appears once in `word/media/` but many times in the text. Every
 * extractor here therefore walks the *document body* and resolves each
 * reference to its part, rather than listing the media folder. `ordinal` is
 * 1-based reading order and is what the caller sorts and names by.
 *
 * ## The cost gate lives here, and it runs before any LLM does
 *
 * A 60-slide deck carries 100+ images — logos, bullets, icons, one per
 * slide. Feeding those to the vision worker would be one LLM call each: the
 * runaway-spend failure mode the repo's cost-safety rule exists to prevent.
 * So extraction is deliberately split from enrichment. Pulling bytes out is
 * free and always happens; `passesGate` then drops the decoration using only
 * cheap, deterministic signals (container, pixel dimensions, byte size,
 * duplicate content). Only survivors are worth a vision call, and the caller
 * caps how many of those it will pay for. Nothing in this file calls an LLM.
 */

import { createHash } from 'node:crypto';
import { editionFeature, envNum } from '@mantle/config';
import { sniffImage } from './image-probe';
import { noteReadCut } from './read-cut-sink';
import { extOf, isCadExt, isEnterpriseDrawingExt, slugifyFolder } from './slug';

/** Where the image sits in its source document. Which field is populated
 *  depends on what the format can tell us: PDFs know pages, decks know
 *  slides, workbooks know sheets, and a Word document knows none of the
 *  three (its position is the ordinal alone). */
export type EmbeddedImageLocation = {
  page?: number;
  slide?: number;
  sheet?: string;
};

export type EmbeddedImage = {
  bytes: Buffer;
  /** Container extension, from sniffing the bytes — never trusted from the
   *  part name, which lies often enough to matter (a `.png` part holding
   *  JPEG bytes is common in decks built by conversion tools). */
  ext: string;
  /** 1-based position in reading order across the whole document. */
  ordinal: number;
  width?: number;
  height?: number;
  location?: EmbeddedImageLocation;
  /** Author-written alternative text (Word/PowerPoint "Alt Text" → the
   *  `descr` attribute). The best title source when it isn't boilerplate. */
  altText?: string;
  /** A caption paragraph immediately following the image ("Figure 4: …"). */
  caption?: string;
  /** Nearest preceding heading — the workhorse for step-by-step manuals,
   *  where it yields things like "Step 3 — Add a new APN". */
  heading?: string;
  /** sha256 of `bytes`, computed once here because both the intra-document
   *  dedupe and the caller's cross-document dedupe want it. */
  sha256: string;
  /** The FORMAT guarantees this is a real content raster, not decoration —
   *  e.g. a DWF sheet thumbnail: exactly one per published sheet, and the
   *  only raster the drawing has. The decoration heuristics (dimension and
   *  no-dimensions size floors) don't apply; renderability, the absolute
   *  byte floor and dedupe still do. Set it only where the format itself
   *  proves content-ness — never from within a generic media scan. */
  essential?: boolean;
  /** Which tier produced the bytes, for formats with more than one (DWF:
   *  a sidecar vector render vs the container's small preview). Persisted
   *  onto the image node so "which drawings are still on the low-res tier"
   *  is a query, and an upgrade pass has a safe predicate. */
  provenance?: 'sidecar_render' | 'embedded_thumbnail';
  /** A PDF picture: the share of its page it is painted over (0 to 1;
   *  imageCoversOf, ./pdf.ts). A book's picture pass leaves out a picture
   *  of IMAGE_PAGE_COVER or more on a page the book reader left to vision:
   *  the Agent's page picture is that page (G1). */
  pageCover?: number;
};

/** Minimum edge length, in pixels, for an image to be worth keeping. Bullets,
 *  icons, rule lines and logos all sit well under this; a screenshot or a
 *  diagram sits well over it. */
export const MIN_IMAGE_DIMENSION = 200;

/** Absolute floor on encoded size — drops empty and degenerate parts only.
 *
 *  Deliberately LOW, and please leave it that way: encoded size is a bad
 *  proxy for "is this a real picture". Flat art compresses extremely well,
 *  so a genuine 600×260 line diagram lands around 2 KB and a clean UI
 *  screenshot (large areas of flat colour) is not much heavier. An earlier
 *  8 KB floor here rejected both — i.e. it threw away precisely the diagrams
 *  and screenshots this feature exists to keep. Pixel dimensions do the real
 *  filtering; this only catches the 200-byte stub. */
export const MIN_IMAGE_BYTES = 1_024;

/** Fallback floor for images whose container we recognise but whose
 *  dimensions we couldn't read. With no pixel count to judge, size is the
 *  only signal left, so it has to be stricter than the absolute floor. */
export const MIN_IMAGE_BYTES_WITHOUT_DIMENSIONS = 16_384;

/** Ceiling on images kept per source document, applied AFTER gating so it
 *  bounds *real* images rather than being spent on icons: bound the
 *  fan-out (one vision call a kept picture), never silently truncate. 500
 *  since 2026-11-18 (from 30, Jason: "if it is there, why not extract it");
 *  a file that leaves pictures out says so (`data.images`, G4). */
export const MAX_EMBEDDED_IMAGES_PER_DOC = 500;

/** The most pictures one parser job keeps, whatever the setting asks: the
 *  bound of the parser's `maxImages` option (server/parser/src/jobs.ts).
 *  The answer's 64 MB picture budget bounds a job's bytes besides. */
export const MAX_EMBEDDED_IMAGES_CEILING = 2_000;

/** Containers we drop on sight. EMF/WMF/EMZ/WMZ are Windows metafiles: no
 *  browser renders them, so storing one produces a file node that can never
 *  be shown — worse than not having it. Office often embeds an EMF *fallback*
 *  beside a modern raster of the same picture, so dropping these usually
 *  loses nothing (the owner's rule). */
export const SKIPPED_IMAGE_EXTS = new Set(['emf', 'wmf', 'emz', 'wmz']);

/** Why an image was dropped — surfaced on the trace so "this manual produced
 *  no images" is always explainable rather than mysterious. */
export type GateRejection =
  'metafile' | 'unrenderable' | 'too_small' | 'too_few_bytes' | 'duplicate';

export type GateResult = { keep: true } | { keep: false; reason: GateRejection };

/**
 * Decide whether an extracted image is worth keeping, using only cheap
 * deterministic signals. Deliberately conservative about *containers*: if we
 * can't identify the bytes as something a browser will render, we drop them,
 * because the entire point of this feature is showing the picture to someone.
 *
 * `seenHashes` carries the sha256s already kept for this document, so the
 * logo repeated on all sixty slides collapses to a single node.
 */
export function passesGate(
  img: { bytes: Buffer; ext: string; sha256: string; essential?: boolean },
  seenHashes: Set<string>,
): GateResult {
  if (SKIPPED_IMAGE_EXTS.has(img.ext)) return { keep: false, reason: 'metafile' };
  if (img.bytes.length < MIN_IMAGE_BYTES) return { keep: false, reason: 'too_few_bytes' };
  if (seenHashes.has(img.sha256)) return { keep: false, reason: 'duplicate' };

  const probed = sniffImage(img.bytes);
  // Unknown container — EMF/WMF that slipped the extension check, TIFF, or
  // something we simply can't identify. If a browser won't render it, storing
  // it produces a node that can never be shown.
  //
  // SVG IS accepted. It's the one image type that can carry script, but every
  // surface that displays a stored file already defends against exactly that:
  // `safeDownloadHeaders` (@mantle/web-ui/lib/safe-download) serves SVG bytes
  // under a `sandbox`ed, `default-src 'none'` CSP so even direct navigation to
  // the raw URL renders it inert, and both display paths embed via `<img>`
  // (Pages through the asset route, chat through a `data:` artifact), where
  // SVG scripts never execute regardless. Rejecting it here would only lose
  // the crispest diagrams — vector is the BEST case for a technical figure.
  if (!probed) return { keep: false, reason: 'unrenderable' };

  // An `essential` image (see the EmbeddedImage field) is content by the
  // format's own guarantee — a DWF sheet thumbnail is 262×170 and would fail
  // the dimension floor below, yet it is the only raster the sheet has.
  if (img.essential) return { keep: true };

  // Dimensions are the real filter — icons, bullets and rule lines all fail
  // here while a diagram or screenshot passes comfortably.
  if (probed.width != null && probed.height != null) {
    return probed.width < MIN_IMAGE_DIMENSION || probed.height < MIN_IMAGE_DIMENSION
      ? { keep: false, reason: 'too_small' }
      : { keep: true };
  }
  // Recognised container, unreadable dimensions (an exotic WebP shape, a
  // truncated header, a fluid SVG with no viewBox). Judge on size alone
  // rather than dropping it. Rare in practice — almost every SVG carries a
  // viewBox, so vector diagrams are filtered on their real proportions.
  return img.bytes.length < MIN_IMAGE_BYTES_WITHOUT_DIMENSIONS
    ? { keep: false, reason: 'too_few_bytes' }
    : { keep: true };
}

/** sha256 + sniffed container + dimensions for a raw buffer. Centralised so
 *  every format extractor reports the same shape and none of them has to
 *  trust the part name it found the bytes under. */
export function describeImageBytes(bytes: Buffer, fallbackExt: string) {
  const probed = sniffImage(bytes);
  return {
    ext: probed?.ext ?? fallbackExt.toLowerCase(),
    width: probed?.width,
    height: probed?.height,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

export type ExtractEmbeddedImagesResult = {
  /** Kept images, in document order, already gated and capped. */
  images: EmbeddedImage[];
  /** How many candidates each rejection reason accounted for, plus how many
   *  were dropped by the per-document cap. Written to the trace so a doc that
   *  yields nothing says *why*. */
  rejected: Partial<Record<GateRejection | 'over_cap', number>>;
  /** Total candidates seen before gating. */
  candidates: number;
  /** A PDF's pages: how many it has and how many the read scanned
   *  (MAX_PDF_PAGES_SCANNED, ./pdf.ts), and whether the count of the
   *  pictures past the cap was cut short (then `over_cap` is a floor). */
  pdf?: { pagesTotal: number; pagesScanned: number; countCut?: true };
};

/** What the picture pass takes of a Reader's run: its end, its write's
 *  list of pictures, and their bytes by file name (the runner's result,
 *  packages/content pipeline-runner.ts). */
export type ReaderPictures = {
  status: string;
  write?: {
    pictures?: readonly { file: string; mime: string; caption?: string; render?: boolean }[];
  };
  pictures: ReadonlyMap<string, Buffer>;
};

/** The pictures of a Reader's run, in the order its write names them, as
 *  candidates for the gate. A name with no bytes is left out; a run that
 *  did not end `ok` has none. The first picture the write calls the file's
 *  render (`render`) is marked as a CAD render is (`sidecar_render`,
 *  `essential`): it is the file's preview (./file-preview.ts). */
export function picturesOfRun(run: ReaderPictures): EmbeddedImage[] {
  if (run.status !== 'ok') return [];
  const out: EmbeddedImage[] = [];
  let rendered = false;
  for (const p of run.write?.pictures ?? []) {
    const bytes = run.pictures.get(p.file);
    if (!bytes) continue;
    const sub = p.mime.split('/')[1] ?? '';
    const render = p.render === true && !rendered;
    if (render) rendered = true;
    out.push({
      ...describeImageBytes(bytes, /^[a-z0-9]{1,8}$/.test(sub) ? sub : 'bin'),
      bytes,
      ordinal: out.length + 1,
      ...(p.caption ? { caption: p.caption } : {}),
      ...(render ? { essential: true, provenance: 'sidecar_render' as const } : {}),
    });
  }
  return out;
}

/**
 * Pull every embedded image out of a document, in reading order, gated and
 * capped. DWG, DXF and DGN take the CAD exchange (./dwg.ts); a format the
 * core reads no pictures of takes its Reader's (`reader`: the run of
 * packages/content reader-passes.ts, the caller's to give); every other
 * format is read by the parser service. Never throws for a format we merely don't
 * support (an empty result), but DOES propagate a read failure (the parser
 * client's typed error), so the caller can tell "no images" from "couldn't
 * read it" the same way `parseDocumentBytes` does.
 */
export async function extractEmbeddedImages(
  bytes: Buffer,
  ext: string,
  opts?: { maxImages?: number; reader?: (bytes: Buffer) => Promise<ReaderPictures> },
): Promise<ExtractEmbeddedImagesResult> {
  const cap = Math.max(0, opts?.maxImages ?? MAX_EMBEDDED_IMAGES_PER_DOC);
  if (opts?.reader) return gateAndCap(picturesOfRun(await opts.reader(bytes)), cap);
  const lower = ext.toLowerCase();
  // The drawing readers are the Enterprise Edition's (switch `cad`): off,
  // a drawing gives no pictures here and nothing of theirs loads.
  if (isEnterpriseDrawingExt(lower) && !editionFeature('cad')) {
    return { images: [], rejected: {}, candidates: 0 };
  }
  if (isCadExt(lower)) {
    const { extractCadFileImages } = await import('./dwg');
    return gateAndCap(await extractCadFileImages(bytes, lower), cap);
  }
  const { parserImages } = await import('./parser-client');
  // DWF sheets render at the box's dial (DWF_RENDER_DPI; packages/files/src/
  // dwf-images.ts says what it does), read here and sent with the request.
  return parserImages(bytes, lower, {
    maxImages: cap,
    ...(lower === 'dwf' ? { dpi: envNum('DWF_RENDER_DPI') } : {}),
  });
}

/** The cut each gate reason a picture is left out for is said as
 *  (./read-cut.ts). A duplicate is not one: the same picture is kept once.
 *  The cap and the parser's answer budget are not here: what they leave out
 *  is the picture pass's `data.images` ({ kept, found }, G4), counted after
 *  the page windows fetched what one read could not. */
const LEFT_OUT_CUTS: Readonly<Record<string, string>> = {
  metafile: 'pictures_metafile',
  too_few_bytes: 'pictures_tiny',
  unrenderable: 'pictures_unreadable',
  too_small: 'pictures_small',
};

/** Say the pictures the gate left out, one cut a reason: `read` of `total`,
 *  the total being the candidates but the duplicates. Called once a picture
 *  read is whole (the extract's picture pass, after any page windows), so a
 *  window read again is not counted twice. The result is returned as it
 *  came. */
export function notePicturesLeftOut(r: ExtractEmbeddedImagesResult): ExtractEmbeddedImagesResult {
  const rejected = r.rejected as Record<string, number | undefined>;
  const total = Math.max(0, r.candidates - (rejected.duplicate ?? 0));
  for (const [reason, key] of Object.entries(LEFT_OUT_CUTS)) {
    const n = rejected[reason] ?? 0;
    if (n <= 0) continue;
    noteReadCut(key, { what: 'pictures', read: Math.max(0, total - n), total });
  }
  return r;
}

/** The gate and the per-document cap, over candidates in document order.
 *  The parser runs it over what its readers found; the brain runs it over a
 *  CAD render. */
export function gateAndCap(raw: EmbeddedImage[], cap: number): ExtractEmbeddedImagesResult {
  const seen = new Set<string>();
  const rejected: ExtractEmbeddedImagesResult['rejected'] = {};
  const kept: EmbeddedImage[] = [];
  for (const img of raw) {
    const verdict = passesGate(img, seen);
    if (!verdict.keep) {
      rejected[verdict.reason] = (rejected[verdict.reason] ?? 0) + 1;
      continue;
    }
    if (kept.length >= cap) {
      rejected.over_cap = (rejected.over_cap ?? 0) + 1;
      continue;
    }
    seen.add(img.sha256);
    // Renumber so ordinals are dense over what we KEPT. A user reading
    // "image 3 of 8" in a citation should be able to count to it.
    kept.push({ ...img, ordinal: kept.length + 1 });
  }
  return { images: kept, rejected, candidates: raw.length };
}

// ─── naming ───────────────────────────────────────────────────────────

/**
 * Alt-text and shape-name values that carry no information.
 *
 * Office populates the shape name for every picture whether the author cared
 * or not ("Picture 3", "Content Placeholder 2"), and conversion tools leave
 * the source filename behind ("image1.png"). Treating those as a title would
 * be worse than having none: the node would *look* named while telling the
 * reader nothing, and the better sources further down the cascade would never
 * get a chance.
 */
function isUninformative(value: string): boolean {
  const v = value.trim();
  if (v.length < 3) return true;
  if (/^image\d*\.\w+$/i.test(v)) return true; // leftover filename
  if (/^\d+$/.test(v)) return true;
  return /^(picture|image|graphic|graphik|shape|rectangle|oval|ellipse|line|arrow|content placeholder|placeholder|object|group|freeform|text ?box|screenshot|screen ?clip)\s*\d*$/i.test(
    v,
  );
}

/** " (p12)" / " (slide 3)" / " (Setup)" — the smallest thing that tells two
 *  otherwise identically-named images apart, and genuinely useful on its own
 *  ("show me the diagram on page 12"). */
function locationSuffix(location?: EmbeddedImageLocation): string {
  if (location?.page != null) return ` (p${location.page})`;
  if (location?.slide != null) return ` (slide ${location.slide})`;
  if (location?.sheet) return ` (${location.sheet})`;
  return '';
}

const MAX_TITLE_LENGTH = 180;

function clamp(s: string, max = MAX_TITLE_LENGTH): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Human-facing titles for a document's extracted images.
 *
 * Runs the naming cascade — author's alt text, then the caption beneath the
 * picture, then the heading it sits under, then a positional fallback — and
 * guarantees the results are distinct, because "Step 3 — Add a new APN"
 * repeated four times is no more useful than "image1.png" repeated four
 * times. Deterministic and free: nothing here calls a model. A vision-derived
 * title, when the caller pays for one anyway, is strictly better than the
 * positional fallback and should override it — but never at the cost of an
 * extra call just to name something.
 *
 * Titles are prefixed with the source document because a file node is read
 * far from its folder — in search results, in a chat citation, in a Page's
 * alt text — where "Step 3" alone has lost its subject.
 */
export function buildImageTitles(images: EmbeddedImage[], sourceTitle: string): string[] {
  const source = clamp(sourceTitle.replace(/\.[a-z0-9]{1,6}$/i, ''), 60);
  const used = new Map<string, number>();

  return images.map((img) => {
    const authored = [img.altText, img.caption, img.heading].find(
      (v): v is string => typeof v === 'string' && v.trim().length > 0 && !isUninformative(v),
    );
    const descriptor = authored ?? `image ${img.ordinal}`;
    const base = clamp(`${source} — ${descriptor}${locationSuffix(img.location)}`);

    // Same heading covering several pictures, or the same caption reused:
    // disambiguate positionally rather than shipping duplicates.
    const seen = used.get(base) ?? 0;
    used.set(base, seen + 1);
    return seen === 0 ? base : clamp(`${base} #${seen + 1}`);
  });
}

/**
 * The per-document slug that names every image filename of a document, and its
 * `from:` tag. (Its folder is named by the file's id: images.ts.)
 *
 * The extension is part of the slug, not stripped from it. A drawing ingested
 * as both `90-10-01.dwg` and `90-10-01.dxf` (cross-format twins are routine in
 * CAD hand-offs) would otherwise slugify to the same image filenames.
 * `90-10-01-dwg` and `90-10-01-dxf` read apart in a tag or a list.
 *
 * The extension is appended AFTER the stem is slugged (and capped), so a stem
 * long enough to hit `slugifyFolder`'s 64-char cap cannot truncate it away.
 * Images from older extractions keep their names: the extractor's
 * `sourceFileId` dedupe means an extracted document is never renamed.
 */
export function buildSourceSlug(filename: string): string {
  const ext = extOf(filename);
  const stem = ext ? filename.slice(0, -(ext.length + 1)) : filename;
  const stemSlug = slugifyFolder(stem) ?? 'document';
  const extSlug = ext ? slugifyFolder(ext) : null;
  return extSlug ? `${stemSlug}-${extSlug}` : stemSlug;
}

/**
 * On-disk filename — mechanical, stable, and sortable, which is exactly what
 * the title is not.
 *
 * The leading zero-padded ordinal means a plain lexical listing of the folder
 * is reading order, so the sequence survives every surface that sorts by name
 * and never has to be reconstructed. Nothing derived from the *content* goes
 * in here: a caption reworded between two parses of the same document would
 * otherwise change the path and orphan the old bytes.
 */
export function buildImageFilename(img: EmbeddedImage, sourceSlug: string, ext = img.ext): string {
  const ordinal = String(img.ordinal).padStart(3, '0');
  const where =
    img.location?.page != null
      ? `-p${img.location.page}`
      : img.location?.slide != null
        ? `-slide${img.location.slide}`
        : img.location?.sheet
          ? `-${slugifyFolder(img.location.sheet) ?? 'sheet'}`
          : '';
  return `${ordinal}-${sourceSlug}${where}.${ext}`;
}
