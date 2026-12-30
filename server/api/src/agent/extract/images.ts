/**
 * Extractor: Embedded-image extraction, vision ingest for image nodes, OCR ingest for scanned PDFs.
 *
 * Split out of extractor.ts on 2026-09-02 (audit, bloat B1) with behaviour
 * unchanged; the sequencer in ../extractor.ts calls into here.
 */

import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { editionFeature } from '@mantle/config';
import { createPartOfFile, db, markContentChanged, nodes } from '@mantle/db';
import { readAgainOf } from '@mantle/db/answer-cache';
import {
  CAD_EXTS,
  IMAGE_PAGE_COVER,
  MAX_EMBEDDED_IMAGES_CEILING,
  MAX_EMBEDDED_IMAGES_PER_DOC,
  PDF_MAX_BYTES,
  deleteFileById,
  doclangPartSql,
  extOf,
  ensureExtractedImagesFolder,
  isCadExt,
  isDrawingExt,
  isEnterpriseDrawingExt,
  isParserError,
  pictureOfCurrentBytesSql,
  picturesPartsOf,
  picturesStampOf,
  upsertFile,
  type PicturesPart,
} from '@mantle/files';
import { log, startTrace, step } from '@mantle/tracing';
import {
  readScannedPdf,
  SCAN_READ_MARK,
  scanKeptOf,
  scanPageFinal,
  scanShareHooks,
  scanShareOf,
  runDocumentWorker,
  runVisionWorker,
  scanCountsOf,
  scanTextOf,
  SCAN_READER_LABEL,
  type ScanUnreadReason,
} from '@mantle/runtime/agent';
import { errorMessage, ProviderWaitError, type ProviderWait } from '@mantle/std';
import { cleanText } from './text';
import {
  bookPagePictureSetOf,
  bookVisionPageCountOf,
  bookVisionPageSetOf,
  readerPassOf,
  readerStandsOverFile,
} from '@mantle/content/reader-passes';
import { formLaneMaxOf } from '@mantle/content/file-database';
import type { BookPagePicture, BookPagePictures } from '@mantle/content/book-page-pictures';
import type { EmbeddedImage } from '@mantle/files/embedded-images';
import {
  picturesByWindows,
  picturesLeftOutOf,
  picturesNeedWindows,
  type PdfPicturesRead,
} from '@mantle/content/pdf-picture-windows';
import { loadFileBytes } from './file-bytes';
import { pdfPageLiveOf } from './pdf-kind';
import { stepInOwnTrace } from './trace';

/** Picture formats that came with the parser service (anydoc's e-book assets,
 *  Visio's media parts). Approved by the owner on 2026-10-27 for NEW uploads
 *  only: every picture kept is a vision call when it is indexed, so a file
 *  already in a brain (read before, or skipped) is never opened for them,
 *  and the images backfill script does not list them. */
const NEW_UPLOAD_ONLY_IMAGE_EXTS = new Set(['epub', 'vsdx']);

/** No pass has read this file's current bytes: a new upload, or new bytes
 *  (a content change drops these keys, BYTE_DERIVED_DATA_KEYS). */
function bytesUnread(data: Record<string, unknown>): boolean {
  return (
    data.indexing_applied == null &&
    data.extract_completed_at == null &&
    data.extract_skipped == null
  );
}

/** Formats that can carry a picture worth pulling out. Deliberately narrower
 *  than INGESTABLE_EXTS — there is no point opening a .txt looking for a
 *  diagram, and every ext listed here has an extractor behind it. */
const IMAGE_BEARING_EXTS = new Set([
  'docx',
  'pdf',
  'pptx',
  'xlsx',
  'xlsm',
  'odt',
  'ods',
  'odp',
  'doc',
  // Word's backup copy (.wbk): a .doc, or a .docx when a zip.
  'wbk',
  'ppt',
  'xls',
  'xlsb',
  'rtf',
  // DWF plot sets: one thumbnail per published sheet (marked essential in
  // the extractor, so the small-image floor doesn't drop them).
  'dwf',
  // DWG, DXF and DGN drawings: one essential model-space render from the
  // parser's CAD tier.
  ...CAD_EXTS,
  ...NEW_UPLOAD_ONLY_IMAGE_EXTS,
]);

/** A part of a file that is no picture: its `.dclg` (@mantle/files
 *  doclang-file-of.ts). The queries below that read a file's parts as its
 *  pictures leave it out. */
const notDoclangPart = sql`not ${doclangPartSql(sql`${nodes.data}`)}`;

/** Tag marking a file node as derived from a document rather than uploaded.
 *  The lookup path for "show me the pictures from that manual". */
const EXTRACTED_IMAGE_TAG = 'extracted-image';

/**
 * Pull the diagrams and screenshots out of a document and save them as real
 * image files under `files/auto-filed/extracted-images/file-<file id>/`.
 *
 * This exists because some answers cannot be described, only shown: a manual's
 * screenshot of a settings screen is the answer to "how do I configure this",
 * and every text parser in the stack throws it away. Saving them as ordinary
 * `file` nodes means the rest of the system needs no special case — the
 * extractor indexes them like any image (vision describe + OCR, which reads
 * the UI labels *in* the screenshot), Pages embeds them by node id, and the
 * assistant can show them in chat.
 *
 * Shaped exactly like {@link maybeAutoTableSpreadsheet}: best-effort,
 * isolated, deduped by `data.sourceFileId` so re-ingest never doubles, and
 * incapable of blocking the text pass.
 *
 * **Cost.** Extraction itself is free — no model runs here. But each image
 * saved becomes a node the extractor will later run the vision worker over,
 * so this function's real spend is `images kept × one vision call`. That is
 * why the gate in `@mantle/files/embedded-images` is deliberately strict and
 * why the per-document cap exists. A deck of sixty slides must not turn into
 * sixty LLM calls.
 */
