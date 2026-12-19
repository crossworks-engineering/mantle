/**
 * A file's processing, in full (docs/files.md, "Status and processing"):
 * what the brain did with it and where its content went. One answer for
 * the Details panel in Files (GET /api/files/files/:id/processing) and the
 * `file_processing` tool, so the two never drift.
 *
 * Rights: the file is read in the caller's scope (fileById); one it does
 * not read is not found, as on GET /api/files/files/:id. Every count and
 * the list of items made from it are read in the same scope, so a caller
 * sees only what it may read anyway. Only the queue is read on the system
 * pool, for this one id (fileJobsFor). Read only; it writes nothing.
 *
 * The items made from the file are also held to the caller's reach
 * (derivedReachSql): a key limited to some areas sees only the kinds of
 * those areas, and an app sees no Table, as file_sql points neither at
 * one (mayBePointedAtTable). The route and the tool pass the same reach.
 */
import { sql } from 'drizzle-orm';
import { db, extractJobWaitOf, getDefaultWorker } from '@mantle/db';
import { PROVIDER_WAIT_TEXT } from '@mantle/std';
import {
  currentReaderVersion,
  fileById,
  fileDbPaths,
  fileDbStateOf,
  PAGES_TAB,
  pipelineVersionsOf,
  withFileStatus,
} from '@mantle/files';
import { readFileDbStamp } from '@mantle/content/file-database';
import { bookPageMethodsOf } from '@mantle/content/book-pages';
import { fileStatusPipelines } from '@mantle/content/pipeline-registry';
import {
  FILE_DERIVED_MAX,
  type FileDerivedItem,
  type FileProcessing,
} from '@mantle/client-types/dto/file-status';
import { type BuiltinToolDef } from '../types';
import { str } from '../coerce';
import { FILE_ID_PRE } from '../builtins-common';
import { fileSqlAnswer } from '../builtins-file-sql';
import { scopeOutsideAdmin } from '../outside-admin';
import { notFound } from '../errors';

type StatsRow = {
  embedded: boolean;
  text_chars: number | null;
  summarized: boolean;
  read_at: string | null;
  read_mode: string | null;
  ocr: unknown;
  images: unknown;
  chunks: number;
  facts: number;
  mentions: number | null;
};

/** Who asks, as far as the items made from the file go: a key's areas
 *  (null: a session, a device token or an all-areas key), and whether an
 *  app asks (apps have no Table access at all). */
export type FileProcessingReach = { areas: readonly string[] | null; app?: boolean };

/** The one filter on the items made from a file, for the caller's reach:
 *  a key sees a kind whose area it holds (a kind's area is its plural:
 *  file in files, table in tables, page in pages, note in notes; a kind of
 *  no such area is left out), and an app sees no Table. */
function derivedReachSql(reach: FileProcessingReach) {
  const areas = reach.areas ? `{${reach.areas.join(',')}}` : null;
  return sql`${areas === null ? sql`` : sql`and (n.type::text || 's') = any(${areas}::text[])`}
         ${reach.app ? sql`and n.type <> 'table'` : sql``}`;
}

/** A count the reader wrote, or null: `{ kept, found }` of images (read
 *  as it comes: a reader may not write it). */
function imagesOf(raw: unknown): { kept: number; found: number } | null {
  if (!raw || typeof raw !== 'object') return null;
  const { kept, found } = raw as { kept?: unknown; found?: unknown };
  return typeof kept === 'number' && typeof found === 'number' ? { kept, found } : null;
}

function pagesOf(ocr: unknown): number | null {
  const total = (ocr as { pages_total?: unknown } | null)?.pages_total;
  return typeof total === 'number' ? total : null;
}

/** What a pipeline extracted into the file's database: its tabs and their
 *  rows, file_sql's own describe (with no `sql`: the same rights). A file of
 *  many tabs gives the tabs it describes, and `tablesListed` counts the rest
 *  (its overview). Undefined when it is refused or cannot be read: the rest
 *  of the answer stands. One file only; never a list. */
export async function tablesOf(
  ownerId: string,
  fileId: string,
): Promise<
  | {
      tables: Array<{ name: string; rows: number }>;
      tablesListed?: { count: number; in: string };
    }
  | undefined
