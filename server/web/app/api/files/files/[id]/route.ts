import { NextResponse } from '@/server/http-compat';
import { assertItemMove, assertItemRight } from '@mantle/db';
import { z } from 'zod';
import { cappedOne } from '@/lib/list-workspaces';
import { ownerCaller, readerAssetCaller } from '@/lib/auth';
import {
  deleteFileById,
  fileById,
  readFileById,
  renameFileById,
  setIndexingMode,
  upsertFile,
} from '@/lib/files';
import { copyFileById, emailAttachmentIds, moveFileById, withFileStatus } from '@mantle/files';
import { imageTypeOf, thumbnailFor, VIEW_MAX_DIM } from '@mantle/files';
import { recordIngest } from '@mantle/tracing';
import { fileStatusPipelines } from '@mantle/content/pipeline-registry';
import { safeDownloadHeaders } from '@mantle/client-types/lib/safe-download';
import { firstIssue } from '@/lib/zod-issue';
import { guardFileTo } from '@mantle/content/tree';
import { callerMayReadEmail } from '@/lib/api-v1';
import { readJson } from '@/lib/read-body';
import { CACHE_CONTROL } from '@/lib/cache-control';
import type { FileCascadeDeleteResponse } from '@mantle/client-types';
import type { RouteParams } from '@/lib/route-params';
import { routePolicy } from '@/lib/auth/route-declaration';
import { apiError } from '@/lib/api-error';

/** The [id] is a uuid: any other names nothing, the one 404 before the
 *  handler (lib/route-params.ts); the item gate does not answer a bad id
 *  here. */
export const routeParams = { id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  GET: { class: 'content', open: 'owner', limits: { rateLimit: ['memberBytes', 'memberThumbs'] } },
  POST: {
    class: 'content',
    item: { param: 'id', need: 'edit' },
  },
  PATCH: {
    class: 'content',
    open: 'owner',
    item: { param: 'id', need: 'edit' },
  },
  DELETE: {
    class: 'content',
    open: 'owner',
    item: { param: 'id', need: 'manage' },
  },
});

/** A write's first read: the file in the
 *  caller's scope, the 404 of none for one it does not read (as for an id
 *  no row has), before the body is read or anything is written. */
async function fileOr404(ownerId: string, fileId: string) {
  return (await fileById({ ownerId, fileId })) ?? null;
}
const NOT_FOUND = () => apiError('not_found');

