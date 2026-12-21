/**
 * Page history (docs/pages.md, "History"): the docs a page kept when a
 * commit published a new one.
 *
 *  - GET  /api/pages/:id/history                PageHistoryResponse
 *  - GET  /api/pages/:id/history/:sid           PageVersionResponse
 *  - POST /api/pages/:id/history/:sid/restore   PageRestoreResponse
 *
 * Reading the history: whoever reads the page. Restore: whoever may edit
 * the page (the same member could write that doc by hand). A restore writes
 * the version into the page's DRAFT only; the author reviews it and
 * commits, and that commit keeps the doc it replaces, so a restore is
 * undone the same way. An old version is never indexed: the AI reads only
 * the published doc.
 */

/** One kept doc of a page, newest first in a list. */
export type PageVersion = {
  /** The version's id (the `:sid` of its routes). */
  id: string;
  /** v1, v2 ... per page, never reused. */
  seq: number;
  /** The page's version number while this doc was the published one. */
  pageVersion: number | null;
  /** When this doc stopped being the published one (ISO). */
  createdAt: string;
  /** Who published the doc that replaced it: HISTORY_ACTORS
   *  (@mantle/client-types/role-names). */
  actor: string;
  /** The login that did it, when one did. */
  actorLoginId: string | null;
};

/** GET /api/pages/:id/history. */
export type PageHistoryResponse = {
  versions: PageVersion[];
  /** Whether the caller may restore a version (edit of the page). */
  mayRestore: boolean;
};

/** GET /api/pages/:id/history/:sid: the kept doc and its plain text (for a
 *  compare against the current doc's text). */
export type PageVersionResponse = {
  version: PageVersion;
  doc: Record<string, unknown>;
  text: string;
};

/** POST /api/pages/:id/history/:sid/restore: the version now sits in the
 *  draft; `draftRev` is the draft etag the editor adopts. */
export type PageRestoreResponse = {
  restored: PageVersion;
  draftRev: number;
};