export async function maybeExtractEmbeddedImages(
  node: typeof nodes.$inferSelect,
  ownerId: string,
  maxImages?: number | null,
): Promise<void> {
  if (node.type !== 'file') return;
  const data = (node.data ?? {}) as Record<string, unknown>;
  // Never recurse: an extracted image is itself a file node, and must not be
  // reopened looking for images inside it.
  if (typeof data.sourceFileId === 'string') return;
  const nameForExt = typeof data.filename === 'string' ? data.filename : node.title;
  const ext = extOf(nameForExt);
  // A drawing's pictures are the drawing readers' (Enterprise Edition, switch
  // `cad`): with it off the box loads no drawing bytes and writes no step.
  if (isEnterpriseDrawingExt(ext) && !editionFeature('cad')) return;
  // A format the core reads no pictures of: its own Reader's pictures, when
  // the box has one that gives them (`produces.pictures`) and it is on where
  // the file lives (docs/pipelines.md, "Text and pictures from every
  // Reader"). Its run is the database pass's, kept for the extract. As for
  // the parser's newer picture formats, for new bytes only: every picture
  // kept is a vision call when it is indexed.
  const own =
    !IMAGE_BEARING_EXTS.has(ext) && bytesUnread(data)
      ? await readerPassOf(ownerId, node.id, ext, 'pictures')
      : null;
  if (!IMAGE_BEARING_EXTS.has(ext) && !own) return;
  if (NEW_UPLOAD_ONLY_IMAGE_EXTS.has(ext) && !bytesUnread(data)) return;

  // Dedupe: if this document already produced images from its current
  // bytes, do nothing. New bytes (a replace or a restore, data.replaced_at;
  // file history) never remove the images of the older ones: Pages embed
  // them by id, and data is never thrown away. They are marked
  // `olderVersion` (an image made from these bytes again, a restore, loses
  // the mark), and a new pass runs only when a person put the new bytes
  // there by hand (data.replaced_by 'person'): any other save (an agent's,
  // an app's, an MCP client's, an export's, the system's) keeps the older
  // images and starts no vision work.
  const sha = typeof data.sha256 === 'string' ? data.sha256 : null;
  const replacedAt = typeof data.replaced_at === 'string' ? data.replaced_at : null;
  // An image's bytes are its file's current ones: made from this sha256, or
  // (an image from before the mark) made after the last replace. The one
  // rule, the preview's too (@mantle/files file-preview.ts).
  const current = pictureOfCurrentBytesSql(
    { data: sql`${nodes.data}`, createdAt: sql`${nodes.createdAt}` },
    { sha256: sql`${sha ?? ''}`, replacedAt: sql`${replacedAt}::timestamptz` },
  );
  const marked = await db
    .update(nodes)
    .set({
      data: sql`case when ${current} then ${nodes.data} - 'olderVersion'
                     else ${nodes.data} || '{"olderVersion": true}'::jsonb end`,
    })
    .where(
      and(
        eq(nodes.ownerId, ownerId),
        eq(nodes.type, 'file'),
        sql`${nodes.data}->>'sourceFileId' = ${node.id}`,
        notDoclangPart,
        sql`((${nodes.data}->'olderVersion') is not null) = ${current}`,
      ),
    )
    .returning({ id: nodes.id });
  // A book (a PDF whose database a Reader that stands over the core's PDF
  // read wrote, P2): its page pictures are its Agent's (G1, `bookPage`),
  // never this pass's. Their count is stamped here from what is saved and
  // what is marked, so a book whose Agent has not read its marked pages yet
  // shows them; the Agent's run stamps it again.
  const book = ext === 'pdf' && !own && (await readerStandsOverFile(ownerId, node.id, data.sha256));
  if (book && sha) {
    await stampBookPagePictures(ownerId, node.id, sha).catch((err: unknown) => {
      log('extractor').warn(`page pictures not counted: ${errorMessage(err)}`);
    });
  }
  const prior = (await db.execute(sql`
    select count(*) filter (where ${current} and not (${nodes.data} ? 'bookPage'))::int as cur,
           count(*)::int as total,
           max(${nodes.updatedAt}) filter (where ${current}
             and ${nodes.data}->>'provenance' = 'sidecar_render') as render_at
      from ${nodes}
     where ${nodes.ownerId} = ${ownerId} and ${nodes.type} = 'file'
       and ${nodes.data}->>'sourceFileId' = ${node.id} and ${notDoclangPart}`)) as unknown as {
    cur: number;
    total: number;
    render_at: Date | string | null;
  }[];
  // A file that left pictures out (`data.images`, G4) is a candidate again
  // (G5): the pictures of its current bytes are kept by their sha256, and
  // only the new ones are saved (one vision call each).
  const currentCount = Number(prior[0]?.cur ?? 0);
  // A drawing's one picture is its Reader's render of these same bytes, so a
  // Reader that changed draws another picture of them (a DGN reader fix,
  // 2026-12-02: every stored render kept the lines the fix took away). A
  // person's read again after the render was saved draws it again; the same
  // picture changes nothing, another one takes the old one's place in its
  // own node (redrawCadRender).
  const redraw = isCadExt(ext) && renderIsOlderThan(readAgainOf(data), prior[0]?.render_at ?? null);
  if (currentCount > 0 && !redraw && !picturesPartsOf(data.images).embedded) return;
  const have =
    currentCount > 0 ? await extractedPicturesOf(ownerId, node.id, current) : new Set<string>();
  // Set only by the two person routes (an upload with replace, a restore):
  // a login's scope alone is no sign (apps and MCP clients run in one).
  const personStarted = data.replaced_by === 'person';
  if (replacedAt && !personStarted) {
    if (marked.length > 0) {
      log('extractor').info(
        `${marked.length} images marked as from an older version; no new image pass (the new bytes were not a person's upload or restore)`,
      );
    }
    return;
  }
  // A folder of their own when older images are there (their names would
  // clash): one per set of bytes.
  const olderImages = Number(prior[0]?.total ?? 0) > 0;
  const loaded = await loadFileBytes(node);
  if (!loaded) {
    // A byte-load failure used to return silently, which made it
    // INDISTINGUISHABLE from "this document has no pictures" — both left no
    // trace step at all. That ambiguity is the point of the fix: you could not
    // tell a document that was read and held nothing from one the pass never
    // opened, so a corpus whose bytes are unreachable (a half-finished sync, a
    // missing object) looked exactly like a corpus with no diagrams in it.
    await stepInOwnTrace(
      ownerId,
      node,
      {
        name: 'extract_images',
        kind: 'compute',
        input: { filename: nameForExt, sourceFileId: node.id },
      },
      async (h) => {
        h.setMeta({ candidates: 0, kept: 0, bytes_available: false });
        h.setError('could not load file bytes — image extraction never ran for this document');
      },
    );
    return;
  }

  const {
    extractEmbeddedImages,
    notePicturesLeftOut,
    buildImageTitles,
    buildImageFilename,
    buildSourceSlug,
  } = await import('@mantle/files/embedded-images');
  // A PDF past the size pdfjs opens is read in page windows (G2); so are the
  // pages of a long PDF past the ones one read scans, and a PDF whose one
  // read left pictures out.
  const isPdf = loaded.ext === 'pdf' && !own;
  // Every picture of a PDF is kept (Jason, 2026-11-19: "Yes, no cap"): a
  // parser job keeps MAX_EMBEDDED_IMAGES_CEILING at most, a pace, and what
  // one job leaves out is read by smaller windows. Other formats keep the
  // worker's cap (blank/0: the built-in default, not "keep none").
  const cap = isPdf
    ? MAX_EMBEDDED_IMAGES_CEILING
    : maxImages && maxImages > 0
      ? maxImages
      : MAX_EMBEDDED_IMAGES_PER_DOC;
  // A book is read by windows like any PDF, but each window keeps the scan
  // rule (a window of scanned pages alone gives no page scans).
  const whole =
    isPdf && loaded.bytes.length > PDF_MAX_BYTES
      ? null
      : await extractEmbeddedImages(loaded.bytes, loaded.ext, {
          maxImages: cap,
          ...(own ? { reader: own } : {}),
        });
  const result: PdfPicturesRead =
    isPdf && picturesNeedWindows(loaded.bytes.length, PDF_MAX_BYTES, whole)
      ? await picturesByWindows(loaded.bytes, cap, whole, undefined, { scanBook: book })
      : { ...whole!, windowsFailed: 0 };
  // The pictures the gate left out, said once the read is whole (docs/
  // files.md, "Read in part"); the cap's are `data.images` below.
  notePicturesLeftOut(result);
  // G1: a page the book reader left to vision has its page picture, saved
  // by the book's Agent with the text it read (pdf-page-read); a form-lane
  // page is read from its picture by the form Agent (pdf-form-read). The
  // pictures here that together cover half such a page or more
  // (IMAGE_PAGE_COVER: its scan, whole or in strips) are that page again:
  // they are left out, so no page is pictured or read by vision twice (a
  // form page's scan would be paid as a picture of its own). Every other
  // picture of a book is kept, a figure on a vision page too. A picture
  // whose cover is not known counts as none: kept.
  if (book) {
    const vision = await bookPagePictureSetOf(
      { id: node.id, sha256: data.sha256 },
      await pdfPageLiveOf(ownerId),
      await formLaneMaxOf(ownerId, node.id),
    );
    if (vision.size > 0) {
      result.images = withoutVisionPageScans(result.images, vision);
      result.images.forEach((img, i) => (img.ordinal = i + 1));
    }
  }
  // The pictures of the file the cap keeps, and those it found. The
  // pictures a file leaves out are stamped on it once the new ones are
  // saved (a save that failed is a picture not kept), and a stamp of an
  // earlier read that left none out goes (G4). Never fatal.
  const keptTotal = result.images.length;
  const foundTotal = keptTotal + picturesLeftOutOf(result);
  const stamp = (notSaved: number) =>
    stampPicturePart(node.id, ownerId, sha, 'embedded', {
      kept: keptTotal - notSaved,
      found: foundTotal,
      more: result.countCut === true,
    }).catch((err: unknown) => {
      log('extractor').warn(`picture count not stamped: ${errorMessage(err)}`);
    });
  // The pictures this file has from an earlier read keep their nodes (G5).
  if (have.size > 0) {
    result.images = result.images.filter((img) => !have.has(img.sha256));
  }
  if (result.images.length === 0) {
    await stamp(0);
    result.spool?.drop();
  }
  if (result.images.length === 0) {
    // Still worth a step when there WERE candidates: "this manual produced no
    // images" should be explainable from /traces rather than mysterious.
    if (result.candidates > 0) {
      await stepInOwnTrace(
        ownerId,
        node,
        { name: 'extract_images', kind: 'compute', input: { filename: loaded.filename } },
        async (h) => {
          h.setMeta({ candidates: result.candidates, kept: 0, rejected: result.rejected });
        },
      );
    } else if (isDrawingExt(ext)) {
      // CAD formats are different from a manual with no pictures: a drawing
      // ALWAYS has renderable content, so zero candidates means the render
      // tier failed (sidecar down/missing, render error) — invisible before
      // this step existed. Record the reason so /traces explains the missing
      // image child instead of leaving no trace at all.
      const reason = isCadExt(ext)
        ? await (await import('@mantle/files/dwg')).explainCadFileImageMiss(loaded.bytes, ext)
        : 'no sheets rendered and no embedded thumbnails found';
      await stepInOwnTrace(
        ownerId,
        node,
        { name: 'extract_images', kind: 'compute', input: { filename: loaded.filename } },
        async (h) => {
          h.setMeta({ candidates: 0, kept: 0 });
          h.setError(`no render produced for this drawing — ${reason}`);
        },
      );
    }
    return;
  }

  // A render drawn again that differs from the one kept: the new bytes go
  // into the old render's node (a version of it, file history), so a Page
  // that embeds it by id shows the drawing as its Reader draws it now, and
  // the file has one render. Its index (the vision read) follows the new
  // bytes as any replaced image's does: one vision call for the drawing.
  if (redraw) {
    const img = result.images[0]!;
    await stepInOwnTrace(
      ownerId,
      node,
      {
        name: 'extract_images',
        kind: 'compute',
        input: { filename: loaded.filename, sourceFileId: node.id, redraw: true },
      },
      async (h) => {
        const redrawn = await redrawCadRender(ownerId, node.id, current, savedBytesOf(img));
        h.setMeta({ candidates: result.candidates, redrawn: redrawn ? 1 : 0 });
        if (!redrawn) h.setError('the render kept was not found: the new one was not saved');
      },
    );
    await stamp(0);
    result.spool?.drop();
    return;
  }

  // Extension included (90-10-01-dwg vs 90-10-01-dxf): the image names of
  // cross-format twins differ (see buildSourceSlug).
  const sourceSlug = buildSourceSlug(loaded.filename);
  const titles = buildImageTitles(result.images, node.title || loaded.filename);

  const created = await stepInOwnTrace(
    ownerId,
    node,
    {
      name: 'extract_images',
      kind: 'compute',
      input: {
        filename: loaded.filename,
        candidates: result.candidates,
        keeping: result.images.length,
        sourceFileId: node.id,
        // Tier visibility (DWF): a box whose sidecar was down/busy shows
        // thumbnails here instead of renders — the downgrade is explainable
        // from /traces rather than only from PNG dimensions.
        ...(result.images.some((i) => i.provenance)
          ? {
              renders: result.images.filter((i) => i.provenance === 'sidecar_render').length,
              thumbnails: result.images.filter((i) => i.provenance === 'embedded_thumbnail').length,
            }
          : {}),
      },
    },
    async (h) => {
      // One folder per file, named by its id only: a new revision has the old
      // file's name and must not hit its images, and the folder is Admin's, so
      // a file Admin cannot read must not show its name there.
      const fileKey = `file ${node.id.slice(0, 8)}${olderImages && sha ? ` ${sha.slice(0, 8)}` : ''}`;
      const folderPath = await ensureExtractedImagesFolder({
        ownerId,
        sourceSlug: fileKey,
        sourceTitle: fileKey,
      });
      // A part of the file: its home and grants, once (docs/workspaces.md).
      const saveImage = (args: Parameters<typeof upsertFile>[0]) =>
        createPartOfFile(
          node.id,
          () => upsertFile(args),
          (f) => deleteFileById({ ownerId, fileId: f.id }).then((r) => r.ok),
        );
      const createdIds: string[] = [];
      const saveErrors: string[] = [];
      for (const [i, img] of result.images.entries()) {
        const title = titles[i]!;
        try {
          const saved = await saveImage({
            ownerId,
            parentPath: folderPath,
            // Private to the file's login from its insert.
            loginId: node.loginId,
            filename: buildImageFilename(img, sourceSlug),
            bytes: savedBytesOf(img),
            title,
            tags: [EXTRACTED_IMAGE_TAG, `from:${sourceSlug}`],
            data: {
              sourceFileId: node.id,
              // The bytes it was made from: an image of another sha256 is of
              // an older version (the dedupe above).
              ...(sha ? { sourceSha256: sha } : {}),
              sourceOrdinal: img.ordinal,
              sourceTotal: keptTotal,
              ...(img.location ? { sourceLocation: img.location } : {}),
              // Which tier produced the pixels (DWF: sidecar render vs the
              // container's small preview) — the predicate the backfill's
              // --upgrade-dwf mode selects on.
              ...(img.provenance ? { provenance: img.provenance } : {}),
              extractedFrom: node.title || loaded.filename,
              // Read back by the vision path so the durable index carries the
              // document this picture came from — a bare "a screenshot of a
              // settings screen" retrieves for nobody. See composeImageBody.
              imageContext: buildImageContext({
                title,
                ordinal: img.ordinal,
                total: keptTotal,
                sourceTitle: node.title || loaded.filename,
                location: img.location,
                heading: img.heading,
                caption: img.caption,
                altText: img.altText,
              }),
            },
          });
          createdIds.push(saved.id);
        } catch (err) {
          // One bad image must not cost the rest of the document — but the
          // failure must reach the trace. A console.error alone made a
          // fully-failed save loop end status=success with created:0, which
          // read exactly like "this document has no pictures" (the same
          // ambiguity the bytes_available fix above exists to kill).
          saveErrors.push(errorMessage(err));
          console.error('[extractor] embedded image save failed:', saveErrors.at(-1));
        }
      }
      h.setMeta({
        created: createdIds.length,
        candidates: result.candidates,
        rejected: result.rejected,
        folder: folderPath,
        ...(saveErrors.length > 0
          ? { save_errors: saveErrors.length, first_save_error: saveErrors[0] }
          : {}),
      });
      if (createdIds.length === 0 && saveErrors.length > 0) {
        h.setError(`every image save failed — first error: ${saveErrors[0]}`);
      }
      return createdIds;
    },
  );
  const notSaved = result.images.length - (Array.isArray(created) ? created.length : 0);
  await stamp(notSaved);
  // The pictures on disk go. A save that failed is counted (`data.images`),
  // so the file is a candidate again (G5): nothing waits on the spool.
  result.spool?.drop();
}

