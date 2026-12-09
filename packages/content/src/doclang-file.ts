/**
 * The `.dclg` of a mixed PDF, written by the core (DocLang phase 2;
 * docs/pipelines.md, "The DocLang writer"). After a complete DocLang run of
 * a mixed book (and its form and sheet reads, D4), with no model and no
 * pipeline code (the money rule):
 *
 *  1. Its pages are read from the file database the run wrote: the tab
 *     DocLang (one raw answer a page), Form fields, Sheet list and Title
 *     block. The one writer joins them (@mantle/files doclang-write.ts).
 *  2. The file node `<pdf base name>.dclg` beside the PDF is written: found
 *     by `data.sourceFileId` first (doclangFileOf), so a rename makes no
 *     second file and a new read is a new version (file history); the same
 *     bytes write nothing. Its upload's ingest reads it (the Reader
 *     `doclang`): text, passages, its own database.
 *  3. D6: the PDF's live database moves to `pre-doclang/` (kept, never
 *     overwritten; a read again runs on that copy: fileDbOf), and the PDF
 *     keeps its metadata and one pointer as its text. The caller writes its
 *     passages again (one pointer passage).
 *
 * A step that throws leaves what is done: the next run is free (every page
 * by hash) and ends the same.
 */
import { db, nodes, withCreateHome } from '@mantle/db';
import {
  doclangPointerText,
  doclangFileOf,
  extOf,
  fileById,
  moveToPreDoclang,
  upsertFile,
  type FileRow,
} from '@mantle/files';
import type { DoclangCustom } from '@mantle/files/doclang';
import {
  doclangFileXml,
  type DoclangWriteField,
  type DoclangWritePage,
} from '@mantle/files/doclang-write';
import { and, eq, sql } from 'drizzle-orm';
import type { PdfGroups } from './book-pages';
import { readFileRowNow } from './file-database';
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
 * or sheet reads that did not run (said in the head stamp).
 */
export function doclangPagesOf(
  tabOf: (name: string) => ParsedSheet | null,
  groups: Pick<PdfGroups, 'pages' | 'last'>,
  leftOut: readonly string[],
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

/**
 * Write the `.dclg` of the mixed PDF `pdfId` (see the file's head) from the
 * run's database at `sqlite` (`pre`: its kept copy already; nothing moves).
 */
export async function writeDoclangFile(args: {
  ownerId: string;
  pdfId: string;
  sha256: string;
  sqlite: string;
  pre: boolean;
  groups: PdfGroups;
  leftOut: readonly string[];
  tabOf: (name: string) => ParsedSheet | null;
}): Promise<DoclangFileWrite> {
  const { ownerId, pdfId, sha256 } = args;
  const pdf = await fileById({ ownerId, fileId: pdfId });
  if (!pdf) throw new Error(`the PDF ${pdfId} is gone`);
  const { xml } = doclangPagesOf(args.tabOf, args.groups, args.leftOut);
  const old = await doclangFileOf(ownerId, pdfId, sha256);
  const base = pdf.filename.slice(0, pdf.filename.length - extOf(pdf.filename).length - 1);
  // A new .dclg is homed where the PDF is (a version keeps its own home).
  const home = (await readFileRowNow(pdfId, ownerId))?.home ?? null;
  const write = () =>
    upsertFile({
      ownerId,
      parentPath: old?.file.parentPath ?? pdf.parentPath,
      filename: old?.file.filename ?? `${base || 'document'}.dclg`,
      bytes: Buffer.from(xml, 'utf8'),
      overwrite: true,
      skipSameBytes: true,
      ...(old ? { expectId: old.file.id } : {}),
      data: { source: 'doclang', sourceFileId: pdfId, sourceSha256: sha256 },
      tags: ['doclang'],
    });
  const saved = home
    ? await withCreateHome({ createWs: home, privateWs: null }, write)
    : await write();
  // The same bytes from new PDF bytes (the same pages): no new version, but
  // the link names the PDF's bytes now, so it is current.
  if (saved.skipped === true && old?.current !== true) {
    await db
      .update(nodes)
      .set({
        data: sql`coalesce(${nodes.data}, '{}'::jsonb) || jsonb_build_object('sourceSha256', ${sha256}::text)`,
      })
      .where(and(eq(nodes.id, saved.id), eq(nodes.ownerId, ownerId)));
  }
  const moved = args.pre ? null : await moveToPreDoclang(pdfId, sha256);
  // The PDF keeps its metadata and one pointer: its text is the .dclg's now
  // (its bytes still give it again), and its Agents' texts are in the .dclg.
  await db
    .update(nodes)
    .set({
      data: sql`(coalesce(${nodes.data}, '{}'::jsonb) - 'agent_text') || jsonb_build_object('text', ${doclangPointerText(saved)}::text)`,
    })
    .where(and(eq(nodes.id, pdfId), eq(nodes.ownerId, ownerId)));
  return {
    file: { id: saved.id, filename: saved.filename },
    written: saved.skipped !== true,
    moved,
  };
}
