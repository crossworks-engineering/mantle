/**
 * The `.dclg` of a mixed PDF, written by the core from our own read of it
 * (docs/pipelines.md, "The DocLang writer"). No model and no pipeline code:
 * at the end of each read of a mixed book (its upload build, and each Agent
 * run on it), writeDoclangOfPdf:
 *
 *  1. reads the PDF's page groups from its file database (pdfGroupsAt). A
 *     PDF whose pages are not of two or more kinds is no mixed book: it
 *     gets no `.dclg`, and nothing is written;
 *  2. reads the tabs of that database and builds the pages
 *     (./doclang-own.ts) and the file (@mantle/files doclang-write.ts);
 *  3. writes the `.dclg`, a hidden part of the PDF (docs/workspaces.md,
 *     "Parts of a file"): `data.sourceFileId` names the PDF, so the Library
 *     does not list it and it is deleted with the PDF. It is found by the
 *     PDF (doclangFileOf), never by its name: a new read is a new version
 *     (file history), and the same bytes write nothing. The first write
 *     puts it in the PDF's own parts folder (Auto-filed, the folder its
 *     pictures go to), named after the PDF.
 *  4. gives it the PDF's rows again (copyFileRows): its home, its grants
 *     and the login it is private to. So at each read the `.dclg` has the
 *     PDF's rights, whatever changed on the PDF since the last read.
 *
 * The PDF keeps its own read: its text, its passages and its database stay
 * as they are. The `.dclg` has no database of its own: its ingest gives it
 * a page map only (server/api extract/gates.ts, isDoclangOwnNode).
 */
import { copyFileRows, createPartOfFile, db, nodes } from '@mantle/db';
import {
  deleteFileById,
  doclangFileOf,
  ensureExtractedImagesFolder,
  extOf,
  fileById,
  fileDbSqlitePath,
  upsertFile,
  type FileRow,
} from '@mantle/files';
import { and, eq, sql } from 'drizzle-orm';
import { pdfGroupsAt, type PdfGroups } from './book-pages';
import { doclangOwnPagesOf } from './doclang-own';
import { withTextTabs } from './file-database';
import { storedPdfOf } from './pdf-read';

/** What the writer did. */
export type DoclangFileWrite = {
  file: Pick<FileRow, 'id' | 'filename'>;
  /** False: the same bytes were there (no new version). */
  written: boolean;
};

/** The `.dclg` of the file database at `sqlite`, as text. Its tabs are read
 *  in one open of the file (withTextTabs): a book has one tab a table, and
 *  an open a tab stalls the event loop for minutes. */
export function doclangXmlAt(sqlite: string, groups: PdfGroups): string {
  return withTextTabs(sqlite, (tabOf) => doclangOwnPagesOf(tabOf, groups).xml);
}

/**
 * Write the `.dclg` of the PDF `pdfId` at the bytes `sha256` (see the
 * file's head). Null: no database of these bytes, or no mixed book (nothing
 * written). Throws what the write throws: the caller warns, and the next
 * read writes it again.
 */
export async function writeDoclangOfPdf(args: {
  ownerId: string;
  pdfId: string;
  sha256: string;
}): Promise<DoclangFileWrite | null> {
  const { ownerId, pdfId, sha256 } = args;
  const sqlite = await fileDbSqlitePath(pdfId, sha256);
  if (!sqlite) return null;
  const groups = pdfGroupsAt(sqlite, (await storedPdfOf(sqlite))?.kind);
  if (!groups.mixed) return null;
  const pdf = await fileById({ ownerId, fileId: pdfId });
  if (!pdf || pdf.sha256 !== sha256) return null;
  const xml = doclangXmlAt(sqlite, groups);
  const old = await doclangFileOf(ownerId, pdfId, sha256);
  const common = {
    ownerId,
    bytes: Buffer.from(xml, 'utf8'),
    // A part of the PDF (@mantle/files doclang-file-of.ts).
    data: { source: 'doclang', sourceFileId: pdfId, sourceSha256: sha256 },
    tags: ['doclang'],
  };
  let saved;
  if (old) {
    // A new version of the node found by its link key, where it is now.
    saved = await upsertFile({
      ...common,
      parentPath: old.file.parentPath,
      filename: old.file.filename,
      overwrite: true,
      skipSameBytes: true,
      expectId: old.file.id,
    });
    // The same bytes from new PDF bytes (the same pages): no new version,
    // but the link names the PDF's bytes now, so it is current.
    if (saved.skipped === true && !old.current) {
      await db
        .update(nodes)
        .set({
          data: sql`coalesce(${nodes.data}, '{}'::jsonb) || jsonb_build_object('sourceSha256', ${sha256}::text)`,
        })
        .where(and(eq(nodes.id, saved.id), eq(nodes.ownerId, ownerId)));
    }
    // The PDF's rows again: its rights now, not those of the first write.
    await copyFileRows(saved.id, pdfId);
  } else {
    // The first write: in the PDF's parts folder (the folder of its
    // pictures, named by the PDF's id so no name of it shows there), with
    // the PDF's rows.
    const key = `file ${pdfId.slice(0, 8)}`;
    const parentPath = await ensureExtractedImagesFolder({
      ownerId,
      sourceSlug: key,
      sourceTitle: key,
    });
    const base = pdf.filename.slice(0, pdf.filename.length - extOf(pdf.filename).length - 1);
    const [row] = await db
      .select({ loginId: nodes.loginId })
      .from(nodes)
      .where(and(eq(nodes.id, pdfId), eq(nodes.ownerId, ownerId)));
    saved = await createPartOfFile(
      pdfId,
      () =>
        upsertFile({
          ...common,
          parentPath,
          filename: `${base || 'document'}.dclg`,
          ...(row?.loginId ? { loginId: row.loginId } : {}),
        }),
      (f) => deleteFileById({ ownerId, fileId: f.id }).then((r) => r.ok),
    );
  }
  return { file: { id: saved.id, filename: saved.filename }, written: saved.skipped !== true };
}
