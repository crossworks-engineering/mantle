/**
 * A Present canvas of a workspace another box shares (docs/federation.md,
 * "Shared workspaces"), run in THIS box's own sandbox frame. Its source is
 * read live with the box's `present_get`; its frame document, stylesheet and
 * policy are made here, so nothing the other box says loosens them. Nothing
 * is kept.
 */
import type { PresentMeta } from '@mantle/db';
import { SHARED_SCREEN_CAP, sharedRead } from '@mantle/tools/shared-read';
import { compileCanvasCss, readCanvas } from '@/lib/presents';

/** A canvas on a linked box; `ws`: read from that one workspace of it. */
export type SharedCanvasRef = { peer: string; ws?: string; id: string };

/** What a frame ticket names it by. A canvas of this box is named by its id
 *  alone, so neither's ticket opens the other's frame. */
export function sharedCanvasKey({ peer, ws, id }: SharedCanvasRef): string {
  return `${peer}.${ws ?? ''}.${id}`.toLowerCase();
}

/** The canvas a ticket names, when it is `id` of `peer`; else null. */
export function sharedCanvasOf(key: string, peer: string, id: string): SharedCanvasRef | null {
  const ws = key.split('.')[1] || undefined;
  const ref = { peer, ws, id };
  return sharedCanvasKey(ref) === key ? ref : null;
}

/** The canvas as its box has it now, read in the caller's scope. */
export async function readSharedCanvas(
  ownerId: string,
  { peer, ws, id }: SharedCanvasRef,
): Promise<{ source: string; meta: PresentMeta; rev: number } | { error: string }> {
  const res = await sharedRead(
    ownerId,
    peer,
    'present_get',
    { id, source: true },
    { ws, cap: SHARED_SCREEN_CAP },
  );
  if (!res.ok) return { error: res.error };
  const got = res.output as { source?: unknown; rev?: unknown } | null;
  if (typeof got?.source !== 'string') return { error: 'The linked box sent no canvas.' };
  try {
    const { meta } = readCanvas(got.source);
    return { source: got.source, meta, rev: typeof got.rev === 'number' ? got.rev : 0 };
  } catch {
    return { error: 'This canvas is too large to show.' };
  }
}

/** What its frame document is made from. */
export async function sharedCanvasFrame(ownerId: string, ref: SharedCanvasRef) {
  const canvas = await readSharedCanvas(ownerId, ref);
  if ('error' in canvas) return null;
  return { ...canvas, css: await compileCanvasCss(canvas.source) };
}
