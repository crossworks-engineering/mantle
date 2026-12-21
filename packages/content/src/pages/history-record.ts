/**
 * Pages · history, the write side: keep the doc a write replaces (history.ts
 * reads and restores). Apart from history.ts so draft.ts can call it with no
 * cycle: draft <- history-record, history -> draft.
 */
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db, pages } from '@mantle/db';
import { currentSpaceScope } from '@mantle/db/viewer';
import { historyActorNow } from '@mantle/files';
import { BLOCK_NODE_TYPES } from '@mantle/content-core/block-ids';
import { insertNodeSnapshot, pruneHistoryRows } from '../node-snapshot-rows';

/** The kept docs per page: the newest stay. */
export const PAGE_HISTORY_KEEP = 50;

/** The trigger a kept doc carries (the doc a commit replaced). */
export const PAGE_TRIGGER = 'commit';

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Whether a write now keeps the doc it replaces: not in a personal space's
 *  scope (no grant on node_snapshots there). */
export function pageHistoryKept(): boolean {
  return currentSpaceScope() === null;
}

/** A doc with nothing in it: no node, or only empty paragraphs (a new
 *  page's doc). Not worth a version. */
function isBlankDoc(doc: Record<string, unknown> | null | undefined): boolean {
  if (!doc) return true;
  const content = doc.content;
  if (!Array.isArray(content) || content.length === 0) return true;
  return content.every((n) => {
    const node = n as { type?: unknown; content?: unknown };
    return node.type === 'paragraph' && (!Array.isArray(node.content) || node.content.length === 0);
  });
}

/** A doc's content hash with the block ids left out and the keys in one
 *  order: a doc read back from jsonb has its keys in jsonb's order, and a
 *  commit that sends the same words with fresh ids (a doc built anew, not
 *  edited) is the same doc. Either way it keeps no version. */
function contentHash(doc: Record<string, unknown>): string {
  return createHash('sha256').update(canonical(doc)).digest('hex');
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (!v || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  const o = v as Record<string, unknown>;
  const block = typeof o.type === 'string' && BLOCK_NODE_TYPES.has(o.type);
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return `{${keys
    .map((k) => {
      let val = o[k];
      if (block && k === 'attrs' && val && typeof val === 'object') {
        const { id: _id, ...rest } = val as Record<string, unknown>;
        val = rest;
      }
      return `${JSON.stringify(k)}:${canonical(val)}`;
    })
    .join(',')}}`;
}

/**
 * Keep the doc a write replaces, inside that write's transaction, before the
 * write: reads the page's published doc and version, and keeps them unless
 * the doc is blank or has the same content as `newDoc` (block ids aside). Then prunes the page's rows past
 * PAGE_HISTORY_KEEP on the same transaction.
 */
export async function recordPageVersion(
  tx: DbTx,
  v: { ownerId: string; pageId: string; newDoc: Record<string, unknown> },
): Promise<void> {
  if (!pageHistoryKept()) return;
  const [cur] = await tx
    .select({ doc: pages.doc, version: pages.version })
    .from(pages)
    .where(eq(pages.nodeId, v.pageId))
    .limit(1);
  const oldDoc = (cur?.doc as Record<string, unknown> | null) ?? null;
  if (!cur || isBlankDoc(oldDoc)) return;
  const hash = contentHash(oldDoc!);
  if (hash === contentHash(v.newDoc)) return;
  await insertNodeSnapshot(tx, {
    ownerId: v.ownerId,
    nodeId: v.pageId,
    nodeKind: 'page',
    trigger: PAGE_TRIGGER,
    ...historyActorNow(v.ownerId),
    code: null,
    doc: oldDoc,
    sourceHash: hash,
    schemaVersion: Number(cur.version),
  });
  await pruneHistoryRows(v.pageId, [PAGE_TRIGGER], PAGE_HISTORY_KEEP, Number.MAX_SAFE_INTEGER, tx);
}
