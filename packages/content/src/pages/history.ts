/**
 * Pages · history: the docs a page kept when a commit published a new one
 * (node_snapshots, node_kind 'page', migration 0417; docs/pages.md,
 * "History").
 *
 * One rule, as files have it: when a write publishes a new doc (a commit, or
 * updatePage with a doc), the doc it replaces is kept as a `commit` row on
 * the page's numbered line, in the same transaction. The newest
 * PAGE_HISTORY_KEEP rows stay. No file on disk: the doc is the row's `doc`
 * column, so no store, no tombstone and no box cap.
 *
 * Rights are the existing ones (the access matrix on node_snapshots): a row
 * is read where its page is read, and written with edit of its page. A
 * restore needs edit of the page, because the same member could write that
 * doc by hand. A restore writes the version into the DRAFT only: the author
 * reviews it and commits, and that commit keeps the doc it replaces, so a
 * restore is undone the same way. A kept doc is never indexed.
 *
 * Not in a personal space's scope (no grant on node_snapshots there, as
 * fileHistoryKept): a page there keeps no history.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import { assertItemRight, db, itemWriteRefusal, nodeSnapshots, nodes, pages } from '@mantle/db';
import { UUID_RE } from '@mantle/std';
import { ensureBlockIds, repairTableRows } from '@mantle/content-core/block-ids';
import type { PageVersion } from '@mantle/client-types';
import { docToText } from '../doc-to-text';
import { withPageLock } from './draft';
import { PAGE_HISTORY_KEEP, pageHistoryKept } from './history-record';

export { PAGE_HISTORY_KEEP, pageHistoryKept, recordPageVersion } from './history-record';

const versionCols = () => ({
  id: nodeSnapshots.id,
  seq: nodeSnapshots.seq,
  schemaVersion: nodeSnapshots.schemaVersion,
  createdAt: nodeSnapshots.createdAt,
  actor: nodeSnapshots.actor,
  actorLoginId: nodeSnapshots.actorLoginId,
});

function toVersion(r: {
  id: string;
  seq: number;
  schemaVersion: number | null;
  createdAt: Date;
  actor: string;
  actorLoginId: string | null;
}): PageVersion {
  return {
    id: r.id,
    seq: r.seq,
    pageVersion: r.schemaVersion,
    createdAt: r.createdAt.toISOString(),
    actor: r.actor,
    actorLoginId: r.actorLoginId,
  };
}

/** Whether the page is the owner's page. The caller's scope reads it, or
 *  the row is not seen. */
async function pageSeen(ownerId: string, pageId: string): Promise<boolean> {
  if (!UUID_RE.test(pageId)) return false;
  const [row] = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(and(eq(nodes.id, pageId), eq(nodes.ownerId, ownerId), eq(nodes.type, 'page')))
    .limit(1);
  return Boolean(row);
}

/** A page's kept docs, newest first, as the caller's scope reads them; null
 *  for a page the scope does not read. */
export async function listPageVersions(
  ownerId: string,
  pageId: string,
): Promise<{ versions: PageVersion[]; mayRestore: boolean } | null> {
  if (!(await pageSeen(ownerId, pageId))) return null;
  if (!pageHistoryKept()) return { versions: [], mayRestore: false };
  const rows = await db
    .select(versionCols())
    .from(nodeSnapshots)
    .where(
      and(
        eq(nodeSnapshots.nodeId, pageId),
        eq(nodeSnapshots.ownerId, ownerId),
        eq(nodeSnapshots.nodeKind, 'page'),
      ),
    )
    .orderBy(desc(nodeSnapshots.seq))
    .limit(PAGE_HISTORY_KEEP);
  const mayRestore = (await itemWriteRefusal([pageId], 'edit')) === null;
  return { versions: rows.map(toVersion), mayRestore };
}

/** One kept doc of a page with its plain text, or null (no such version of
 *  a page the scope reads). */
export async function getPageVersion(
  ownerId: string,
  pageId: string,
  versionId: string,
): Promise<{ version: PageVersion; doc: Record<string, unknown>; text: string } | null> {
  if (!UUID_RE.test(versionId) || !pageHistoryKept()) return null;
  if (!(await pageSeen(ownerId, pageId))) return null;
  const [row] = await db
    .select({ ...versionCols(), doc: nodeSnapshots.doc })
    .from(nodeSnapshots)
    .where(
      and(
        eq(nodeSnapshots.id, versionId),
        eq(nodeSnapshots.nodeId, pageId),
        eq(nodeSnapshots.ownerId, ownerId),
        eq(nodeSnapshots.nodeKind, 'page'),
      ),
    )
    .limit(1);
  if (!row?.doc) return null;
  const doc = row.doc;
  return { version: toVersion(row), doc, text: docToText(doc) };
}

export type RestorePageVersionResult =
  | { ok: true; restored: PageVersion; draftRev: number }
  | { ok: false; missing: true }
  | { ok: false; draftExists: true; rev: number };

/**
 * Put a kept doc into the page's draft (edit of the page). A draft the page
 * already holds is replaced only with `replaceDraft`: else the answer is
 * `draftExists`, and nothing changes. Bumps `draft_rev`, so an editor with
 * an older base resyncs instead of writing over it.
 */
export async function restorePageVersion(
  ownerId: string,
  pageId: string,
  versionId: string,
  opts: { replaceDraft?: boolean } = {},
): Promise<RestorePageVersionResult> {
  if (!(await pageSeen(ownerId, pageId))) return { ok: false, missing: true };
  await assertItemRight(pageId, 'edit');
  const found = await getPageVersion(ownerId, pageId, versionId);
  if (!found) return { ok: false, missing: true };
  const enriched = ensureBlockIds(repairTableRows(found.doc));
  return withPageLock(pageId, async (tx, locked) => {
    if (!locked) return { ok: false as const, missing: true as const };
    if (locked.draftDoc && !opts.replaceDraft) {
      return { ok: false as const, draftExists: true as const, rev: locked.draftRev };
    }
    await tx
      .update(pages)
      .set({
        draftDoc: enriched,
        draftUpdatedAt: new Date(),
        draftRev: sql`${pages.draftRev} + 1`,
      })
      .where(eq(pages.nodeId, pageId));
    return { ok: true as const, restored: found.version, draftRev: locked.draftRev + 1 };
  });
}

/**
 * The history of pages that are gone (a deleted page: no trash, so no
 * grace). Rows only, no files. Part of the nightly `app-trash-purge` sweep
 * (as purgeOrphanFileHistory). Plain SQL, no model.
 */
export async function purgeOrphanPageHistory(
  opts: { dryRun?: boolean } = {},
): Promise<{ pages: number }> {
  const rows = (await db.execute(sql`
    select distinct s.owner_id, s.node_id
      from node_snapshots s
     where s.node_kind = 'page'
       and not exists (select 1 from nodes n where n.id = s.node_id)`)) as unknown as {
    owner_id: string;
    node_id: string;
  }[];
  if (opts.dryRun) return { pages: rows.length };
  for (const r of rows) {
    await db
      .delete(nodeSnapshots)
      .where(
        and(
          eq(nodeSnapshots.ownerId, r.owner_id),
          eq(nodeSnapshots.nodeId, r.node_id),
          eq(nodeSnapshots.nodeKind, 'page'),
        ),
      );
  }
  return { pages: rows.length };
}