/**
 * The provenance header stored on an extracted image and prepended to its
 * vision description before indexing.
 *
 * Retrieval is the whole reason this exists. A vision worker looking at a
 * cropped screenshot writes something like "a mobile settings screen with
 * several input fields" — true, and useless for finding it, because nothing
 * in that sentence mentions the manual, the step, or the subject. Folding the
 * document's own words back in is what makes "how do I set the APN?" reach
 * the picture that answers it.
 */
function buildImageContext(args: {
  title: string;
  ordinal: number;
  total: number;
  sourceTitle: string;
  location?: { page?: number; slide?: number; sheet?: string };
  heading?: string;
  caption?: string;
  altText?: string;
}): string {
  const where =
    args.location?.page != null
      ? `, page ${args.location.page}`
      : args.location?.slide != null
        ? `, slide ${args.location.slide}`
        : args.location?.sheet
          ? `, sheet "${args.location.sheet}"`
          : '';
  const lines = [
    `Image ${args.ordinal} of ${args.total} from "${args.sourceTitle}"${where}.`,
    args.heading ? `Section: ${args.heading}` : '',
    args.caption ? `Caption: ${args.caption}` : '',
    args.altText ? `Alt text: ${args.altText}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

/**
 * Compose what gets indexed for an image: its document provenance first, then
 * whatever the vision worker read out of the pixels. Plain concatenation —
 * both halves are wanted verbatim in the summary, the embedding and the
 * chunks.
 */
export function composeImageBody(data: Record<string, unknown>, visionText: string): string {
  const context = typeof data.imageContext === 'string' ? data.imageContext.trim() : '';
  return context ? `${context}\n\n${visionText}` : visionText;
}

/**
 * Vision-ingest an image file node: run the default vision worker (neutral
 * describe+OCR) over the bytes, persist the result as `data.text` (+
 * `vision_model`), and RETURN the text so the caller indexes it in the same
 * extractNode pass (summary + embedding + facts). Single pass — no
 * node_ingested re-fire, no second extractor round-trip.
 *
 * This is the SINGLE durable-metadata path for images, however they entered —
 * Files upload, disk-sync watcher, MCP file_upload, AND the chat/Telegram
 * surfaces (whose own inline vision is question-aware and used only for the
 * live reply; they no longer persist `data.text`, so every image lands here).
 *
 * The early `data.text` persist is deliberate robustness: the picture stays
 * searchable even if the caller's downstream summary/embedding step later
 * fails. Best-effort otherwise: a missing/unwired/erroring vision worker
 * returns null (image stays findable by filename) — the `photo_ingest` trace's
 * extract_vision step records the reason.
 */
export async function visionIngestImageNode(
  node: typeof nodes.$inferSelect,
  ownerId: string,
): Promise<{
  text: string | null;
  failure: string | null;
  /** The vision worker really read the image. False when the bytes were
   *  missing, the worker did not run (none wired, a provider error), or its
   *  answer stopped at the token cap with no text: the caller then must not
   *  stamp the node terminal. */
  ran: boolean;
  /** The provider said "not now" (@mantle/std provider-wait.ts): the read
   *  waits in the queue (the caller raises ProviderWaitError). */
  wait?: ProviderWait;
}> {
  // Bytes from disk (uploads) or object storage (email image attachments).
  const loaded = await loadFileBytes(node);
  if (!loaded)
    return { text: null, failure: 'file bytes could not be read from disk or storage', ran: false };
  const filename = loaded.filename;

  return await startTrace(
    {
      kind: 'photo_ingest',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      data: { source: 'extractor', filename },
    },
    async () => {
      const bytes = await step(
        { name: 'read_file', kind: 'compute', input: { filename } },
        async (h) => {
          h.setMeta({ bytes: loaded.bytes.length });
          return loaded.bytes;
        },
      );
      const mimeType = loaded.mime;
      const result = await step(
        {
          name: 'extract_vision',
          kind: 'llm_call',
          input: { mime: mimeType, bytes: bytes.length },
        },
        async (h) => {
          // Neutral describe+OCR (no question) — the durable, query-independent
          // metadata pass. Shares the single vision implementation with the
          // conversational surfaces (HEIC transcode + worker resolution live
          // inside runVisionWorker). A missing/unwired/erroring worker returns
          // ran:false + a note rather than throwing; the trace records it.
          // The least thinking: a thinking model's hidden thinking filled the
          // whole answer cap and left no text (client boxes 2026-11-26: 58
          // and 17 empty answers at the cap; the sketch read's bench
          // 2026-11-11: 16 of 508 read without it, 431 with it).
          const r = await runVisionWorker({
            ownerId,
            bytes,
            mimeType,
            filename,
            leastThinking: true,
          });
          h.setMeta({
            ran: r.ran,
            note: r.note,
            model: r.model,
            adapter: r.adapterName,
            tokensIn: r.tokensIn,
            tokensOut: r.tokensOut,
            textLength: r.text.length,
            ...(r.cut ? { cut: true } : {}),
          });
          return r;
        },
      );

      if (!result.text) {
        // Nothing to index — hand the WHY up so the terminal skip names it
        // (a wrong model id fails here silently otherwise; 2026-08-31).
        // An answer cut at its token cap with no text is no verdict on the
        // picture: not terminal, so a later drain reads it again.
        return {
          text: null,
          failure: result.note ?? 'vision worker returned no text',
          ran: result.ran && !result.cut,
          ...(result.wait ? { wait: result.wait } : {}),
        };
      }
      const text = cleanText(result.text); // strip NULs the model/OCR may emit

      // Persist data.text now (robustness — survives a later index failure),
      // then hand the text back to extractNode to index in this same pass.
      await step({ name: 'persist_vision_text', kind: 'db_write' }, async (h) => {
        await db
          .update(nodes)
          .set({
            data: sql`${nodes.data} || jsonb_build_object('text', ${text}::text, 'vision_model', ${result.model ?? ''}::text)`,
            updatedAt: new Date(),
          })
          .where(and(eq(nodes.id, node.id), eq(nodes.ownerId, ownerId)));
        h.setMeta({ chars: text.length });
      });
      return { text, failure: null, ran: true };
    },
  );
}

/**
 * The native read of a PDF that found no text, kept on the node:
 * `data.native_pdf = { empty_sha256: "<sha256 of the bytes>" }` (a read that
 * found text writes `native_pdf: true` with the text). A retry of the same
 * bytes does not pay for the model call again, whatever restarted in
 * between. `native_pdf` is a byte-derived key (BYTE_DERIVED_DATA_KEYS): new
 * bytes drop it, and the sha256 keeps a stale one from ever applying to
 * other bytes.
 */
function nativeFoundNothing(node: typeof nodes.$inferSelect, sha: string): boolean {
  const mark = (node.data as Record<string, unknown> | null)?.native_pdf;
  return (
    !!mark && typeof mark === 'object' && (mark as { empty_sha256?: unknown }).empty_sha256 === sha
  );
}

async function rememberNativeEmpty(nodeId: string, ownerId: string, sha: string): Promise<void> {
  await db
    .update(nodes)
    .set({
      data: sql`jsonb_set(coalesce(${nodes.data}, '{}'::jsonb), '{native_pdf}', jsonb_build_object('empty_sha256', ${sha}::text))`,
    })
    .where(and(eq(nodes.id, nodeId), eq(nodes.ownerId, ownerId)));
}

/**
 * The document worker's native read of a PDF WITH a text layer, for a box
 * whose document worker is set to read PDFs through the model (prefer
 * native: tabular PDFs whose text layer scrambles columns). One call for the
 * whole file; its text is persisted (`data.text`, `native_pdf: true`) and
 * returned. Nothing on top: a read that gives nothing leaves the caller its
 * text layer (no page read of a typed PDF). A read of these bytes that found
 * nothing before is not paid for again (`data.native_pdf`). A scanned PDF
 * (no text layer) is never read here: it is the Scan reader's
 * ({@link ocrIngestPdfNode}).
 */
export async function nativeReadPdfNode(
  node: typeof nodes.$inferSelect,
  ownerId: string,
): Promise<{ text: string | null }> {
  const loaded = await loadFileBytes(node);
  if (!loaded) return { text: null };
  const filename = loaded.filename;
  return await startTrace(
    {
      kind: 'photo_ingest',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      data: { source: 'extractor', mode: 'pdf_native', filename },
    },
    async () => {
      const buf = loaded.bytes;
      const sha = createHash('sha256').update(buf).digest('hex');
      if (nativeFoundNothing(node, sha)) return { text: null };
      const native = await step(
        {
          name: 'extract_document',
          kind: 'llm_call',
          input: { mime: 'application/pdf', bytes: buf.length },
        },
        async (h) => {
          const r = await runDocumentWorker({
            ownerId,
            bytes: buf,
            mimeType: 'application/pdf',
            filename,
          });
          h.setMeta({
            ran: r.ran,
            note: r.note,
            model: r.model,
            textLength: r.text.length,
            tokensOut: r.tokensOut,
          });
          return r;
        },
      );
      // The provider said "not now" to the native read: the read waits in
      // the queue (extract-queue.ts); the caller keeps its text layer.
      if (native.wait) throw new ProviderWaitError(native.wait, 'document');
      if (!native.ran || !native.text.trim()) {
        if (native.ran) await rememberNativeEmpty(node.id, ownerId, sha);
        return { text: null };
      }
      const text = cleanText(native.text.trim());
      await step({ name: 'persist_vision_text', kind: 'db_write' }, async (h) => {
        await db
          .update(nodes)
          .set({
            data: sql`${nodes.data} || jsonb_build_object('text', ${text}::text, 'vision_model', ${native.model ?? ''}::text, 'native_pdf', true)`,
            updatedAt: new Date(),
          })
          .where(and(eq(nodes.id, node.id), eq(nodes.ownerId, ownerId)));
        h.setMeta({ chars: text.length, native: true });
      });
      return { text };
    },
  );
}

/** How long the extract's claim on a page holds (shared reads, @mantle/runtime
 *  scan-share.ts). Each page is claimed again just before its paid call
 *  (readScannedPdf), so the claim covers one page: its Scan reader call and
 *  a figure's vision call, each through the in-job pauses (at most
 *  30 + 90 + 180 s with a Retry-After: 10 minutes for both), and the calls
 *  themselves. A retry's own claims are its own. */
const EXTRACT_CLAIM_MS = 15 * 60_000;

/** The shared page reads on the node, as `{ scan }`, or `{}`. */
const keptScanSql = () =>
  sql`case when jsonb_typeof(${nodes.data}->'ocr'->'scan') = 'object' then jsonb_build_object('scan', ${nodes.data}->'ocr'->'scan') else '{}'::jsonb end`;

/** A chat turn on the same upload reads the shared pages now
 *  (`ocr.scan.chat_until`), as SQL on the node. */
const chatReadingSql = () =>
  sql`coalesce((${nodes.data}->'ocr'->'scan'->>'chat_until')::bigint > ${Date.now()}, false)`;

/**
 * Read a scanned / image-only PDF file node (no text layer: `parseDocumentBytes`
 * yields nothing and `readNodeBodyRaw` falls back to the filename) with the
 * Scan reader, page by page, every page (readScannedPdf, @mantle/runtime
 * scan-pdf.ts; docs/ai-workers.md, "Scanned PDFs outside a book"). A white
 * page costs nothing; a scanned page is one Scan reader call (its model on
 * the picture of the page); a read judged bad leaves the page unread (no
 * vision backup); a page mostly a figure is described by vision. The text is
 * persisted as `data.text` (+ `vision_model`, `ocr`) and RETURNED so
 * extractNode indexes it in the same pass. `data.ocr` says the pages: `true`
 * when every page was read, else `{ pages_read, pages_total, unread }` (the
 * pages unread by why), so the file shows `partial` with the reasons.
 *
 * The return keeps the dead-ends apart, so the caller records WHICH one was
 * hit rather than "no text layer": the bytes missing, a password, the file
 * too large for any page to be sent, the parser's machinery failing, no
 * Scan reader on the brain (`ran: false`, `unread.no_scan_reader`), every
 * page read badly. A busy parser or its terminal verdict throws (the extract
 * is retried, or records `document_unreadable`), with the pages read so far
 * kept on the node (ScanResume).
 */
export async function ocrIngestPdfNode(
  node: typeof nodes.$inferSelect,
  ownerId: string,
): Promise<{
  text: string | null;
  encrypted: boolean;
  bytesMissing: boolean;
  /** The parser's machinery failed (a file qpdf cannot open, a broken
   *  binary): no verdict on the document, so not `no_text_layer`. */
  rasterizeError: string | null;
  /** Every scanned page was too large to send: a verdict on the document,
   *  recorded as the terminal `pdf_too_large`. */
  tooLarge?: string;
  /** The read reached a verdict on every page (read, blank, read badly,
   *  too large, a figure not described). With no text, that is a scan with
   *  nothing readable on it; false: a page is left that a later read may
   *  read (no Scan reader, the provider failed, not cut), so it is read
   *  again later, paying only for those pages. */
  ran: boolean;
  /** The pages not read, by why (none: every page read). */
  unread?: Partial<Record<ScanUnreadReason, number>>;
  pagesTotal?: number;
  /** The node no longer takes this read (gone, other bytes, or a whole read
   *  on it): stopped with no wait, nothing recorded. */
  moot?: true;
}> {
  // Bytes from disk (uploads) or object storage (email PDF attachments).
  const loaded = await loadFileBytes(node);
  // bytesMissing = we couldn't retrieve the file at all (no disk path, and the
  // object isn't in storage — e.g. an email attachment indexed by metadata
  // whose body was never persisted). Distinct from "we have it but it's an
  // unreadable scan": the caller records `bytes_unavailable`, not the
  // misleading `no_text_layer`, so the operator knows to RE-FETCH not re-OCR.
  if (!loaded)
    return { text: null, encrypted: false, bytesMissing: true, rasterizeError: null, ran: false };
  const filename = loaded.filename;
  const none = { text: null, encrypted: false, bytesMissing: false, rasterizeError: null };

  return await startTrace(
    {
      kind: 'photo_ingest',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      data: { source: 'extractor', mode: 'pdf_scan', filename },
    },
    async () => {
      const buf = await step(
        { name: 'read_file', kind: 'compute', input: { filename } },
        async (h) => {
          h.setMeta({ bytes: loaded.bytes.length });
          return loaded.bytes;
        },
      );
      const sha = createHash('sha256').update(buf).digest('hex');
      // The reads of these bytes kept on the node (shared with a chat turn
      // on the same upload, and a try before of this extract: @mantle/runtime
      // scan-share.ts): final pages only, read again by none; a page held
      // by another reader is waited for; the rest are this read's.
      const before = await scanShareOf(node.id, sha);
      const keptBefore = [...(await scanKeptOf(node.id, sha)).values()];
      const keptPages = new Set(keptBefore.map((p) => p.page));
      const share = scanShareHooks({
        nodeId: node.id,
        sha256: sha,
        by: 'extract',
        final: scanPageFinal,
        claimMs: () => EXTRACT_CLAIM_MS,
      });

      let read: Awaited<ReturnType<typeof readScannedPdf>>;
      try {
        read = await readScannedPdf({
          ownerId,
          bytes: buf,
          sha256: sha,
          filename,
          share,
          ...(before?.total !== undefined && keptPages.size > 0
            ? { done: keptPages, pagesTotal: before.total }
            : {}),
        });
      } catch (err) {
        if (!isParserError(err)) throw err;
        // Busy, or the parser's terminal verdict on these bytes: the caller
        // retries or records it. The pages read so far are on the node.
        if (err.retryable || err.terminal) throw err;
        const msg = errorMessage(err);
        if (/password/i.test(msg)) return { ...none, encrypted: true, ran: false };
        if (err.code === 'too_large') return { ...none, tooLarge: msg, ran: false };
        return { ...none, rasterizeError: msg, ran: false };
      }
      // Moot: a page's keep did not reach the node (the node gone, of other
      // bytes, or holding a whole read). The read stops, with no wait.
      if (read.moot) return { ...none, ran: false, moot: true };
      // The provider said "not now": the read waits in the queue
      // (extract-queue.ts). Each page read before it is kept on the node
      // (data.ocr.scan, by the bytes' sha256), and each paid answer in the
      // answer cache, so the try again reads only the rest and pays for no
      // page twice.
      if (read.wait) throw new ProviderWaitError(read.wait, 'scan_reader');

      const pages = [...keptBefore, ...read.pages].sort((a, b) => a.page - b.page);
      const total = read.pagesTotal || before?.total || pages.length;
      const { read: pagesRead, unread } = scanCountsOf(pages);
      // A verdict on the content only when every page is final (read,
      // blank, read badly, too large, a figure not described). A page with
      // no Scan reader yet, no answer, or not cut is no verdict: the caller
      // leaves the file to be read again, and that read pays only for those
      // pages (the final ones stay kept).
      const ran = pages.length > 0 && pages.every(scanPageFinal);
      const text = cleanText(scanTextOf(pages, total));
      const anyUnread = Object.keys(unread).length > 0;
      if (!text) {
        // Nothing read. A verdict: the kept pages go (the caller's terminal
        // skip says why; a person's read again starts afresh), unless a chat
        // turn reads them now. No verdict: they stay, so the read again pays
        // for none of them twice.
        if (ran) {
          await db
            .update(nodes)
            .set({
              data: sql`case when ${chatReadingSql()} then ${nodes.data} else ${nodes.data} - 'ocr' end`,
            })
            .where(and(eq(nodes.id, node.id), eq(nodes.ownerId, ownerId)));
        }
        const scanned = pages.filter((p) => p.method !== 'blank' && p.method !== 'text');
        const allTooLarge = scanned.length > 0 && scanned.every((p) => p.why === 'too_large');
        return {
          ...none,
          ran,
          pagesTotal: total,
          ...(anyUnread ? { unread } : {}),
          ...(allTooLarge
            ? { tooLarge: 'every scanned page is past the size one Scan reader call may send' }
            : {}),
        };
      }

      // `ocr`: true when every page was read, else the pages read and the
      // pages unread by why (extractionOf shows `partial`, with the reasons).
      // The kept pages go with the read's end, but while a chat turn reads
      // them (then the mark is the object, with them beside it).
      const markObject = JSON.stringify({
        pages_read: pagesRead,
        pages_total: total,
        ...(anyUnread ? { unread } : {}),
        // A whole read of the scan (a chat turn takes it: scan-share.ts).
        [SCAN_READ_MARK]: true,
      });
      const ocrMark = anyUnread ? markObject : 'true';
      const model = pages.some((p) => p.method === 'scan_reader')
        ? SCAN_READER_LABEL
        : (read.model ?? '');
      await step({ name: 'persist_vision_text', kind: 'db_write' }, async (h) => {
        await db
          .update(nodes)
          .set({
            data: sql`${nodes.data} || jsonb_build_object('text', ${text}::text, 'vision_model', ${model}::text, 'ocr', case when ${chatReadingSql()} then ${markObject}::jsonb || jsonb_build_object('scan', ${nodes.data}->'ocr'->'scan') else ${ocrMark}::jsonb end)`,
            updatedAt: new Date(),
          })
          .where(and(eq(nodes.id, node.id), eq(nodes.ownerId, ownerId)));
        h.setMeta({ chars: text.length, pages: pagesRead, pages_total: total, unread });
      });
      return {
        ...none,
        text,
        ran: true,
        pagesTotal: total,
        ...(anyUnread ? { unread } : {}),
      };
    },
  );
}

// ─── pictures: page windows and the honest count (G2, G4, G5) ─────────────

/** The sha256 of each picture already extracted from this file, of its
 *  current bytes (`current`: the dedupe's rule, file history). */
/**
 * Whether a drawing's stored render is older than a person's read again of
 * the drawing: the one case its render is drawn again from the same bytes.
 * No read again, or no render: false. Pure, so the rule can be pinned.
 */
export function renderIsOlderThan(readAgain: Date | null, renderAt: Date | string | null): boolean {
  if (!readAgain || !renderAt) return false;
  const at = new Date(renderAt).getTime();
  return Number.isFinite(at) && at < readAgain.getTime();
}

/**
 * Put a drawing's new render into the node of the render kept (the newest
 * one of its current bytes): same folder, same name, that node only
 * (`expectId`), so the write is a new version of it and never a second
 * picture. False when there is no such node.
 */
async function redrawCadRender(
  ownerId: string,
  fileId: string,
  current: ReturnType<typeof sql>,
  bytes: Buffer,
): Promise<boolean> {
  const rows = (await db.execute(sql`
    select ${nodes.id} as id, ${nodes.data}->>'filename' as filename, ${nodes.path}::text as parent
      from ${nodes}
     where ${nodes.ownerId} = ${ownerId} and ${nodes.type} = 'file'
       and ${nodes.data}->>'sourceFileId' = ${fileId}
       and ${nodes.data}->>'provenance' = 'sidecar_render'
       and ${current}
     order by ${nodes.updatedAt} desc
     limit 1`)) as unknown as { id: string; filename: string | null; parent: string | null }[];
  const kept = rows[0];
  if (!kept?.filename || !kept.parent) return false;
  await upsertFile({
    ownerId,
    parentPath: kept.parent,
    filename: kept.filename,
    bytes,
    overwrite: true,
    expectId: kept.id,
  });
  return true;
}

async function extractedPicturesOf(
  ownerId: string,
  fileId: string,
  current: ReturnType<typeof sql>,
): Promise<Set<string>> {
  const rows = await db
    .select({ sha: sql<string | null>`${nodes.data}->>'sha256'` })
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, ownerId),
        eq(nodes.type, 'file'),
        sql`${nodes.data}->>'sourceFileId' = ${fileId}`,
        notDoclangPart,
        current,
      ),
    );
  return new Set(rows.map((r) => r.sha ?? '').filter((s) => s !== ''));
}

/** A book's pictures but those of a page left to vision (`vision`) that
 *  together cover half the page or more (IMAGE_PAGE_COVER: its scan, whole
 *  or in strips): that page's picture is the Agent's (G1). A picture whose
 *  cover is not known counts as none. */
export function withoutVisionPageScans<T extends Pick<EmbeddedImage, 'location' | 'pageCover'>>(
  images: readonly T[],
  vision: ReadonlySet<number>,
): T[] {
  const cover = new Map<number, number>();
  for (const img of images) {
    const page = img.location?.page;
    if (page != null && vision.has(page)) {
      cover.set(page, (cover.get(page) ?? 0) + (img.pageCover ?? 0));
    }
  }
  return images.filter((img) => {
    const page = img.location?.page;
    return page == null || (cover.get(page) ?? 0) < IMAGE_PAGE_COVER;
  });
}

/** The bytes of a picture to save. A picture read from disk that is gone
 *  (its spool was dropped) is a failed save, counted as one not kept, never
 *  an empty picture saved as if it were the page. */
export function savedBytesOf(img: Pick<EmbeddedImage, 'bytes'>): Buffer {
  const bytes = img.bytes;
  if (bytes.length === 0) throw new Error('the picture is no longer on disk');
  return bytes;
}

/**
 * Stamp one part of the pictures a file left out (G1, G4; picturesStampOf,
 * packages/files/src/extraction-status.ts): `embedded`, the pictures this
 * pass read (left out over the cap, the parser's answer budget, or a page
 * window that could not be read: each such window counts as one picture
 * found and not kept, at least), or `pages`, a book's page pictures (its
 * Agent's). The other part stands as it is. A file whose parts leave none
 * out has the key taken off, so a raised cap that fetched the rest clears
 * the badge (G5). Byte-derived (migration 0386): new bytes drop it. Only
 * while the node holds the bytes `sha` (null: a node with no sha256).
 */
async function stampPicturePart(
  nodeId: string,
  ownerId: string,
  sha: string | null,
  part: 'embedded' | 'pages',
  counts: { kept: number; found: number; more?: boolean },
): Promise<void> {
  const here = and(
    eq(nodes.id, nodeId),
    eq(nodes.ownerId, ownerId),
    sql`coalesce(${nodes.data}->>'sha256', '') = ${sha ?? ''}`,
  );
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('mantle.keep_updated_at', 'on', true)`);
    // The row locked: the other part's owner stamps after this one.
    const [row] = await tx
      .select({ images: sql<unknown>`${nodes.data}->'images'` })
      .from(nodes)
      .where(here)
      .for('update');
    if (!row) return;
    const next = picturesStampOf(row.images, part, counts);
    if (next === null && row.images == null) return;
    await tx
      .update(nodes)
      .set({
        data:
          next === null
            ? sql`${nodes.data} - 'images'`
            : sql`${nodes.data} || jsonb_build_object('images', ${JSON.stringify(next)}::jsonb)`,
      })
      .where(here);
  });
}

