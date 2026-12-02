/**
 * Reading the tree: list folders and files, read a file's text, fetch
 * one by id, resolve a folder by path.
 */

import { and, asc, eq } from 'drizzle-orm';
import { contentChunks, db, nodes } from '@mantle/db';
import { buildSectionOutline } from '@mantle/search';
import { boxPipelines, fileStatusPipelines } from '@mantle/content/pipeline-registry';
import { filePagesOf, pagesText } from '@mantle/content/page-passages';
import {
  fileById,
  filePreviewsOrNone,
  folderByPath,
  listAllFolders,
  listFiles,
  listFilesByExtraction,
  listFilesPage,
  DATA_FILES_UNDER,
  filesRootMounted,
  listDataFiles,
  listFolders,
  readFileById,
  withFileStatus,
} from '@mantle/files';
// A subpath: the schema reads it at import, and tests mock '@mantle/files'.
import { EXTRACTION_STATES, type ExtractionState } from '@mantle/files/extraction-status';
import {
  APP_BYTES_BUSY,
  APP_BYTES_MAX,
  appBytesRefusal,
  appBytesTooLarge,
  withAppBytesSlot,
} from '../app-bytes';
import { type BuiltinToolDef, type ToolHandlerResult } from '../types';
import { str, strOpt, numOpt, boolOpt as bool } from '../coerce';
import { FILE_ID_PRE } from '../builtins-common';
import { fileDbNote } from '../file-db-note';
import { notFound } from '../errors';

export const folder_list: BuiltinToolDef = {
  slug: 'folder_list',
  usageTier: 5,
  policy: { effect: 'read', spends: 'none', scope: 'any', keyArea: 'files', keyEmail: true },
  name: 'List folders',
  description:
    "List folders (only) in the user's host-mirrored filesystem. Pass `parent` (ltree path, e.g. 'files.work') for that folder's immediate sub-folders; pass `tree: true` for every folder under the root. " +
    "For files inside a folder use `file_list`; for a file's actual content use `file_read`; for searching files by content/topic use `search_nodes` with `type='file'` (or `search_chunks` to pull the relevant passages from inside them).",
  inputSchema: {
    type: 'object',
    properties: {
      parent: {
        type: 'string',
        description:
          "ltree path of the folder whose immediate sub-folders to list, e.g. 'files.work'; defaults to the 'files' root",
      },
      tree: {
        type: 'boolean',
        default: false,
        description: 'return every folder under the root (the whole tree) instead of one level',
      },
    },
  },
  handler: async (input, ctx) => {
    if (bool(input.tree)) {
      const rows = await listAllFolders(ctx.ownerId);
      ctx.step?.setOutput({ count: rows.length });
      return { ok: true, output: rows };
    }
    const parent = strOpt(input.parent) ?? 'files';
    const rows = await listFolders({ ownerId: ctx.ownerId, parentPath: parent });
    ctx.step?.setOutput({ count: rows.length });
    return { ok: true, output: rows };
  },
};

