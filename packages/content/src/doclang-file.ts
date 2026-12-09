/**
 * The `.dclg` of a mixed PDF, written by the core (DocLang phase 2;
 * docs/pipelines.md, "The DocLang writer"). After a complete DocLang run of
 * a mixed book (and its form and sheet reads, D4), with no model and no
 * pipeline code (the money rule):
 *
 *  1. Its pages are read from the file database the run wrote: the tab
 *     DocLang (one raw answer a page), Form fields, Sheet list and Title
 *     block. The one writer joins them (@mantle/files doclang-write.ts).
 *  2. The `.dclg` file node is written. A later write finds it by its link
 *     key `data.doclangOf` (doclangFileOf), never by its name: a rename
 *     makes no second file, and a new read is a new version (file
 *     history); the same bytes write nothing. The first write never writes
 *     over a file: `<pdf base name>.dclg` beside the PDF, or the first free
 *     name (`<base>-2.dclg`, freeName) when a file has that name.
 *     The new node takes the PDF's rights once (createPartOfFile: its home,
 *     its grants, the login it is private to). Its upload's ingest reads it
 *     (the Reader `doclang`): text, passages, its own database.
 *  3. D6: the PDF's live database moves to `pre-doclang/` (kept, never
 *     deleted; a read again patches that copy in place: fileDbOf), and the
 *     PDF keeps its metadata and one pointer as its text. The caller writes
 *     its passages again (one pointer passage).
 *
 * A step that throws leaves what is done, and its error names the step
 * (write, move, pointer): the next run is free (every page by hash) and
 * ends the same.
 */
import { createPartOfFile, db, nodes } from '@mantle/db';
import {
  deleteFileById,
  doclangPointerText,
  doclangFileOf,
  extOf,
  fileById,
  fileNameTaken,
  moveToPreDoclang,
  sanitizeFilename,
  upsertFile,
  type FileRow,
} from '@mantle/files';
import { errorMessage } from '@mantle/std';
import type { DoclangCustom } from '@mantle/files/doclang';
import {
  doclangFileXml,
  type DoclangWriteField,
  type DoclangWritePage,
} from '@mantle/files/doclang-write';
import { and, eq, sql } from 'drizzle-orm';
import type { PdfGroups } from './book-pages';
import {
  AGENT_HASH_COLUMN,
  AGENT_KEY_COLUMN,
  AGENT_MODEL_COLUMN,
  AGENT_PAGE_COLUMN,
  AGENT_TEXT_COLUMN,
  AGENT_CLASS_COLUMN,
  DOCLANG_CUT_COLUMN,
  DOCLANG_FORMAT,
  DOCLANG_RAW_COLUMN,
} from './pipeline-agent';
import type { ParsedSheet } from '@mantle/files/sheet-to-grid';

/** The tabs the writer reads, by the Agent that writes each. */
export const DOCLANG_TABS = {
  doclang: 'DocLang',
  form: 'Form fields',
  sheetList: 'Sheet list',
  titleBlock: 'Title block',
} as const;

type Rec = Readonly<Record<string, unknown>>;
const recordsOf = (t: ParsedSheet | null): Rec[] =>
  (t?.rows ?? []).map((r) => Object.fromEntries(t!.columns.map((c, i) => [c.name, r[i] ?? null])));
const str = (v: unknown): string | null =>
  v === null || v === undefined || String(v).trim() === '' ? null : String(v);
/** The page of an ask key (`page-3`, `page-3-half-1`, `page-1-title-block`). */
const pageOfKey = (key: unknown): number | null => {
  const m = /^page-(\d+)/.exec(String(key ?? ''));
  return m ? Number(m[1]) : null;
};

/**
 * The pages of the `.dclg`, from the tabs of the run's database (`tabOf`,
 * the core's read of a tab) and the page groups. Pure. `leftOut`: the form
 * or sheet reads with no rows; `partial`: those with rows that are not
 * complete, their rows in (both said in the head stamp).
 */