const IdParams = z.object({ id: z.string().uuid() });
/** A file's raw bytes are read in the login's scope: never stored. */
const RAW_CACHE = CACHE_CONTROL.privateNone;
/** A thumbnail is kept privately but revalidated on every use (its etag). */
const THUMB_CACHE = CACHE_CONTROL.privateRevalidate;
const PatchBody = z.union([
  z.object({ content: z.string().max(2_000_000) }),
  z.object({ rename: z.string().min(1).max(200) }),
  // 'inherit' clears the file's own flag (the folder chain decides again).
  z.object({ indexing: z.enum(['full', 'metadata', 'inherit']) }),
  // Move to another folder (filename unchanged; rename is its own action).
  // Into or out of a shared folder: 409 `visibility` unless `confirm`.
  z.object({
    move: z.string().min(1).max(500),
    confirm: z.boolean().optional(),
    seen: z.number().int().min(0).optional(),
  }),
]);

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  // The asset reader (readerAssetCaller: the gate's answer of
  // getReaderForAsset), not the owner: the `?raw=1` bytes are
  // loaded as an <img>/<iframe>/download src that can't carry a bearer, so a
  // detached client authenticates via the `?at=` asset token. Session
  // (cookie/bearer) still wins. Every login: a member reads the
  // detail AND the bytes of a file in its own scope (its row's `open: 'owner'`); a
  // file it does not read is a 404.
  // A member's bytes are rate limited per login (the file and its
  // thumbnail each a budget of their own): the gate took the row's limits
  // (lib/route-limits.ts memberBytes, memberThumbs).
  const reader = readerAssetCaller();
  const user = reader.user;
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) {
    return apiError('bad_input', 'invalid id');
  }
  // An API key without the Search area does not reach an email attachment
  // (access matrix M4): not found, its metadata and its bytes alike.
  if (
    !callerMayReadEmail() &&
    (await emailAttachmentIds(user.id, [idParsed.data.id])).has(idParsed.data.id)
  ) {
    return apiError('not_found');
  }
  const url = new URL(_req.url);
  // `?view=1`: a picture's view copy (a WebP of VIEW_MAX_DIM), which a
  // viewer shows at once and swaps the original for when its bytes come.
  const view = url.searchParams.get('view') === '1';
  if (view || url.searchParams.get('thumb') === '1') {
    // Cached image derivative for grid tiles (or a viewer's first paint).
    // 404 = "no thumbnail possible"
    // (not an image, decode failed, oversized) — the client falls back to the
    // type icon (a viewer: to the original); it must never treat this as an
    // error state. Metadata first:
    // a cache hit (disk or browser) must never read the original bytes.
    const meta = await fileById({ ownerId: user.id, fileId: idParsed.data.id });
    if (!meta) return apiError('not_found');
    const sha = meta.sha256;
    if (!sha) return apiError('not_found', 'no thumbnail');
    const etag = `"${sha}.${view ? 'view' : 'thumb'}"`;
    if (_req.headers.get('if-none-match') === etag) {
      return new Response(null, { status: 304, headers: { etag, 'cache-control': THUMB_CACHE } });
    }
    const thumb = await thumbnailFor({
      sha256: sha,
      mimeType: meta.mimeType,
      // A PDF can be far past the source cap: refused before its bytes are read.
      sizeBytes: meta.sizeBytes,
      ...(view ? { maxDim: VIEW_MAX_DIM, format: 'webp' as const } : {}),
      loadBytes: async () => {
        const res = await readFileById({ ownerId: user.id, fileId: meta.id });
        return res ? res.bytes : null;
      },
    });
    if (!thumb) return apiError('not_found', 'no thumbnail');
    return new Response(new Uint8Array(thumb), {
      status: 200,
      headers: {
        'content-type': imageTypeOf(thumb),
        'content-length': String(thumb.byteLength),
        // Keyed by content hash server-side; the URL is stable per file id, so
        // cache privately and revalidate via etag on every use: the etag
        // check above runs after the scoped lookup, so a login that lost the
        // file stops getting it at once.
        etag,
        'cache-control': THUMB_CACHE,
      },
    });
  }
  if (url.searchParams.get('raw') === '1') {
    const res = await readFileById({ ownerId: user.id, fileId: idParsed.data.id });
    if (!res) return apiError('not_found');
    return new Response(new Uint8Array(res.bytes), {
      status: 200,
      headers: {
        ...safeDownloadHeaders(res.row.mimeType, res.row.filename),
        'content-length': String(res.bytes.byteLength),
        // Never kept by a shared cache or the browser.
        'cache-control': RAW_CACHE,
      },
    });
  }
  const found = await fileById({ ownerId: user.id, fileId: idParsed.data.id });
  if (!found) return apiError('not_found');
  // `dataView`: whether this kind of file has a Data view (withDataView); the
  // view itself gives the answer or the refusal. `status`: its compact state
  // (withFileStatus); the full answer is GET .../processing.
  const { dbExts, installed } = await fileStatusPipelines(user.id);
  const file = (await withFileStatus([found], dbExts, installed))[0]!;
  // Include content for text files so the editor can open it without
  // a second round-trip.
  if (file.isText) {
    const res = await readFileById({ ownerId: user.id, fileId: file.id });
    return NextResponse.json({
      file: await cappedOne(file),
      content: res ? res.bytes.toString('utf8') : '',
    });
  }
  return NextResponse.json({ file: await cappedOne(file) });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) {
    return apiError('bad_input', 'invalid id');
  }
  const existing = await fileOr404(user.id, idParsed.data.id);
  if (!existing) return NOT_FOUND();
  const raw = await readJson(req);
  const parsed = PatchBody.safeParse(raw);
  if (!parsed.success) {
    return apiError('bad_input', firstIssue(parsed.error));
  }

  if ('move' in parsed.data) {
    // The move check (manage, or a Moderator of a workspace that holds the
    // file and the destination): asked before the guard reads the
    // destination (moveFileById asks it again).
    await assertItemMove(existing.id, user.id, parsed.data.move);
    await guardFileTo(user.id, idParsed.data.id, parsed.data.move, {
      confirm: parsed.data.confirm === true,
      seen: parsed.data.seen,
    });
    const file = await moveFileById({
      ownerId: user.id,
      fileId: idParsed.data.id,
      destPath: parsed.data.move,
    });
    return NextResponse.json({ file });
  }
  if ('indexing' in parsed.data) {
    await setIndexingMode({
      ownerId: user.id,
      nodeId: idParsed.data.id,
      mode: parsed.data.indexing,
    });
    const file = await fileById({ ownerId: user.id, fileId: idParsed.data.id });
    if (!file) return apiError('not_found');
    return NextResponse.json({ file });
  }
  if ('rename' in parsed.data) {
    const file = await renameFileById({
      ownerId: user.id,
      fileId: idParsed.data.id,
      newStem: parsed.data.rename,
    });
    if (!file) return apiError('not_found');
    return NextResponse.json({ file });
  }
  // Content edit: load the existing row to get the filename + parent, then
  // overwrite via upsertFile (which clears the extracted summary so the
  // next extractor run re-processes the changed body).
  if (!existing.isText) {
    return NextResponse.json(
      { error: 'only text files (.md / .txt / .json / .yaml / .yml) can be edited in place' },
      { status: 400 },
    );
  }
  // The edit first: before the new bytes are written.
  await assertItemRight(existing.id, 'edit');
  const buf = Buffer.from(parsed.data.content, 'utf8');
  const file = await upsertFile({
    ownerId: user.id,
    parentPath: existing.parentPath,
    filename: existing.filename,
    bytes: buf,
    overwrite: true,
  });
  // Record the edit as a fresh ingest event — the file's content
  // changed, the extractor will re-run, and the biography view
  // should reflect "this thing was edited at HH:MM" alongside the
  // original upload.
  void recordIngest({
    source: 'file_edit',
    ownerId: user.id,
    nodeId: file.id,
    summary: `File edited: ${file.filename}`,
    payload: {
      parentPath: existing.parentPath,
      filename: file.filename,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      previousSizeBytes: existing.sizeBytes,
      via: 'web_inline_edit',
    },
    snippet: parsed.data.content,
  });
  return NextResponse.json({ file });
}