// ─── G1: a book's page pictures, saved by its Agent ──────────────────────

/** The page pictures of a book's bytes that hold their text (G1,
 *  `data.bookPage`): the pages done. */
async function savedPagePicturesOf(
  ownerId: string,
  fileId: string,
  sha: string,
): Promise<Set<number>> {
  const rows = await db
    .select({ page: sql<number | null>`(${nodes.data}->>'bookPage')::int` })
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerId, ownerId),
        eq(nodes.type, 'file'),
        sql`${nodes.data}->>'sourceFileId' = ${fileId}`,
        sql`${nodes.data}->>'sourceSha256' = ${sha}`,
        sql`${nodes.data} ? 'bookPage'`,
        sql`coalesce(trim(${nodes.data}->>'text'), '') <> ''`,
      ),
    );
  return new Set(rows.map((r) => Number(r.page)).filter((n) => Number.isInteger(n) && n >= 1));
}

/**
 * Stamp a book's page pictures (`data.images.pages`, G1) from durable state:
 * the pages its reader marked for vision (the tab Pages of its database at
 * these bytes, every one of them) and the page pictures of these bytes
 * saved with their text. A marked page with none (not read yet, a draw or a
 * read that failed, past the Agent's option `pages` or its 10,000 pages)
 * shows the book `partial`. No model, no job.
 */