export const file_list: BuiltinToolDef = {
  slug: 'file_list',
  usageTier: 6,
  policy: { effect: 'read', spends: 'none', scope: 'any', keyArea: 'files', keyEmail: true },
  name: 'List files in a folder',
  description:
    "List files (only) inside a specific folder. `parent_path` is the ltree path of the folder (e.g. 'files.work.lister-printer'). " +
    'With `data: true` instead, list the files that have a read-only database (spreadsheets, CSVs, plans, drawings) in every folder, or under `parent_path`, each with its state; query one with `file_sql`. ' +
    "A row with `status.db: 'ready'` has one: read its rows with `file_sql`, no model. " +
    "Each file says if its content was read (`extraction`); `extraction: 'failed'` lists the unread files, `'partial'` the files read only in part (`extraction.cuts` says what was left out: rows, sheets, characters, pictures, pages). " +
    'A large folder pages with `limit`. ' +
    "For sub-folders use `folder_list`; for a file's text `file_read`; to find files by topic `search_nodes` with `type='file'` (passages: `search_chunks`).",
  inputSchema: {
    type: 'object',
    properties: {
      parent_path: {
        type: 'string',
        description:
          "ltree path of the folder whose files to list, e.g. 'files.work.lister-printer' — from `folder_list`",
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 1000,
        description:
          'Files in one page, in name order. The answer is then { files, nextCursor }: pass nextCursor back as cursor for the next page (null on the last). Leave it out for every file of the folder in one list.',
      },
      cursor: {
        type: 'string',
        description: 'With limit: the nextCursor of the page before, for the next page.',
      },
      data: {
        type: 'boolean',
        description:
          'List the files with a database, in that folder and its sub-folders (all folders with no parent_path): state ready, too-large, no-rows, unreadable or not-built.',
      },
      extraction: {
        type: 'string',
        enum: [...EXTRACTION_STATES],
        description:
          "List the files whose content is in this read state, in that folder and its sub-folders (all folders with no parent_path). 'failed' finds the files the memory core could not read; 'partial' the files read only in part.",
      },
    },
  },
  handler: async (input, ctx) => {
    const state = strOpt(input.extraction);
    if (state !== undefined) {
      if (!(EXTRACTION_STATES as readonly string[]).includes(state)) {
        return {
          ok: false,
          error: `extraction must be one of ${EXTRACTION_STATES.join(', ')} (got '${state.slice(0, 40)}').`,
        };
      }
      const under = strOpt(input.parent_path);
      if (under !== undefined && !DATA_FILES_UNDER.test(under)) {
        return {
          ok: false,
          error: `parent_path must be a folder path from folder_list, e.g. 'files.work' (got '${under.slice(0, 80)}').`,
        };
      }
      const found = await listFilesByExtraction({
        ownerId: ctx.ownerId,
        state: state as ExtractionState,
        under,
      });
      const list = { ...found, files: await withStatus(ctx.ownerId, found.files) };
      ctx.step?.setOutput({ count: list.files.length, truncated: list.truncated });
      return {
        ok: true,
        output: list.truncated
          ? {
              ...list,
              hint: 'The list read the newest 500 candidate files only: pass parent_path to list one folder and its sub-folders.',
            }
          : list,
      };
    }
    if (bool(input.data) === true) {
      if (!(await filesRootMounted())) {
        return {
          ok: false,
          error:
            'File databases cannot be listed in this process: the files folder is not mounted here. Call this from a chat turn, not a background run.',
        };
      }
      const under = strOpt(input.parent_path);
      if (under !== undefined && !DATA_FILES_UNDER.test(under)) {
        return {
          ok: false,
          error: `parent_path must be a folder path from folder_list, e.g. 'files.work' (got '${under.slice(0, 80)}').`,
        };
      }
      // A key without the Search area gets no email attachment: on MCP its areas
      // are in the caller's facts, and fileDataRefusals (inside) reads them. The
      // key email guard filters arrays only, and this answer is an object.
      const list = await listDataFiles(ctx.ownerId, {
        under,
        dbExts: (await boxPipelines(ctx.ownerId)).dbExts,
      });
      ctx.step?.setOutput({ count: list.files.length, truncated: list.truncated });
      return {
        ok: true,
        output: list.truncated
          ? {
              ...list,
              hint: 'The list stopped at its cap: pass parent_path to list one folder and its sub-folders.',
            }
          : list,
      };
    }
    const parentPath = str(input.parent_path);
    if (!parentPath) {
      return {
        ok: false,
        error:
          "parent_path required: pass a folder path from folder_list (e.g. 'files.work'), or data: true to list the files with a database.",
      };
    }
    const limit = numOpt(input.limit);
    const cursor = strOpt(input.cursor);
    if (limit !== undefined || cursor !== undefined) {
      if (limit === undefined || !Number.isInteger(limit) || limit < 1) {
        return {
          ok: false,
          error:
            'limit must be a whole number of 1 or more (at most 1000 a page), and cursor needs limit.',
        };
      }
      // One page. A cursor this list did not give is an InputError.
      const page = await listFilesPage({ ownerId: ctx.ownerId, parentPath, limit, cursor });
      const files = await withStatus(ctx.ownerId, page.files);
      ctx.step?.setOutput({ count: files.length, more: page.nextCursor !== null });
      return {
        ok: true,
        output: page.nextCursor
          ? {
              files,
              nextCursor: page.nextCursor,
              hint: 'More files: call file_list again with the same parent_path and limit, and cursor: nextCursor.',
            }
          : { files, nextCursor: null },
      };
    }
    const rows = await withStatus(
      ctx.ownerId,
      await listFiles({ ownerId: ctx.ownerId, parentPath }),
    );
    ctx.step?.setOutput({ count: rows.length });
    return { ok: true, output: rows };
  },
};

/** File rows with their Data view and compact `status`, as the HTTP list
 *  gives them (withFileStatus: one read of the queue for the list). */
async function withStatus<T extends Parameters<typeof withFileStatus>[0][number]>(
  ownerId: string,
  rows: readonly T[],
) {
  if (rows.length === 0) return [];
  const { dbExts, installed } = await fileStatusPipelines(ownerId);
  return withFileStatus(rows, dbExts, installed);
}

/** A file's extracted text past this many chars is "large": dumping it whole
 *  overflows the 32KB tool-result ceiling, spills, and gets re-sent every loop
 *  iteration (the dominant token sink). Past it, an INDEXED file returns its
 *  opening + a section outline + a pointer to read_section instead — unless the
 *  caller forces it with full:true, or there are no chunks to navigate by. */
