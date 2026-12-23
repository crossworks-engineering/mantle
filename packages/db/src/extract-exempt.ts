/**
 * Nodes the extractor never processes, whatever its worker config says: no
 * summary, no embedding, no chunks, no facts, so no LLM or embedding spend.
 *
 * Two kinds today:
 *
 *  - The Forum archive: one admin-level page per
 *    retired forum topic, private topics included, stamped
 *    `data.source = 'forum-archive'` (docs/team-forum.md). Exempt for good.
 *  - A team request a member filed through the team agent
 *    (`team_request_create`), stamped `data.source = 'team-request'`. Its text
 *    is the member's, written before any admin read it, so it is exempt UNTIL
 *    an admin acts on the task (edits it, closes it, or replies to it), which
 *    stamps `data.reviewed_at`. From then on it is an ordinary task. A CLIENT
 *    request (`client_request_create`, client logins C4) is the same, stamped
 *    `data.source = 'client-request'`.
 *
 * Every node insert announces itself on `node_ingested` (migration 0018), so
 * these are still announced; the extractor's admission gate refuses them
 * before any spend, and the boot drain, the missed-event sweep and a
 * repopulating re-embed never pick them up.
 *
 * One rule, two forms: `isExtractExempt` for a loaded node (the gate) and
 * `extractExemptSql` for a query over `nodes` (the drain, the sweep, the
 * re-embed).
 */
import { and, eq, gte, isNull, ne, not, sql, type SQL } from 'drizzle-orm';
import { nodes } from './schema/nodes';

/** `data.source` of a Forum archive page. */
export const FORUM_ARCHIVE_SOURCE = 'forum-archive';

/** `data.source` of a task a member filed through `team_request_create`. */
export const TEAM_REQUEST_SOURCE = 'team-request';

/** `data.source` of a task a CLIENT filed through `client_request_create`
 *  (client logins C4). Client-sourced text: exempt until an admin acts, and a
 *  turn that reads it cannot lower anything without approval. */
export const CLIENT_REQUEST_SOURCE = 'client-request';

/** The sources of requests someone outside the admins wrote. */
export const REQUEST_SOURCES: readonly string[] = [TEAM_REQUEST_SOURCE, CLIENT_REQUEST_SOURCE];

/** True when the extractor must leave this node alone. */
export function isExtractExempt(node: { data: unknown }): boolean {
  const data = (node.data ?? null) as Record<string, unknown> | null;
  if (data?.source === FORUM_ARCHIVE_SOURCE) return true;
  // An unreviewed team or client request: their text, no admin has acted yet.
  return (
    typeof data?.source === 'string' && REQUEST_SOURCES.includes(data.source) && !data.reviewed_at
  );
}

/** The same rule as a condition on `nodes`. */
export function extractExemptSql(): SQL {
  return sql`(coalesce(${nodes.data}->>'source', '') = ${FORUM_ARCHIVE_SOURCE}
    or (coalesce(${nodes.data}->>'source', '') in (${TEAM_REQUEST_SOURCE}, ${CLIENT_REQUEST_SOURCE})
        and coalesce(${nodes.data}->>'reviewed_at', '') = ''))`;
}

/**
 * A TERMINAL skip: the extractor read the node and found nothing it can index
 * (no parser for the format, a body under the minimum, a blank scan, a type
 * the worker does not extract). `data.extract_skipped = { reason, at }`.
 *
 * Without it such a node has no embedding forever, so the boot drain (and the
 * provider circuit's recovery drain, which is the same query) would re-queue
 * it on every restart and every recovery: a job and a trace each time, and a
 * vision or OCR call each time for an image or a scan (one file can run up
 * thousands of jobs).
 *
 * The stamp holds only while the node is unchanged: a write that bumps
 * `updated_at` (an edit, new bytes, a rename) makes it stale, and the drain
 * picks the node up once more, so a missed notify on a content change still
 * self-heals. The gate never reads the stamp: an explicit notify (an edit, a
 * manual re-extract, a stored PDF password) always runs. A successful pass
 * removes it.
 *
 * A machinery failure (a vision worker that did not run, a rasterizer that
 * threw, a failed embed) is NOT terminal: the drain must retry it once the
 * provider is back.
 */
