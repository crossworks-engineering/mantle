/**
 * The file databases a caller may read, in every folder (or under one): what
 * the "Data files" view in Files and `file_list` with `data` list. A member sees
 * the files they may open by hand, each with the state of its database.
 *
 * Rights are the two checks of every reader of a file's rows (file-data.ts):
 * the rows are read in the caller's scope, then fileDataRefusals. A row it
 * refuses is left out, as file_sql would say no to it. The HTTP route adds its
 * own email rule for a key (withoutMail), as its other lists do: on HTTP a key's
 * areas are not in the caller's facts.
 *
 * The state is read for the listed rows only: one look per row at its two
 * names, a few at a time, and a `.none` is opened for its word. XML is listed
 * only when it has a name: most XML is no Microsoft Project plan, and a plan
 * that has not been built yet looks the same as any other XML. A PDF is
 * listed only when it has a database: most PDFs are documents. The folder of
 * databases is read once for the ids that have one, and only those PDF rows
 * are read at all, so the documents of a brain take no place in the scan.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { and, asc, eq, sql } from 'drizzle-orm';
import { db, fileJobsFor, itemHomeSql, nodes, type FileJobs } from '@mantle/db';
import { errorMessage } from '@mantle/std';
import { log } from '@mantle/tracing';
import {
  fileDataExt,
  fileDataListKeys,
  fileDataRefusals,
  tableFileFilter,
  withDataView,
} from './file-data';
import { extractionWithQueue, type FileExtraction } from './extraction-status';
import { filePreviewsOrNone, type FilePreview } from './file-preview';
import { fileStatusOf, type FileStatus } from './file-status';
import {
  anyPipelineOff,
  pipelineVersionsOf,
  staleOf,
  type InstalledPipeline,
  type PipelineReadStamp,
  type ReadByStamp,
} from './read-stamp';
import {
  fileDbPaths,
  fileIdsWithDatabase,
  fileSha256Of,
  filesRootMounted,
  finishedFileDbNames,
  readFileDbNone,
  type FileDbNoneWord,
} from './file-dbs';

/** The state of a file's database: built, a word for why there are no rows,
 *  or not built yet (just uploaded, or waiting for the rebuild). */
export type DataFileState = 'ready' | FileDbNoneWord | 'not-built';

/** One file that has, or will have, a database. */
export type DataFileRow = {
  id: string;
  parentPath: string;
  filename: string;
  extension: string;
  sizeBytes: number;
  updatedAt: string;
  database: {
    state: DataFileState;
    /** The database's size on disk, when it is built. */
    bytes: number | null;
  };
};

/** The most rows one list returns. */
export const DATA_FILES_MAX = 2000;

/** A folder path a list may be limited to: ltree labels. */
export const DATA_FILES_UNDER = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+){0,30}$/;

/** The most file rows one list reads, kept or not, and a page of them. */
const DATA_FILES_SCAN = 20_000;
const SCAN_PAGE = 500;

/** How many rows are looked at on disk at once. */
const DISK_BATCH = 32;

/** A row's state on disk: its database, its word, or neither. */
export async function fileDbStateOf(
  id: string,
  sha: unknown,
): Promise<{ state: DataFileState; bytes: number | null; named: boolean }> {
  const names = fileDbPaths(id, sha);
  if (!names) return { state: 'not-built', bytes: null, named: false };
  const built = await fs.stat(names.sqlite).catch(() => null);
  if (built?.isFile()) return { state: 'ready', bytes: built.size, named: true };
  const word = await readFileDbNone(id, sha);
  return word
    ? { state: word, bytes: null, named: true }
    : { state: 'not-built', bytes: null, named: false };
}

/**
 * Every table-type file the caller may read, by folder then name, with the
 * state of its database. `under` limits it to a folder and its sub-folders.
 * `truncated` says the list stopped at the cap. `dbExts`: the file types of
 * the box that get a database (the registry's, boxPipelines in
 * @mantle/content).
 */
