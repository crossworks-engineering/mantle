/**
 * GET /api/apps/[id]/export — the app as a `.mantleapp` file: a zip of its
 * code and, unless `?data=0`, a copy of its database. Written to a work
 * file first, then streamed; the work file goes when the download ends.
 * `?format=git`: the versions as a git bundle instead, one commit each, code
 * only. Owner only. 409 when the app's database file is lost (export with
 * `?data=0` then). Format: @mantle/content/app-package.
 */
import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { NextResponse } from '@/server/http-compat';
import { ownerCaller } from '@/lib/auth';
import {
  appPackageFileName,
  appPackageTempPath,
  writeAppPackage,
} from '@mantle/content/app-package';
import { writeAppGitBundle } from '@mantle/tools';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'content' },
});

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const { id } = await ctx.params;
  const query = new URL(req.url).searchParams;
  if (query.get('format') === 'git') return gitBundle(user.id, id);
  const withData = query.get('data') !== '0';
  const file = await appPackageTempPath('.mantleapp');
  let written;
  try {
    written = await writeAppPackage(user.id, id, file, { withData });
  } catch (err) {
    // The work file goes; a lost database file (AppDbMissingError) answers
    // 409, reason 'db-missing', by the one table.
    await rm(file, { force: true });
    throw err;
  }
  if (!written) {
    await rm(file, { force: true });
    return NextResponse.json({ error: 'app not found' }, { status: 404 });
  }
  return fileOnce(file, 'application/zip', appPackageFileName(written.title), written.bytes);
}

/** The app's versions as a git bundle. A line too long for one, or none
 *  yet, is a 409 with the reason. */
async function gitBundle(ownerId: string, id: string) {
  const file = await appPackageTempPath('.bundle');
  try {
    const written = await writeAppGitBundle(ownerId, id, file);
    if (!written.ok) {
      await rm(file, { force: true });
      return 'code' in written && written.code === 'not_found'
        ? NextResponse.json({ error: 'app not found' }, { status: 404 })
        : NextResponse.json({ error: written.error }, { status: 409 });
    }
    const { size } = await stat(file);
    return fileOnce(file, 'application/x-git-bundle', written.filename, size);
  } catch (err) {
    await rm(file, { force: true });
    throw err;
  }
}

/** A work file as the download; it goes when the download ends. */
function fileOnce(file: string, type: string, name: string, bytes: number) {
  const stream = createReadStream(file);
  stream.once('close', () => void rm(file, { force: true }));
  const web = Readable.toWeb(stream) as unknown as NodeReadableStream<Uint8Array>;
  return new NextResponse(web as unknown as ReadableStream, {
    status: 200,
    headers: {
      'content-type': type,
      'content-disposition': `attachment; filename="${name}"`,
      'content-length': String(bytes),
    },
  });
}