/** Copy this file into another folder — a new node with its own bytes and
 *  its own extraction under the destination's indexing mode. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) return apiError('bad_input', 'invalid id');
  if (!(await fileOr404(user.id, idParsed.data.id))) return NOT_FOUND();
  const raw = await readJson(req);
  const body = z
    .object({
      copy_to: z.string().min(1).max(500),
      new_filename: z.string().max(200).optional(),
      // Ignored, kept for older callers: a copy is a new file and takes
      // its folder's sharing with no confirm (owner's word, 2026-11-12).
      confirm: z.boolean().optional(),
      seen: z.number().int().min(0).optional(),
    })
    .safeParse(raw);
  if (!body.success) {
    return apiError('bad_input', firstIssue(body.error));
  }
  // A copy asks the file's edit, as the item gate did, before any byte is
  // copied.
  await assertItemRight(idParsed.data.id, 'edit');
  const file = await copyFileById({
    ownerId: user.id,
    fileId: idParsed.data.id,
    destPath: body.data.copy_to,
    newFilename: body.data.new_filename,
  });
  return NextResponse.json({ file }, { status: 201 });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) {
    return apiError('bad_input', 'invalid id');
  }
  // A delete manages the file: the 404 of none for one the scope does not
  // read, the edit check's refusal (403) for one it reads and may not
  // delete, before the derived items are counted or reaped.
  if (!(await fileOr404(user.id, idParsed.data.id))) return NOT_FOUND();
  await assertItemRight(idParsed.data.id, 'manage');
  const cascade = new URL(_req.url).searchParams.get('cascade') === '1';
  if (cascade) {
    // Confirmed cascade: reap the derived nodes first, then the source file.
    const { deleteFileWithDerived } = await import('@mantle/content');
    const res = await deleteFileWithDerived(user.id, idParsed.data.id);
    if (!res.ok) {
      if (res.reason === 'attachment') {
        return NextResponse.json(
          {
            error:
              "Can't delete — this file is an email attachment. Delete it from the email instead.",
          },
          { status: 409 },
        );
      }
      if (res.reason === 'in_drawing') {
        const names = (res.drawings ?? []).map((d) => d.title).join(', ');
        return NextResponse.json(
          {
            error: `Can't delete — this image is used in ${names || 'a drawing'}. Remove it from the drawing first.`,
            reason: 'in_drawing',
            drawings: res.drawings ?? [],
          },
          { status: 409 },
        );
      }
      return apiError('not_found');
    }
    // `kept`: derived items the caller may not delete, left in place: a
    // count, never a name.
    const body: FileCascadeDeleteResponse = {
      ok: true,
      reaped: res.reaped,
      skipped: res.skipped,
      kept: res.kept,
    };
    return NextResponse.json(body);
  }
  const res = await deleteFileById({ ownerId: user.id, fileId: idParsed.data.id });
  if (!res.ok) {
    if (res.reason === 'has_derived' && res.derived) {
      // Count-and-confirm: nothing was deleted. The client shows the counts
      // and retries with ?cascade=1 once the user confirms.
      return NextResponse.json(
        { error: 'file has derived nodes', reason: 'has_derived', derived: res.derived },
        { status: 409 },
      );
    }
    if (res.reason === 'attachment') {
      return NextResponse.json(
        {
          error:
            "Can't delete — this file is an email attachment. Delete it from the email instead.",
        },
        { status: 409 },
      );
    }
    if (res.reason === 'in_drawing') {
      const names = (res.drawings ?? []).map((d) => d.title).join(', ');
      return NextResponse.json(
        {
          error: `Can't delete — this image is used in ${names || 'a drawing'}. Remove it from the drawing first.`,
          reason: 'in_drawing',
          drawings: res.drawings ?? [],
        },
        { status: 409 },
      );
    }
    return apiError('not_found');
  }
  return NextResponse.json({ ok: true });
}
