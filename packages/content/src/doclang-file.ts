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
 *  3. writes the `.dclg` file node. A later write finds it by its link key
 *     `data.doclangOf` (doclangFileOf), never by its name: a rename makes no
 *     second file, and a new read is a new version (file history); the same
 *     bytes write nothing. The first write never writes over a file:
 *     `<pdf base name>.dclg` beside the PDF, or the first free name
 *     (`<base>-2.dclg`, freeName). The new node takes the PDF's rights once
 *     (createPartOfFile: its home, its grants, the login it is private to).
 *
 * The PDF keeps its own read: its text, its passages and its database stay
 * as they are. The `.dclg` has no database of its own: its ingest gives it
 * a page map only (server/api extract/gates.ts, isDoclangOwnNode).
 */
import { createPartOfFile, db, nodes } from '@mantle/db';
import {
  deleteFileById,
  doclangFileOf,
  extOf,
  fileById,
  fileDbSqlitePath,
  fileNameTaken,
  sanitizeFilename,
  upsertFile,
  type FileRow,
} from '@mantle/files';
import { and, eq, sql } from 'drizzle-orm';
import { pdfGroupsAt } from './book-pages';
import { doclangOwnPagesOf } from './doclang-own';
import { textTabAt } from './file-database';
import { storedPdfOf } from './pdf-read';

/** What the writer did. */
export type DoclangFileWrite = {
  file: Pick<FileRow, 'id' | 'filename'>;
  /** False: the same bytes were there (no new version). */
  written: boolean;
};

/** The names a free-name look tries, at most: then the write is refused. */
const FREE_NAME_TRIES = 1000;

/** The stem of a numbered name: sanitizeFilename cuts a stem at 180
 *  characters, so its `-<n>` stays in the name. */
const FREE_NAME_STEM = 170;

/** The first name of `want` no file in the folder has: `want`, then
 *  `<stem>-2`, `<stem>-3` and so on. Each name is cleaned by
 *  sanitizeFilename, as upsertFile does, before fileNameTaken asks it
 *  (whatever the caller reads), so the name we check is the name written. */
async function freeName(ownerId: string, parentPath: string, want: string): Promise<string> {
  const clean = sanitizeFilename(want) ?? 'document.dclg';
  const dot = clean.lastIndexOf('.');
  const stem = (dot > 0 ? clean.slice(0, dot) : clean).slice(0, FREE_NAME_STEM);
  const ext = dot > 0 ? clean.slice(dot) : '';
  for (let i = 1; i <= FREE_NAME_TRIES; i += 1) {
    const name = sanitizeFilename(i === 1 ? clean : `${stem}-${i}${ext}`) ?? clean;
    if (!(await fileNameTaken(ownerId, parentPath, name))) return name;
  }
  throw new Error(`no free name for ${want} in its folder`);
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
  const { xml } = doclangOwnPagesOf((name) => textTabAt(sqlite, name), groups);
  const old = await doclangFileOf(ownerId, pdfId, sha256);
  const common = {
    ownerId,
    bytes: Buffer.from(xml, 'utf8'),
    // Its own link key, not sourceFileId: the .dclg is no part made from
    // the PDF (@mantle/files doclang-file-of.ts).
    data: { source: 'doclang', doclangOf: pdfId, sourceSha256: sha256 },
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
  } else {
    // The first write: beside the PDF, under a free name (never over a
    // file), with the PDF's rights, once.
    const base = pdf.filename.slice(0, pdf.filename.length - extOf(pdf.filename).length - 1);
    const filename = await freeName(ownerId, pdf.parentPath, `${base || 'document'}.dclg`);
    const [row] = await db
      .select({ loginId: nodes.loginId })
      .from(nodes)
      .where(and(eq(nodes.id, pdfId), eq(nodes.ownerId, ownerId)));
    saved = await createPartOfFile(
      pdfId,
      () =>
        upsertFile({
          ...common,
          parentPath: pdf.parentPath,
          filename,
          ...(row?.loginId ? { loginId: row.loginId } : {}),
        }),
      (f) => deleteFileById({ ownerId, fileId: f.id }).then((r) => r.ok),
    );
  }
  return { file: { id: saved.id, filename: saved.filename }, written: saved.skipped !== true };
}