export function doclangPagesOf(
  tabOf: (name: string) => ParsedSheet | null,
  groups: Pick<PdfGroups, 'pages' | 'last'>,
  leftOut: readonly string[],
  partial: readonly string[] = [],
): { pages: DoclangWritePage[]; xml: string } {
  const byPage = new Map<number, DoclangWritePage>();
  const at = (n: number) => {
    let p = byPage.get(n);
    if (!p) byPage.set(n, (p = { page: n, raw: null }));
    return p;
  };
  const cut: number[] = [];
  const models = new Map<string, number>();
  for (const r of recordsOf(tabOf(DOCLANG_TABS.doclang))) {
    const n = Number(r[AGENT_PAGE_COLUMN]);
    const raw = str(r[DOCLANG_RAW_COLUMN]);
    if (!Number.isInteger(n) || n < 1 || raw === null) continue;
    at(n).raw = raw;
    if (r[DOCLANG_CUT_COLUMN] === 'yes') cut.push(n);
    const model = str(r[AGENT_MODEL_COLUMN]);
    if (model) models.set(model, (models.get(model) ?? 0) + 1);
  }
  for (const r of recordsOf(tabOf(DOCLANG_TABS.form))) {
    const n = Number(r[AGENT_PAGE_COLUMN]);
    if (!Number.isInteger(n) || n < 1) continue;
    const p = at(n);
    const field: DoclangWriteField = {
      section: str(r.Section),
      label: str(r.Label),
      value: str(r.Value),
      kind: str(r.Kind),
      sure: str(r.Sure),
    };
    p.fields = [...(p.fields ?? []), field];
  }
  const custom = (n: number, e: DoclangCustom) => {
    const p = at(n);
    p.custom = [...(p.custom ?? []), e];
  };
  for (const r of recordsOf(tabOf(DOCLANG_TABS.sheetList))) {
    const n = Number(r[AGENT_PAGE_COLUMN] ?? pageOfKey(r[AGENT_KEY_COLUMN]));
    const value = str(r[AGENT_TEXT_COLUMN]);
    if (!Number.isInteger(n) || n < 1 || !value) continue;
    const region = /-(half-\d+)$/.exec(String(r[AGENT_KEY_COLUMN] ?? ''))?.[1];
    const type = str(r[AGENT_CLASS_COLUMN]);
    custom(n, { el: 'tag', value, ...(type ? { type } : {}), ...(region ? { region } : {}) });
  }
  const fixed = new Set([AGENT_KEY_COLUMN, AGENT_MODEL_COLUMN, AGENT_HASH_COLUMN]);
  const title = tabOf(DOCLANG_TABS.titleBlock);
  for (const r of recordsOf(title)) {
    const n = pageOfKey(r[AGENT_KEY_COLUMN]);
    if (n === null) continue;
    for (const c of title!.columns) {
      const value = str(r[c.name]);
      if (fixed.has(c.name) || value === null) continue;
      custom(n, { el: 'title', name: c.name, value });
    }
  }
  const read = new Set([...byPage.values()].filter((p) => p.raw !== null).map((p) => p.page));
  const pages = [...byPage.values()].sort((a, b) => a.page - b.page);
  const model = [...models.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const xml = doclangFileXml(groups.last, pages, {
    model,
    format: DOCLANG_FORMAT,
    pagesRead: read.size,
    pagesCut: [...new Set(cut)].sort((a, b) => a - b),
    pagesUnread: groups.pages.filter((n) => !read.has(n)),
    leftOut,
    partial,
  });
  return { pages, xml };
}

/** What the writer did. */
export type DoclangFileWrite = {
  file: Pick<FileRow, 'id' | 'filename'>;
  /** False: the same bytes were there (no new version). */
  written: boolean;
  /** The kept path of the PDF's database, when it moved now. */
  moved: string | null;
};

/** The steps of writeDoclangFile, as its error names them. */
export type DoclangFileStep = 'write' | 'move' | 'pointer';

/** A throw of writeDoclangFile: the step that failed, and what is done. */
export class DoclangFileError extends Error {
  constructor(
    readonly step: DoclangFileStep,
    cause: unknown,
    dclg: string | null,
  ) {
    super(
      step === 'write'
        ? `the DocLang file was not written: ${errorMessage(cause)}`
        : step === 'move'
          ? `the DocLang file ${dclg} is written, but the PDF's database did not move to pre-doclang: ${errorMessage(cause)}`
          : `the DocLang file ${dclg} is written and the PDF's database moved, but the PDF's pointer was not written: ${errorMessage(cause)}`,
    );
  }
}

const stepOf = async <T>(step: DoclangFileStep, dclg: string | null, fn: () => Promise<T>) => {
  try {
    return await fn();
  } catch (err) {
    throw new DoclangFileError(step, err, dclg);
  }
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
 * Write the `.dclg` of the mixed PDF `pdfId` (see the file's head) from the
 * run's database at `sqlite` (`pre`: its kept copy already; nothing moves).
 * Throws a DoclangFileError that names the step.
 */
export async function writeDoclangFile(args: {
  ownerId: string;
  pdfId: string;
  sha256: string;
  sqlite: string;
  pre: boolean;
  groups: PdfGroups;
  leftOut: readonly string[];
  /** The form or sheet reads with rows that are not complete (rows in). */
  partial?: readonly string[];
  tabOf: (name: string) => ParsedSheet | null;
}): Promise<DoclangFileWrite> {
  const { ownerId, pdfId, sha256 } = args;
  const saved = await stepOf('write', null, async () => {
    const pdf = await fileById({ ownerId, fileId: pdfId });
    if (!pdf) throw new Error(`the PDF ${pdfId} is gone`);
    const { xml } = doclangPagesOf(args.tabOf, args.groups, args.leftOut, args.partial);
    const old = await doclangFileOf(ownerId, pdfId, sha256);
    const common = {
      ownerId,
      bytes: Buffer.from(xml, 'utf8'),
      // Its own link key, not sourceFileId: the .dclg is no part made from
      // the PDF (doclang-file-of.ts).
      data: { source: 'doclang', doclangOf: pdfId, sourceSha256: sha256 },
      tags: ['doclang'],
    };
    if (old) {
      // A new version of the node found by its link key, where it is now.
      const written = await upsertFile({
        ...common,
        parentPath: old.file.parentPath,
        filename: old.file.filename,
        overwrite: true,
        skipSameBytes: true,
        expectId: old.file.id,
      });
      // The same bytes from new PDF bytes (the same pages): no new version,
      // but the link names the PDF's bytes now, so it is current.
      if (written.skipped === true && !old.current) {
        await db
          .update(nodes)
          .set({
            data: sql`coalesce(${nodes.data}, '{}'::jsonb) || jsonb_build_object('sourceSha256', ${sha256}::text)`,
          })
          .where(and(eq(nodes.id, written.id), eq(nodes.ownerId, ownerId)));
      }
      return written;
    }
    // The first write: beside the PDF, under a free name (never over a
    // file), with the PDF's rights, once.
    const base = pdf.filename.slice(0, pdf.filename.length - extOf(pdf.filename).length - 1);
    const filename = await freeName(ownerId, pdf.parentPath, `${base || 'document'}.dclg`);
    const [row] = await db
      .select({ loginId: nodes.loginId })
      .from(nodes)
      .where(and(eq(nodes.id, pdfId), eq(nodes.ownerId, ownerId)));
    return createPartOfFile(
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
  });
  const moved = args.pre
    ? null
    : await stepOf('move', saved.filename, () => moveToPreDoclang(pdfId, sha256));
  // The PDF keeps its metadata and one pointer: its text is the .dclg's now
  // (its bytes still give it again), and its Agents' texts are in the .dclg.
  await stepOf('pointer', saved.filename, () =>
    db
      .update(nodes)
      .set({
        data: sql`(coalesce(${nodes.data}, '{}'::jsonb) - 'agent_text') || jsonb_build_object('text', ${doclangPointerText(saved)}::text)`,
      })
      .where(and(eq(nodes.id, pdfId), eq(nodes.ownerId, ownerId))),
  );
  return {
    file: { id: saved.id, filename: saved.filename },
    written: saved.skipped !== true,
    moved,
  };
}