> {
  try {
    const got = await fileSqlAnswer(
      ownerId,
      { fileId, sql: '', cap: undefined },
      { tableHint: false, overview: true },
    );
    if (got.kind !== 'describe') return undefined;
    const listed = got.output.listed;
    return {
      tables: got.output.tabs.map((t) => ({ name: t.name, rows: t.row_count })),
      ...(listed ? { tablesListed: { count: listed.count, in: listed.in } } : {}),
    };
  } catch {
    return undefined;
  }
}

function readModeOf(raw: string | null): FileProcessing['readMode'] {
  return raw === 'full' || raw === 'metadata' || raw === 'local' ? raw : null;
}

/** The processing answer of one file, or null when the caller's scope does
 *  not read it (or it is no file). */
export async function fileProcessing(
  ownerId: string,
  fileId: string,
  reach: FileProcessingReach,
): Promise<FileProcessing | null> {
  const row = await fileById({ ownerId, fileId });
  if (!row) return null;
  const { dbExts, installed } = await fileStatusPipelines(ownerId);
  const versions = pipelineVersionsOf(installed);
  // Entity edges are read in an Admin scope only (their row rule, 0265):
  // in any other scope the count would be a false 0, so it is not counted.
  // Fails closed: an error reads as no.
  const admin = !(await scopeOutsideAdmin().catch(() => true));
  const [[file], statsRows, derivedRows] = await Promise.all([
    withFileStatus([row], dbExts, installed, { preview: false }),
    db.execute(sql`
      select n.embedding is not null as embedded,
             length(n.data->>'text') as text_chars,
             coalesce(n.data->>'summary', '') <> '' as summarized,
             n.data->>'extract_completed_at' as read_at,
             n.data->>'indexing_applied' as read_mode,
             n.data->'ocr' as ocr,
             n.data->'images' as images,
             (select count(*)::int from content_chunks c where c.node_id = n.id) as chunks,
             (select count(*)::int from facts f
               where f.source_node_id = n.id and f.valid_to is null) as facts,
             ${
               admin
                 ? sql`(select count(*)::int from entity_edges e
                         where e.target_id = n.id and e.target_kind = 'node'
                           and e.relation = 'mentioned_in')`
                 : sql`null::int`
             } as mentions
        from nodes n
       where n.id = ${row.id}::uuid and n.owner_id = ${ownerId}::uuid`),
    db.execute(sql`
      select n.id, n.type::text as kind, n.title, n.path::text as path
        from nodes n
       where n.owner_id = ${ownerId}::uuid and n.data->>'sourceFileId' = ${row.id}
         and n.superseded_by is null
         ${derivedReachSql(reach)}
       order by n.type, lower(n.title), n.id
       limit ${FILE_DERIVED_MAX + 1}`),
  ]);
  const stats = (statsRows as unknown as StatsRow[])[0];
  const derived = derivedRows as unknown as FileDerivedItem[];
  const dbState = file!.dataView ? await fileDbStateOf(row.id, row.sha256) : null;
  const ready = dbState?.state === 'ready';
  const [stamp, tables] = ready
    ? await Promise.all([readFileDbStamp(row.id, row.sha256), tablesOf(ownerId, row.id)])
    : [null, undefined];
  // A book: how each page was read (text, OCR, Scan reader, vision, unread),
  // live from its database.
  const dbFiles = ready ? fileDbPaths(row.id, row.sha256) : null;
  const methods =
    dbFiles && tables?.tables.some((t) => t.name === PAGES_TAB)
      ? await bookPageMethodsOf(dbFiles.sqlite)
      : null;
  // Unread pages on a brain with no Scan reader: the status says why.
  const bookPages =
    methods && methods.unread > 0 && !(await getDefaultWorker(ownerId, 'scan_reader'))
      ? { ...methods, noScanReader: true as const }
      : methods;
  // The row's extraction with the queue's word (a read in the dead letters).
  const ex = file!.extraction;
  const failed = ex.state === 'failed' || ex.state === 'skipped';
  // A job held by the provider or the day cap: why, and until when. A
  // queue that cannot be read leaves it out (the rest stands).
  const held =
    file!.status.job === 'waiting' ? await extractJobWaitOf(row.id).catch(() => null) : null;
  const wait = held
    ? {
        ...held,
        hint:
          held.for === 'provider'
            ? PROVIDER_WAIT_TEXT[held.reason ?? 'overloaded']
            : held.for === 'desktop'
              ? 'Waiting for a desktop agent to answer its asks. If no desktop answer comes for the set hours, the box reads it itself.'
              : 'Waiting for the day cap of paid Agent asks to have room. The run stays queued and goes on by itself.',
      }
    : null;
  return {
    file: {
      id: row.id,
      filename: row.filename,
      extension: row.extension,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      sha256: row.sha256,
      parentPath: row.parentPath,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    },
    status: file!.status,
    extraction: ex,
    readAt: stats?.read_at ?? null,
    readMode: readModeOf(stats?.read_mode ?? null),
    pages: pagesOf(stats?.ocr) ?? ex.pages?.total ?? null,
    textChars: Number(stats?.text_chars ?? 0),
    summarized: stats?.summarized === true,
    embedded: stats?.embedded === true,
    chunks: Number(stats?.chunks ?? 0),
    facts: Number(stats?.facts ?? 0),
    mentions: admin ? Number(stats?.mentions ?? 0) : null,
    ...(bookPages ? { bookPages } : {}),
    database: dbState
      ? {
          state: dbState.state,
          bytes: dbState.bytes,
          readBy: stamp ? { pipeline: stamp.pipeline_id, version: stamp.pipeline_version } : null,
          ...(tables ?? {}),
        }
      : null,
    job: file!.status.job ?? null,
    ...(wait ? { wait } : {}),
    // What read it (@mantle/files read-stamp.ts): null with no stamp, else
    // the row status's own answer (which knows the file's home, for a
    // pipeline that is off there).
    stale: !row.readBy && !row.pipelineRead ? null : file!.status.stale === true,
    readBy: row.readBy
      ? {
          reader: row.readBy.reader,
          version: row.readBy.v,
          current: currentReaderVersion(row.readBy.reader),
        }
      : null,
    pipelineRead: row.pipelineRead
      ? { ...row.pipelineRead, current: versions.get(row.pipelineRead.id)?.version ?? null }
      : null,
    error: failed && ex.reason ? { reason: ex.reason, hint: ex.hint ?? null } : null,
    images: imagesOf(stats?.images),
    derived: {
      items: derived.slice(0, FILE_DERIVED_MAX).map((d) => ({
        id: d.id,
        kind: d.kind,
        title: d.title,
        path: d.path,
      })),
      truncated: derived.length > FILE_DERIVED_MAX,
    },
  };
}

