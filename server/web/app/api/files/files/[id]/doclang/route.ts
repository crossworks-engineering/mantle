import { NextResponse } from '@/server/http-compat';
import { doclangFileOf } from '@mantle/files';
import { doclangViewOfBytes, type DoclangAnswer } from '@mantle/files/doclang-view';
import { ownerCaller } from '@/lib/auth';
import { fileById, readFileById } from '@/lib/files';
import type { RouteParams } from '@/lib/route-params';
import { routePolicy } from '@/lib/auth/route-declaration';

/** The [id] is a uuid: any other names nothing, the one 404 before the
 *  handler (lib/route-params.ts). */
export const routeParams = { id: 'uuid' } as const satisfies RouteParams;

export const policy = routePolicy({
  GET: { class: 'content', open: 'owner' },
});

/**
 * The DocLang view of a PDF, for Files (docs/pipelines.md, "The DocLang
 * viewer"): the PDF's `.dclg` (a hidden part of it, found by the PDF:
 * doclangFileOf), and with `?read=1` its pages in reading order, read by
 * the one DocLang parser (doclangViewOfBytes). Read only. Two reads, both in
 * the caller's scope, as a person opens a file by hand: the PDF (a 404 for
 * one the caller does not read), then the `.dclg` (`none` for one the
 * caller does not read, or for a PDF with none).
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  const pdf = await fileById({ ownerId: user.id, fileId: id });
  if (!pdf) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const part = await doclangFileOf(user.id, pdf.id, pdf.sha256);
  if (!part) return NextResponse.json({ kind: 'none' } satisfies DoclangAnswer);
  const file = {
    id: part.file.id,
    filename: part.file.filename,
    sizeBytes: part.file.sizeBytes,
  };
  if (new URL(req.url).searchParams.get('read') !== '1') {
    return NextResponse.json({
      kind: 'doclang',
      file,
      current: part.current,
    } satisfies DoclangAnswer);
  }
  const read = await readFileById({ ownerId: user.id, fileId: part.file.id });
  if (!read) return NextResponse.json({ kind: 'none' } satisfies DoclangAnswer);
  return NextResponse.json({
    kind: 'doclang',
    file,
    current: part.current,
    view: doclangViewOfBytes(read.bytes),
  } satisfies DoclangAnswer);
}