export const EXTRACT_SKIPPED_KEY = 'extract_skipped';

/** Skip dispositions that are always a verdict on the CONTENT, never on the
 *  machinery. The cleanup script (scripts/extract-skip-stamp.ts) stamps old
 *  looping nodes by these; the extractor stamps them as it records them. The
 *  vision and OCR verdicts (`no_vision_text`, `no_text_layer`) are terminal
 *  only when the worker really ran, which an old trace cannot always show, so
 *  they are not in this list. */
export const TERMINAL_EXTRACT_SKIPS: readonly string[] = [
  'needs_export',
  'unsupported_media',
  'no_parser',
  // A verdict on the document: the parser refused the same bytes twice (too
  // large, past its time limit, or out of memory), or a reader refused them
  // at the first read (`failed`, `unsupported`): the same bytes fail the same
  // way every time (packages/files/src/parser-client.ts).
  'document_unreadable',
  'body_too_short',
  'encrypted_pdf',
  'pdf_too_large',
  'bytes_unavailable',
  // Past the box's read cap (MANTLE_MAX_UPLOAD_MB): stored as a node, never
  // loaded whole (file-read.ts fileTooLargeToRead).
  'file_too_large',
  // The read of the file's bytes stopped the runner READ_STOPS_MAX times
  // (a stalled event loop, a kill): on hold until its bytes change or a
  // person reads it again (server/api/src/agent/extract-read-stops.ts).
  'read_stopped_runner',
  'type_not_in_allowlist',
  'conversation_digest',
  'chat_archive',
  'derived_mixed_unrefolded',
];

/** The terminal skips that are a READ failure: the file has content, and
 *  the brain could not read it (task 8d40932a). The file's status says
 *  `failed` for these, `skipped` for the other terminal skips
 *  (packages/files extraction-status.ts holds the same list), and the
 *  admins' phones hear of a new one ("needs you"). */
export const READ_FAILURE_SKIPS: readonly string[] = [
  'document_unreadable',
  'pdf_too_large',
  'encrypted_pdf',
  'bytes_unavailable',
  'file_too_large',
  'read_stopped_runner',
];

/** The verdict of a file indexed with no model (no assistant reads its
 *  workspace) whose local read gave its name only: a scan, which needs a
 *  model to read. Not a read failure (the admins hear nothing): the file
 *  is `skipped`, and its first read once an assistant reads the workspace
 *  is an explicit one (no trigger reads it again by itself). */
export const NOT_READ_NO_MODEL = 'not_read_no_model';

/** The verdict of a scanned PDF whose pages wait for a desktop agent (the
 *  office Agent pdf-page-read waits for one: no core scan read pays; the
 *  extractor, server/api load-body.ts). Not a read failure: the file is
 *  `skipped` until the Agent's run with a desktop agent's answers starts
 *  its read again (pipeline-run.ts, extractAgain). */
export const SCAN_WAITS_FOR_DESKTOP = 'scan_waits_for_desktop';

/** The NOTIFY channel of a new read failure (payload: the owner id). The
 *  push worker sends the box admins' devices one notice, at most one in
 *  READ_FAILED_PUSH_EVERY_MS (server/web/lib/push/notify.ts). Notify only:
 *  nothing that listens starts model work. */
export const FILE_READ_FAILED_CHANNEL = 'file_read_failed';

/** The NOTIFY channel of a file read only in part (payload: the owner id;
 *  docs/files.md, "Read in part"): the push worker sends the box admins'
 *  devices one notice, at most one in READ_FAILED_PUSH_EVERY_MS, as for a
 *  read failure. Notify only: nothing that listens starts model work. */
export const FILE_READ_PARTIAL_CHANNEL = 'file_read_partial';

/** The jsonb to merge onto `nodes.data` for a terminal skip. `at` is the
 *  database clock, the same clock the drain compares with `updated_at`.
 *  `extra`: what else the verdict answers (an app's failed summary call
 *  names the code it was made for, its `hash`). */