const FILE_LARGE_TEXT_CHARS = 24000;

/** How much of the opening to show when the large-document guard fires. */
const FILE_HEAD_CHARS = 4000;

export const file_read: BuiltinToolDef = {
  slug: 'file_read',
  usageTier: 7,
  policy: {
    matrix: { action: 'read', param: 'file_id', kinds: ['file'] },
    effect: 'read',
    spends: 'none',
    scope: 'any',
    keyArea: 'files',
  },
  name: 'Read a file',
  description:
    "Read a file's content by id. For text files returns the body as a utf-8 string. For binaries the extractor stores the parsed text (PDF / Word / Excel) as `data.text`, returned here so you can read or quote the document's actual contents. Returns `content: null` only when no text could be extracted (e.g. a scanned image with no OCR). A file with a database gives file_database (its tabs): read its rows with `file_sql`. " +
    '**For a LARGE indexed document this returns the opening + a section outline, NOT the whole text** — to read a specific part, use `search_chunks` + `read_section`; pass `full: true` only when you truly need every word. Use `node_read` for notes/events/tasks/secrets.',
  preconditions: FILE_ID_PRE,
  inputSchema: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        format: 'uuid',
        description: "The file's id (UUID) — from `file_list` / `search_nodes`.",
      },
      full: {
        type: 'boolean',
        description:
          'Load the ENTIRE extracted text even when the document is large. Default false: a large, indexed document returns its opening + a section outline + a pointer to read_section (almost always what you want). Set true only when you genuinely need the complete text.',
      },
      bytes: {
        type: 'boolean',
        description: "Mini apps only: return the file's bytes as base64, to show a stored image.",
      },
    },
    required: ['file_id'],
  },
  handler: async (input, ctx) => {
    const fileId = str(input.file_id);
    if (!fileId) return { ok: false, error: 'file_id required' };
    const full = bool(input.full) === true;
    const meta = await fileById({ ownerId: ctx.ownerId, fileId });
    if (!meta) return notFound('file', null, 'file_list / search_nodes');

    if (bool(input.bytes) === true) {
      const refused = appBytesRefusal(ctx);
      if (refused) return { ok: false, error: refused };
      if (meta.sizeBytes > APP_BYTES_MAX) {
        return { ok: false, error: appBytesTooLarge(meta.filename, meta.sizeBytes) };
      }
      const read = await withAppBytesSlot(async (): Promise<ToolHandlerResult> => {
        const res = await readFileById({ ownerId: ctx.ownerId, fileId });
        if (!res) {
          return {
            ok: false,
            error:
              'the file has no bytes to read: it may still be uploading. Try again in a moment.',
          };
        }
        // Read, not trusted from the row: the size on the row can be stale.
        if (res.bytes.length > APP_BYTES_MAX) {
          return { ok: false, error: appBytesTooLarge(meta.filename, res.bytes.length) };
        }
        ctx.step?.setOutput({ binary: !meta.isText, bytes: res.bytes.length });
        return {
          ok: true,
          output: {
            file: meta,
            mime_type: meta.mimeType,
            content_base64: res.bytes.toString('base64'),
          },
        };
      });
      return read ?? { ok: false, error: APP_BYTES_BUSY };
    }

    // Resolve the readable text once. Binary (pdf/docx/xlsx): the raw bytes
    // aren't useful to the LLM, but the extractor persists the parsed text as
    // data.text. Text files: the utf-8 body.
    let text: string | null;
    if (!meta.isText) {
      const [n] = await db
        .select({ data: nodes.data })
        .from(nodes)
        .where(and(eq(nodes.id, meta.id), eq(nodes.ownerId, ctx.ownerId)))
        .limit(1);
      const data = (n?.data ?? {}) as Record<string, unknown>;
      text = typeof data.text === 'string' ? data.text : null;
      // A file whose Reader gave its text by page (a PDF book, P3): its text
      // is every page from its database, never the stored copy, which is
      // cut at 1,000,000 characters (TEXT_STORE_MAX_CHARS). No page of a
      // long book is left out of a full read.
      const pages = await filePagesOf({ id: meta.id, ownerId: ctx.ownerId, sha256: data.sha256 });
      if (pages && pages.pages.length > 0) {
        const joined = pagesText(pages.pages);
        if (joined.length > (text?.length ?? 0)) text = joined;
      }
    } else {
      const res = await readFileById({ ownerId: ctx.ownerId, fileId });
      if (!res) return notFound('file', null, 'file_list / search_nodes');
      text = res.bytes.toString('utf8');
    }

    // Large-document guard: a big, already-chunked file would spill into the
    // tool-result store and get re-sent every loop iteration. Return the
    // opening + a section outline + a pointer to read_section instead — unless
    // forced with full:true, or there are no chunks to navigate by (then the
    // full text is the only option).
    if (!full && text && text.length > FILE_LARGE_TEXT_CHARS) {
      const chunkRows = await db
        .select({ ordinal: contentChunks.ordinal, heading: contentChunks.headingPath })
        .from(contentChunks)
        .where(and(eq(contentChunks.nodeId, meta.id), eq(contentChunks.ownerId, ctx.ownerId)))
        .orderBy(asc(contentChunks.ordinal));
      if (chunkRows.length > 0) {
        const sections = buildSectionOutline(chunkRows);
        ctx.step?.setOutput({
          large: true,
          totalChars: text.length,
          passages: chunkRows.length,
          sections: sections.length,
        });
        const database = await fileDbNote(ctx.ownerId, meta.id);
        return {
          ok: true,
          output: {
            file: meta,
            ...(database ? { file_database: database } : {}),
            content: text.slice(0, FILE_HEAD_CHARS),
            truncated: true,
            total_chars: text.length,
            indexed_passages: chunkRows.length,
            sections: sections.slice(0, 100),
            note:
              `This document is large (${text.length} chars, ${chunkRows.length} indexed passages); only the opening ${FILE_HEAD_CHARS} chars are shown. ` +
              `To read a specific part WITHOUT loading the whole file, use search_chunks to find the passage, then read_section(node_id:"${meta.id}", heading|from_ordinal..to_ordinal) to read that section in full. ` +
              `Call file_read again with full:true ONLY if you genuinely need the entire text.`,
          },
        };
      }
    }

    ctx.step?.setOutput({
      binary: !meta.isText,
      hasExtractedText: !!text,
      textChars: text?.length ?? 0,
    });
    const database = await fileDbNote(ctx.ownerId, meta.id);
    return {
      ok: true,
      output: { file: meta, ...(database ? { file_database: database } : {}), content: text },
    };
  },
};