export async function stampBookPagePictures(
  ownerId: string,
  fileId: string,
  sha: string,
): Promise<PicturesPart> {
  const live = await pdfPageLiveOf(ownerId);
  // The pages the office Agent reads (pageLanesOf): in a book every scanned
  // page; a typed form page the form Agent alone reads has no page picture.
  const formMax = await formLaneMaxOf(ownerId, fileId);
  const marked = await bookVisionPageSetOf({ id: fileId, sha256: sha }, live, formMax);
  const found = Math.max(
    marked.size,
    await bookVisionPageCountOf({ id: fileId, sha256: sha }, live, formMax),
  );
  const saved = marked.size > 0 ? await savedPagePicturesOf(ownerId, fileId, sha) : new Set();
  const counts = { kept: [...marked].filter((n) => saved.has(n)).length, found };
  await stampPicturePart(fileId, ownerId, sha, 'pages', counts);
  return counts;
}

/**
 * Where the Agent `pdf-page-read` saves a book's page pictures (G1,
 * packages/content/src/book-page-pictures.ts), for its run on the file
 * `fileId` at the bytes `sha` (pipeline-run.ts). Each picture is a part of
 * the book (createPartOfFile: its home and grants), private to the book's
 * login, in the book's pictures folder, with `bookPage` and its text: the
 * Agent's reading of the page is its description, so it never takes a
 * vision call of its own (load-body.ts). A page saved again (a picture of
 * the page lost its row) is written over in place. No model is asked here.
 */