export async function listDataFiles(
  ownerId: string,
  opts: { limit?: number; under?: string; dbExts: ReadonlySet<string> },
): Promise<{ files: DataFileRow[]; truncated: boolean }> {
  // With no mount every file would read as not built: that is no answer.
  if (!(await filesRootMounted())) {
    throw new Error('listDataFiles: the files root is not mounted in this process');
  }
  if (opts.under !== undefined && !DATA_FILES_UNDER.test(opts.under)) {
    throw new Error('listDataFiles: `under` is not a folder path');
  }
  const limit = Math.min(DATA_FILES_MAX, Math.max(1, opts.limit ?? DATA_FILES_MAX));
  const where = and(
    eq(nodes.ownerId, ownerId),
    tableFileFilter({ xml: true, pdf: await fileIdsWithDatabase(), dbExts: opts.dbExts }),
    opts.under ? sql`${nodes.path} <@ ${opts.under}::ltree` : undefined,
  );
  // Rows are read a page at a time and filtered before they count, so a
  // refused row, an XML with no name or a PDF with no database never takes a place in the list. The
  // scan stops at DATA_FILES_SCAN rows: past it the list says it is cut.
  const files: DataFileRow[] = [];
  let offset = 0;
  let more = true;
  while (more && files.length <= limit && offset < DATA_FILES_SCAN) {
    const rows = await db
      .select({
        id: nodes.id,
        path: sql<string>`${nodes.path}::text`,
        title: nodes.title,
        updatedAt: nodes.updatedAt,
        sizeBytes: sql<string | null>`${nodes.data}->>'size_bytes'`,
        data: fileDataListKeys(),
      })
      .from(nodes)
      .where(where)
      .orderBy(asc(nodes.path), asc(nodes.title), asc(nodes.id))
      .limit(SCAN_PAGE)
      .offset(offset);
    offset += rows.length;
    more = rows.length === SCAN_PAGE;
    const refused = await fileDataRefusals(ownerId, rows, opts.dbExts);
    const page = rows.filter((row) => !refused.has(row.id));
    for (let i = 0; i < page.length && files.length <= limit; i += DISK_BATCH) {
      const batch = page.slice(i, i + DISK_BATCH);
      const states = await Promise.all(
        batch.map((row) => fileDbStateOf(row.id, fileSha256Of(row))),
      );
      batch.forEach((row, j) => {
        const { state, bytes, named } = states[j]!;
        const ext = fileDataExt(row);
        if (ext === 'xml' && !named) return;
        // A PDF is a data file only with a database: most PDFs are documents
        // (no name, or the word no-rows), and one the parser could not read
        // keeps a word only so that it is not read again. The query took the
        // PDFs with a database at any bytes; this is the check at these bytes.
        if (ext === 'pdf' && state !== 'ready') return;
        const filename = (row.data as { filename?: unknown } | null)?.filename;
        files.push({
          id: row.id,
          parentPath: row.path,
          filename: typeof filename === 'string' ? filename : row.title,
          extension: ext,
          sizeBytes: Number(row.sizeBytes ?? 0),
          updatedAt: row.updatedAt.toISOString(),
          database: { state, bytes },
        });
      });
    }
  }
  const truncated = files.length > limit || (more && offset >= DATA_FILES_SCAN);
  files.length = Math.min(files.length, limit);
  return { files, truncated };
}

/** A row's state for its status, from the folder's names (one read for
 *  the whole list): built or not is the name alone; only a `.none` is
 *  opened, for its word. No size: that is the processing answer's. */
async function rowDbState(id: string, sha: unknown, names: Set<string>): Promise<DataFileState> {
  const own = fileDbPaths(id, sha);
  if (!own) return 'not-built';
  if (names.has(path.basename(own.sqlite))) return 'ready';
  if (!names.has(path.basename(own.none))) return 'not-built';
  return (await readFileDbNone(id, sha)) ?? 'not-built';
}

/** The queue's jobs and dead letters of these rows, or none when the queue
 *  cannot be read: the job is a side note of a row, and never breaks a list
 *  of files. The fault is logged. */
async function jobsOrNone(ids: readonly string[]): Promise<FileJobs> {
  try {
    return await fileJobsFor(ids);
  } catch (err) {
    log('files').warn(`file status: the read queue was not read: ${errorMessage(err)}`);
    return { jobs: new Map(), dead: new Set() };
  }
}