export const file_get: BuiltinToolDef = {
  slug: 'file_get',
  usageTier: 5,
  policy: {
    matrix: { action: 'read', param: 'file_id', kinds: ['file'] },
    effect: 'read',
    spends: 'none',
    scope: 'any',
    keyArea: 'files',
  },
  name: 'Fetch file metadata',
  description:
    "Fetch a file's metadata (filename, mime type, size, sha) — no bytes. Use to confirm size/type before deciding to read a large/binary file. Its `extraction` says if the content was read, and for a file read only in part (`partial`) what was left out (`cuts`, `hint`). A file with a database gives file_database (its tabs): read its rows with `file_sql`. A drawing with a render gives `preview.fileId`, the id of that image file: show it with `show_image`. " +
    'For the actual file content use `file_read`; for listing files in a folder use `file_list`.',
  preconditions: FILE_ID_PRE,
  inputSchema: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        format: 'uuid',
        description: "The file's id (UUID) — from `file_list` / `search_nodes`.",
      },
    },
    required: ['file_id'],
  },
  handler: async (input, ctx) => {
    const fileId = str(input.file_id);
    if (!fileId) return { ok: false, error: 'file_id required' };
    const row = await fileById({ ownerId: ctx.ownerId, fileId });
    if (!row) return notFound('file', null, 'file_list / search_nodes');
    // As the HTTP read gives it (withFileStatus): the render of a drawing.
    const [database, previews] = await Promise.all([
      fileDbNote(ctx.ownerId, row.id),
      filePreviewsOrNone([row]),
    ]);
    const preview = previews.get(row.id);
    return {
      ok: true,
      output: {
        ...row,
        ...(preview ? { preview } : {}),
        ...(database ? { file_database: database } : {}),
      },
    };
  },
};

export const folder_get_by_path: BuiltinToolDef = {
  slug: 'folder_get_by_path',
  usageTier: 4,
  policy: { effect: 'read', spends: 'none', scope: 'any', keyArea: 'files' },
  name: 'Look up folder by path',
  description:
    "Look up a folder's metadata + description by its ltree path. " +
    "For listing what's IN the folder use `folder_list` (sub-folders) or `file_list` (files).",
  inputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: "the folder's full ltree path, e.g. 'files.work.lister-printer'",
      },
    },
    required: ['path'],
  },
  handler: async (input, ctx) => {
    const path = str(input.path);
    if (!path) return { ok: false, error: 'path required' };
    const row = await folderByPath({ ownerId: ctx.ownerId, path });
    if (!row) return notFound('folder', null, 'folder_list / tree_list');
    return { ok: true, output: row };
  },
};