export function bookPagePicturesFor(
  ownerId: string,
  fileId: string,
  sha: string,
): BookPagePictures {
  const book = async () => {
    const [node] = await db
      .select()
      .from(nodes)
      .where(and(eq(nodes.id, fileId), eq(nodes.ownerId, ownerId)));
    return node && node.type === 'file' ? node : null;
  };
  return {
    done: () => savedPagePicturesOf(ownerId, fileId, sha),
    count: async () => {
      await stampBookPagePictures(ownerId, fileId, sha);
    },
    save: async (pictures: readonly BookPagePicture[]) => {
      const node = await book();
      const data = (node?.data ?? {}) as Record<string, unknown>;
      // Only while the book holds the bytes the pages were read from.
      if (!node || data.sha256 !== sha || pictures.length === 0) return 0;
      const { buildSourceSlug, describeImageBytes } = await import('@mantle/files/embedded-images');
      const filename = typeof data.filename === 'string' ? data.filename : node.title;
      const sourceTitle = node.title || filename;
      const sourceSlug = buildSourceSlug(filename);
      // One folder a set of bytes when pictures of older bytes are there
      // (their names would clash), as the core's picture pass names it.
      const [older] = (await db.execute(sql`
        select exists (select 1 from ${nodes}
          where ${nodes.ownerId} = ${ownerId} and ${nodes.type} = 'file'
            and ${nodes.data}->>'sourceFileId' = ${fileId} and ${notDoclangPart}
            and ${nodes.data}->>'sourceSha256' is distinct from ${sha}) as older`)) as unknown as {
        older: boolean;
      }[];
      const fileKey = `file ${fileId.slice(0, 8)}${older?.older ? ` ${sha.slice(0, 8)}` : ''}`;
      const folderPath = await ensureExtractedImagesFolder({
        ownerId,
        sourceSlug: fileKey,
        sourceTitle: fileKey,
      });
      const stem = sourceTitle.replace(/\.[a-z0-9]{1,6}$/i, '');
      // The text each page picture of these bytes holds now: a save again
      // that changes it is indexed again.
      const before = new Map(
        (
          await db
            .select({ id: nodes.id, text: sql<string | null>`${nodes.data}->>'text'` })
            .from(nodes)
            .where(
              and(
                eq(nodes.ownerId, ownerId),
                eq(nodes.type, 'file'),
                sql`${nodes.data}->>'sourceFileId' = ${fileId}`,
                sql`${nodes.data}->>'sourceSha256' = ${sha}`,
                sql`${nodes.data} ? 'bookPage'`,
              ),
            )
        ).map((r) => [r.id, r.text]),
      );
      let saved = 0;
      for (const p of pictures) {
        // The book may take new bytes while a window saves: a picture of
        // the old ones is not saved after that.
        const [still] = await db
          .select({ sha: sql<string | null>`${nodes.data}->>'sha256'` })
          .from(nodes)
          .where(and(eq(nodes.id, fileId), eq(nodes.ownerId, ownerId)));
        if (still?.sha !== sha) break;
        const ext = describeImageBytes(p.bytes, p.mime === 'image/jpeg' ? 'jpg' : 'png').ext;
        try {
          const part = await createPartOfFile(
            fileId,
            () =>
              upsertFile({
                ownerId,
                parentPath: folderPath,
                loginId: node.loginId,
                filename: `${sourceSlug}-page-${String(p.page).padStart(5, '0')}.${ext}`,
                bytes: p.bytes,
                overwrite: true,
                title: `${stem}, page ${p.page}`,
                tags: [EXTRACTED_IMAGE_TAG, `from:${sourceSlug}`],
                data: {
                  sourceFileId: fileId,
                  sourceSha256: sha,
                  sourceLocation: { page: p.page },
                  bookPage: p.page,
                  text: p.text,
                  extractedFrom: sourceTitle,
                  imageContext: `A picture of page ${p.page} of "${sourceTitle}", read by vision.`,
                },
              }),
            (f) => deleteFileById({ ownerId, fileId: f.id }).then((r) => r.ok),
          );
          // A write over a page picture of other bytes (a page drawn again
          // whose picture differs) drops the text with the old bytes' keys,
          // and a write over the same bytes with new text indexes nothing
          // by itself: either way the text is set, through the one door of
          // a re-index. A new picture is indexed as it is made.
          const [now] = await db
            .select({ text: sql<string | null>`${nodes.data}->>'text'` })
            .from(nodes)
            .where(and(eq(nodes.id, part.id), eq(nodes.ownerId, ownerId)));
          const wasThere = before.has(part.id);
          if (now && (now.text !== p.text || (wasThere && before.get(part.id) !== p.text))) {
            await db.transaction(async (tx) => {
              await tx
                .update(nodes)
                .set({
                  data: sql`${nodes.data} || jsonb_build_object('text', ${p.text}::text)`,
                  updatedAt: new Date(),
                })
                .where(and(eq(nodes.id, part.id), eq(nodes.ownerId, ownerId)));
              await markContentChanged(tx, { id: part.id, type: 'file' }, ['content']);
            });
          }
          saved += 1;
        } catch (err) {
          // Not done: the page is counted as not read, and the next run of
          // the Agent saves it (its text is in the tab, so no second call).
          log('extractor').warn(`page ${p.page} picture not saved: ${errorMessage(err)}`);
        }
      }
      return saved;
    },
  };
}