export const file_processing: BuiltinToolDef = {
  slug: 'file_processing',
  policy: {
    matrix: { action: 'read', param: 'file_id', kinds: ['file'] },
    effect: 'read',
    spends: 'none',
    scope: 'any',
    keyArea: 'files',
  },
  name: "Show a file's processing",
  description:
    'What the memory core did with one file and where its content went: `status` (ingest done, partial, waiting, failed or none; a `job` in the queue; its database state), size, pages, whether it was embedded, the counts of text chunks, facts and mentions, its database (state, size, the pipeline that read it), what read it (`readBy`, `pipelineRead`) and whether a newer reader or pipeline is there now (`stale`; reindex it with `file_reindex`), the last error, and `derived`: the items made from it (extracted images, auto Tables, pages and notes) with id, kind and title. Read only. For its text use `file_read`; for its rows, `file_sql`.',
  preconditions: FILE_ID_PRE,
  inputSchema: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        format: 'uuid',
        description: "The file's id (UUID), from `file_list` or `search_nodes`.",
      },
    },
    required: ['file_id'],
  },
  handler: async (input, ctx) => {
    const fileId = str(input.file_id);
    if (!fileId) return { ok: false, error: 'file_id required' };
    const answer = await fileProcessing(ctx.ownerId, fileId, {
      areas: (ctx.caller?.gate?.facts?.keyAreas ?? null) as readonly string[] | null,
      app: ctx.caller?.entry === 'app',
    });
    if (!answer) {
      return notFound('file', null, 'file_list / search_nodes');
    }
    return { ok: true, output: answer };
  },
};