export function extractSkippedStamp(reason: string, extra: Record<string, string> = {}): SQL {
  return sql`jsonb_build_object(${EXTRACT_SKIPPED_KEY}::text, ${JSON.stringify(extra)}::jsonb || jsonb_build_object('reason', ${reason}::text, 'at', now()))`;
}

/** True on `nodes` when a terminal skip stamp is current: stamped at or after
 *  the node's last write. */
export function extractSkippedSql(): SQL {
  return sql`coalesce((${nodes.data}->${EXTRACT_SKIPPED_KEY}->>'at')::timestamptz >= ${nodes.updatedAt}, false)`;
}

/**
 * A job the workspaces heads check refused (0241): the extraction
 * ran, its write failed the check, and the job was parked (never retried, so
 * the extraction model is not called again). `data.extract_parked = { at }`
 * keeps the boot drain and the provider-recovery drain from queueing the node
 * again (each re-queue would run the model for a write that fails the same
 * way). Like the terminal skip, it holds while the node is unchanged; a
 * successful pass removes it.
 */
export const EXTRACT_PARKED_KEY = 'extract_parked';

/** The jsonb to merge onto `nodes.data` for a parked extraction. */
export function extractParkedStamp(): SQL {
  return sql`jsonb_build_object(${EXTRACT_PARKED_KEY}::text, jsonb_build_object('at', now()))`;
}

/** True on `nodes` when a parked stamp is current (at or after the last write). */
export function extractParkedSql(): SQL {
  return sql`coalesce((${nodes.data}->${EXTRACT_PARKED_KEY}->>'at')::timestamptz >= ${nodes.updatedAt}, false)`;
}

/**
 * The nodes the extractor's safety nets re-queue: the owner's non-folder
 * nodes WRITTEN since `since` that still have no embedding, less the exempt
 * ones and less those with a current terminal skip or parked stamp. The boot drain uses it as
 * is; the periodic sweep adds `noExtractSinceWriteSql` on top.
 *
 * The window is on `updated_at`, not `created_at`. A content change nulls the
 * embedding and fires a notify; when that notify is lost (the agent was down,
 * e.g. the docs sync at web boot during a roll), an OLD node must still be
 * picked up. On `created_at` an old node whose notify was lost would sit
 * without a summary or an embedding for ever.
 */
export function unextractedNodeConds(ownerId: string, since: Date): SQL {
  return and(
    eq(nodes.ownerId, ownerId),
    ne(nodes.type, 'branch'),
    gte(nodes.updatedAt, since),
    isNull(nodes.embedding),
    not(extractExemptSql()),
    not(extractSkippedSql()),
    not(extractParkedSql()),
  )!;
}

/**
 * True on `nodes` when no extractor run has finished since the node's last
 * write: the missed-event signature. The periodic sweep's extra clause.
 *
 * Loop-safe for a run that writes an `extractor_run` trace (success, skip,
 * or a failure after the extract's trace opened): its `finished_at` comes
 * AFTER any write it made to the node, so once a run has processed the
 * current version the node drops out, embedding or not. Only a new write
 * (which normally fires its own notify) brings it back. The old clause, "no
 * extractor_run at all", missed every node that had been extracted once and
 * then changed.
 *
 * A read that throws BEFORE that trace opens leaves none, so the sweep sends
 * its node again once its job spent its retries, until it is read or its
 * last write leaves the window. That is right for a retryable parser error
 * (a busy parser: the file is read when the parser answers). A failure
 * there that must rest after its retries says itself in a trace of this
 * kind first (failExtractInTrace, server/api extract/trace.ts), or the
 * sweep makes a loop of the queue's bounded retries.
 */
export function noExtractSinceWriteSql(): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM public.traces t WHERE t.subject_id = ${nodes.id}
    AND t.kind = 'extractor_run'
    AND coalesce(t.finished_at, t.created_at) >= ${nodes.updatedAt})`;
}