/** The home workspace of each of these rows that has a pipeline stamp, in
 *  the caller's scope (rows it listed). Read only when a pipeline is off
 *  somewhere: else no row's stale rule needs it. */
async function homesOf(
  rows: readonly { id: string; pipelineRead?: PipelineReadStamp }[],
  installed: readonly InstalledPipeline[] | undefined,
): Promise<Map<string, string | null>> {
  const ids = rows.filter((r) => r.pipelineRead).map((r) => r.id);
  if (!installed || ids.length === 0 || !anyPipelineOff(installed)) return new Map();
  const got = await db
    .select({ id: nodes.id, home: itemHomeSql() })
    .from(nodes)
    .where(sql`${nodes.id} = any (${`{${ids.join(',')}}`}::uuid[])`);
  return new Map(got.map((r) => [r.id, r.home]));
}

/**
 * File rows with their Data view (withDataView) and their compact `status`
 * (file-status.ts): ONE read of the queue for the whole list
 * (fileJobsFor; a queue that cannot be read gives rows with no `job`; a
 * file not read yet whose read lies in the dead letters is `failed`, with
 * its `extraction` saying so: extractionWithQueue),
 * and ONE read of the folder of databases when a row has a Data view
 * (finishedFileDbNames); a `.none` is opened for its word, a few at a time.
 * A folder of many built spreadsheets costs no look per file. The rows are
 * what the caller's scope already read. `stale` and `pipeline` come from
 * the row's own stamps (read-stamp.ts) and `installed`, the pipelines of the
 * box that run with their off lists (fileStatusPipelines in
 * @mantle/content): no read, but the rows' homes when a pipeline is off
 * somewhere. Without `installed`, only the reader's stamp decides `stale`.
 * And `preview`, the image file that shows a drawing (./file-preview.ts):
 * found once for the list, and no read for a list with no drawing. Like
 * the job, it is a side note of a row and never breaks a list.
 */
export async function withFileStatus<
  T extends {
    id: string;
    filename: string;
    sha256: unknown;
    extraction: FileExtraction;
    readBy?: ReadByStamp;
    pipelineRead?: PipelineReadStamp;
  },
>(
  rows: readonly T[],
  dbExts: ReadonlySet<string>,
  installed?: readonly InstalledPipeline[],
  /** `preview: false`: a caller that keeps the status alone (the tree, the
   *  Details panel) asks no preview. */
  opts: { preview?: boolean } = {},
): Promise<(T & { dataView: boolean; status: FileStatus; preview?: FilePreview })[]> {
  if (rows.length === 0) return [];
  const versions = installed ? pipelineVersionsOf(installed) : undefined;
  const [viewed, queue, homes, previews] = await Promise.all([
    withDataView(rows, dbExts),
    jobsOrNone(rows.map((r) => r.id)),
    homesOf(rows, installed),
    opts.preview === false ? new Map<string, FilePreview>() : filePreviewsOrNone(rows),
  ]);
  const names = viewed.some((row) => row.dataView)
    ? await finishedFileDbNames()
    : new Set<string>();
  const out: (T & { dataView: boolean; status: FileStatus; preview?: FilePreview })[] = [];
  for (let i = 0; i < viewed.length; i += DISK_BATCH) {
    const batch = viewed.slice(i, i + DISK_BATCH);
    const dbs = await Promise.all(
      batch.map((row) => (row.dataView ? rowDbState(row.id, row.sha256, names) : undefined)),
    );
    batch.forEach((row, j) => {
      const extraction = extractionWithQueue(row.extraction, queue.dead.has(row.id));
      const preview = previews.get(row.id);
      out.push({
        ...row,
        extraction,
        ...(preview ? { preview } : {}),
        status: fileStatusOf({
          extraction: extraction.state,
          job: queue.jobs.get(row.id),
          db: dbs[j],
          stale: staleOf({ ...row, home: homes.get(row.id) ?? null }, versions),
          pipeline: row.pipelineRead?.name,
        }),
      });
    });
  }
  return out;
}