/**
 * Stamp the pages a Reader read of a book it read in page windows (P2,
 * load-body.ts): `ocr = { pages_read, pages_total }` when a window could
 * not be read, as the OCR of a scan stamps it, so the book shows `partial`
 * (extractionOf); a book read whole carries no `ocr` (one of an older
 * read goes). Only while the node holds the bytes `sha256`. Here because
 * `ocr` is this module's key.
 */
export async function stampReaderPages(
  nodeId: string,
  ownerId: string,
  sha256: string,
  pages: { read: number; total: number },
): Promise<void> {
  await db
    .update(nodes)
    .set({
      // The Scan reader's shared page reads (`ocr.scan`: a chat turn's, for
      // the book's Agent to take) stay beside the mark.
      data:
        pages.read < pages.total
          ? sql`${nodes.data} || jsonb_build_object('ocr', jsonb_build_object('pages_read', ${pages.read}::int, 'pages_total', ${pages.total}::int) || ${keptScanSql()})`
          : sql`case when ${keptScanSql()} = '{}'::jsonb then ${nodes.data} - 'ocr' else ${nodes.data} || jsonb_build_object('ocr', ${keptScanSql()}) end`,
    })
    .where(
      and(
        eq(nodes.id, nodeId),
        eq(nodes.ownerId, ownerId),
        sql`${nodes.data}->>'sha256' = ${sha256}`,
      ),
    );
}
