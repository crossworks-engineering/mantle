/**
 * Extractor: the admission gate.
 *
 * Everything `extractNode` decides BEFORE it is willing to spend an LLM call,
 * in the order it decides it. Cut out of extractor.ts on 2026-09-03 (the
 * audit-of-audit: the 2026-09-02 bloat pass moved helpers out of extractor.ts
 * but left the 493-line sequencer byte-identical, so the tracker's DONE was a
 * claim about the file, not about the function).
 *
 * Order is the whole contract here, and most of it is not obvious:
 *
 *  - The worker and the node are resolved first, because every later trace
 *    names them.
 *  - An exempt node (the Forum archive, @mantle/db extract-exempt.ts) and
 *    `branch` are refused regardless of config; a conversation digest is
 *    refused because re-summarising an authored summary destroys it; a
 *    telegram turn is embedded but never summarised.
 *  - The two SIDE passes (the file's database and auto Table, embedded images)
 *    run mid-chain, after the hard skips and before the type allowlist, because
 *    a spreadsheet should still reach /tables when `file` is not in
 *    target_types. A private file (effective indexing: metadata) skips both,
 *    before the allowlist, and its database's names go. They are best-effort
 *    and deliberately not gates, with two exceptions: the parser itself
 *    unavailable (busy or restarting, packages/files/src/parser-client.ts)
 *    fails the whole job, before any model call, so pg-boss retries it, and so
 *    does a failed read the database needs that is no verdict on the document
 *    (auto-table.ts). A verdict on the document (too large, a timeout, a crash,
 *    a corrupt file) is logged and the text pass goes on: a picture pass that
 *    times out never keeps the text from being indexed, and a crash counts
 *    against the bytes for the text pass too.
 *  - Metadata-only runs BEFORE the key pre-flight (it needs no LLM) and
 *    BEFORE the already-extracted guard (it carries its own idempotency, and
 *    a mode flip must re-run).
 *  - A re-embed only (a write stamped `data.index_work = 'embed'`, a new
 *    title) runs after metadata-only (a name-only file re-runs its
 *    spine) and BEFORE the cost guard and the key pre-flight: it needs no
 *    model, with a summary to keep or without one (embedWork). A table
 *    keeping its summary is admitted there too: the model step reuses the
 *    summary, so it needs no key; one no assistant workspace reads goes to
 *    the cost guard's local index instead, as with no stamp.
 *  - A type off the list is indexed from its published summary when it has
 *    one. A published app without one gets it in that
 *    branch: the one model call this gate makes itself, behind the
 *    worker and the type list, with the cost guard and the summary hash
 *    checked before it (app-summary.ts); a failed call is a terminal skip.
 *  - Already-extracted is last, and requires the completion marker as well as
 *    summary+embedding: those are written first, so checking them alone made
 *    every retry skip a pass that had failed partway. An 'extract' stamp (a
 *    content change waiting) is never skipped there.
 *
 * Each refusal records its own `skipped` trace with a disposition, which is
 * what makes "I uploaded X and nothing happened" answerable in /traces.
 * gates.test.ts pins the order and the dispositions.
 */

import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import {
  db,
  nodes,
  contentChunks,
  dropIndexWork,
  extractSkippedStamp,
  NOT_READ_NO_MODEL,
  hasSummary,
  hasSummarySql,
  indexWorkIs,
  isExtractExempt,
  llmWorkAllowed,
  notifyNodeIndexed,
  readIndexWork,
  readPublishedSummary,
  stampHadVector,
  withDeadlockRetry,
  withHeads,
  type ExtractorParams,
} from '@mantle/db';
import { digestEmbedText, embed } from '@mantle/embeddings';
import {
  effectiveBrainDepth,
  isParserUnavailable,
  extOf,
  isDoclangOwnNode,
  isFileSha256,
  readFileNodeBytes,
  removeFileDbNames,
  removeOtherWindowStages,
  writeFileDbNone,
  resolveEffectiveIndexing,
  metadataSpineText,
  readByStampOf,
} from '@mantle/files';
import { doclangPageMapOf } from '@mantle/files/doclang-page-map';
import { log, recordSkippedTrace } from '@mantle/tracing';
import { errorMessage } from '@mantle/std';
import { EXTRACT_KINDS } from '@mantle/client-types/kind-lists';
import { resolveChatKey } from '@mantle/runtime/agent';
import { resolveExtractor } from './model';
import { maybeAutoTableSpreadsheet } from './auto-table';
import { doclangAfterRead } from './doclang-after';
import { maybeExtractEmbeddedImages } from './images';
import { recordTerminalSkip, type SkipInit } from './terminal';
import { readNodeBodyLocal } from './load-body';
import { notifyReadPartial, readCutStampSql } from './read-cut-stamp';
import { writePublishedSummaryIndex, writeRetrievalChunks } from './index-writes';
import { APP_SUMMARY_FAILED, summarizeAppForIndex } from './app-summary';

/** The parser could not take a side pass's job: the extract fails so
 *  pg-boss tries again. */
function retryableRead(err: unknown): boolean {
  return isParserUnavailable(err);
}

/**
 * The cost guard's index (workspaces plan 5.3): the body as the typed
 * dispatch reads it with no model call, its chunks, and a node vector from
 * the title and the start of the body, all on the embedder. Nothing here
 * calls a chat model. Leaves `updated_at` alone, like any derived write.
 */
async function indexLocalOnly(
  node: typeof nodes.$inferSelect,
  ownerId: string,
  /** More keys for the same data write (the re-fold stamp). */
  extra: Record<string, unknown> = {},
  /** The body, when the caller made it (a DocLang page map); else read. */
  given?: string,
): Promise<{ chunked: boolean; embedded: boolean }> {
  const body = (given ?? (await readNodeBodyLocal(node))).trim();
  if (body) await writeRetrievalChunks(node, ownerId, body, null);
  const vec = await embed(ownerId, [node.title, body.slice(0, 2000)].filter(Boolean).join('\n\n'));
  // A file whose local read gave its name only (a scan: no OCR without a
  // model; a file the parser refused) was not read: its verdict says so
  // (FileRow.extraction 'skipped'), never a completed read (task 8d40932a).
  const notRead = node.type === 'file' && (!body || body === node.title.trim());
  const done = sql`(${dropIndexWork(nodes.data, readIndexWork(node.data))} - 'extract_skipped' - 'extract_parked' - 'extract_completed_at' - 'read_by')`;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('mantle.keep_updated_at', 'on', true)`);
    await tx
      .update(nodes)
      .set({
        embedding: vec,
        data: notRead
          ? sql`${done} || ${extractSkippedStamp(NOT_READ_NO_MODEL)} || ${JSON.stringify({ ...extra, indexing_applied: 'local' })}::jsonb`
          : sql`${done} || ${JSON.stringify({
              ...extra,
              indexing_applied: 'local',
              extract_completed_at: new Date().toISOString(),
              // What read it (@mantle/files read-stamp.ts): a newer reader
              // shows the file as stale.
              ...(node.type === 'file'
                ? {
                    read_by: readByStampOf(
                      (node.data ?? {}) as Record<string, unknown>,
                      node.title,
                    ),
                  }
                : {}),
              // The cuts the local read said (docs/files.md, "Read in part").
            })}::jsonb${readCutStampSql()}`,
      })
      .where(eq(nodes.id, node.id));
  });
  if (!notRead) await notifyReadPartial(node);
  return { chunked: !!body, embedded: true };
}

/**
 * The index of a `.dclg` our writer made from a PDF: its page map
 * (doclangPageMapOf, read from its bytes) as its text, its passages and its
 * vector, on the embedder alone, and the word `no-rows` for its database (its
 * rows are the PDF's), so no build and no missing-database check makes one.
 */
async function indexDoclangPageMap(
  node: typeof nodes.$inferSelect,
  ownerId: string,
): Promise<{ chunked: boolean; embedded: boolean }> {
  const data = (node.data ?? {}) as Record<string, unknown>;
  const loaded = await readFileNodeBytes(node);
  const text = loaded ? doclangPageMapOf(loaded.bytes, String(data.sourceFileId)) : node.title;
  if (isFileSha256(data.sha256)) await writeFileDbNone(node.id, data.sha256, 'no-rows');
  return indexLocalOnly(node, ownerId, { text }, text);
}

/**
 * What an 'embed' stamp (markContentChanged stamped
 * `data.index_work = 'embed'`, a new title or a table's cell commit) asks of
 * a node with no vector. Never a model call:
 *
 *  - 'summary': it keeps a summary (with the completion marker or, for an
 *    item extracted before the marker existed, without): the vector from the
 *    title and that summary;
 *  - 'table_summary': a table keeping its summary: admitted at once, before
 *    the cost guard and the key pre-flight, and the model step reuses the
 *    summary (no model call, no key) and rebuilds its profile passages;
 *  - 'local': no summary (an empty one is none, hasSummary), and the item
 *    was indexed before: a terminal skip (a page too short to summarise), a
 *    pass that completed without one, or a vector the reset cleared (an item
 *    from before the completion marker): the vector from the
 *    title and the text read locally, on the embedder;
 *  - null: not an embed (no stamp, a vector already, or an 'extract' stamp a
 *    rename never downgrades), or an item never indexed (its first pass runs,
 *    as it would have without the rename).
 */
export function embedWork(
  node: typeof nodes.$inferSelect,
): 'summary' | 'table_summary' | 'local' | null {
  const data = (node.data ?? {}) as Record<string, unknown>;
  if (node.embedding || readIndexWork(data) !== 'embed') return null;
  if (hasSummary(data)) return node.type === 'table' ? 'table_summary' : 'summary';
  if (data.extract_skipped || data.extract_completed_at || stampHadVector(data)) return 'local';
  return null;
}

/**
 * Write `vec` as the node's vector, only while the row is still the one the
 * vector was made from: no vector yet, the same title, and `also` (the
 * summary it was made from, or still none). A write that landed meanwhile
 * keeps its own reset and its own job; a stale job for an older title never
 * lands over a newer one. Drops the 'embed'
 * stamp: the work is done. Leaves `updated_at` alone, like any derived
 * write. Returns whether the vector was written.
 */
async function writeEmbedVector(
  node: typeof nodes.$inferSelect,
  vec: number[],
  also: SQL,
): Promise<boolean> {
  const written = await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('mantle.keep_updated_at', 'on', true)`);
    return tx
      .update(nodes)
      .set({ embedding: vec, data: dropIndexWork(nodes.data, 'embed') })
      .where(
        and(
          eq(nodes.id, node.id),
          isNull(nodes.embedding),
          eq(nodes.title, node.title),
          indexWorkIs('embed'),
          also,
        ),
      )
      .returning({ id: nodes.id });
  });
  if (written.length > 0) await notifyNodeIndexed(node.id);
  return written.length > 0;
}

/** The vector from the title and the kept summary (the text update_index
 *  embeds), written while the row still holds that title and that summary
 *  (hasSummary held for it, so the guard implies hasSummarySql). */
async function reembedFromSummary(
  node: typeof nodes.$inferSelect,
  ownerId: string,
): Promise<boolean> {
  const summary = String((node.data as Record<string, unknown>).summary);
  const vec = await embed(ownerId, [node.title, summary].filter(Boolean).join('\n\n'));
  return writeEmbedVector(node, vec, sql`${nodes.data}->>'summary' = ${summary}`);
}

/** The vector of an item with no summary, from its title and the text read
 *  locally (a file: its name spine, its bytes are not parsed again), written
 *  while it still has no summary: an empty one is none, as the gate reads it
 *  (hasSummarySql: read as a summary, `summary: ''` would write nothing and
 *  leave the stamp). */
async function embedTitleLocally(
  node: typeof nodes.$inferSelect,
  ownerId: string,
): Promise<boolean> {
  let text = node.type === 'file' ? metadataSpineText(node) : node.title;
  if (node.type !== 'file') {
    const body = (await readNodeBodyLocal(node).catch(() => '')).trim();
    if (body && body !== node.title.trim()) text = `${node.title}\n\n${body.slice(0, 2000)}`;
  }
  const vec = await embed(ownerId, text);
  return writeEmbedVector(node, vec, sql`not ${hasSummarySql()}`);
}

/**
 * The vector of an authored summary note the extractor never reads (a
 * conversation digest, a chat archive), when it has none: from its topic and
 * summary as the summarizer embeds it (digestEmbedText). A rename or a hand
 * edit may have cleared it; without this the terminal skip below would
 * leave the note out of vector search and find_window for good. Returns whether a vector was written, or null when the embed failed
 * (not terminal: the drain retries it).
 */
async function embedAuthoredSummary(
  node: typeof nodes.$inferSelect,
  ownerId: string,
): Promise<boolean | null> {
  if (node.embedding) return false;
  const data = (node.data ?? {}) as Record<string, unknown>;
  const topic = typeof data.topic === 'string' && data.topic.trim() ? data.topic.trim() : '';
  const summary =
    typeof data.summary === 'string' && data.summary.trim()
      ? data.summary.trim()
      : typeof data.content === 'string'
        ? data.content.trim()
        : '';
  const text = summary ? digestEmbedText(topic || node.title, summary) : node.title;
  let vec: number[];
  try {
    vec = await embed(ownerId, text);
  } catch (err) {
    console.error(
      '[extractor] authored summary embed failed:',
      err instanceof Error ? err.message : err,
    );
    return null;
  }
  const written = await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('mantle.keep_updated_at', 'on', true)`);
    return tx
      .update(nodes)
      .set({ embedding: vec })
      .where(and(eq(nodes.id, node.id), isNull(nodes.embedding)))
      .returning({ id: nodes.id });
  });
  return written.length > 0;
}

/** Types we will NEVER extract from, no matter what the agent config says.
 *  Note `secret` is NOT here — secret nodes have metadata-only extraction
 *  (see `readNodeBody`'s special case). The encrypted value is never
 *  loaded from the `secrets` table by this file, so it physically can't
 *  leak into a prompt. */
const HARD_SKIP_TYPES = new Set(['branch']);

/**
 * Index a node the type allowlist refuses from its published summary
 * (writePublishedSummaryIndex), when it has one. True when there was one:
 * indexed now, or already indexed from it (the same summary, a vector, no
 * work stamp). False with none, and the refusal goes on as before.
 */
async function indexFromPublishedSummary(
  node: typeof nodes.$inferSelect,
  ownerId: string,
): Promise<boolean> {
  const data = (node.data ?? {}) as Record<string, unknown>;
  const kept = readPublishedSummary(data);
  if (!kept) return false;
  if (node.embedding && data.summary === kept.text && !readIndexWork(data)) return true;
  await writePublishedSummaryIndex(node, ownerId);
  return true;
}

/** Default allowlist: the kind registry's `extract` field (EXTRACT_KINDS,
 *  @mantle/client-types/kind-lists); per-agent override via
 *  memory_config.extract_types.
 *  `file` covers text files (.md/.txt/.json/.yaml) read via the disk
 *  fallback in readNodeBody, plus PDFs parsed through `pdf-parse`.
 *  `email` / `email_thread` cover IMAP-ingested messages — subject +
 *  bodyText are pulled from the `emails` row.
 *  `secret` is METADATA-ONLY: only title + description + tags reach the
 *  LLM. The sealed value never leaves the DB.
 *  `task` and `event` are first-class content: title + body + metadata
 *  (status, due_at, starts_at, location, …) all become part of the body
 *  the extractor summarises and embeds. */
const DEFAULT_EXTRACT_TYPES: readonly string[] = EXTRACT_KINDS;

/** What the sequencer needs once the gate has admitted a node. */
export type ExtractAdmission =
  | { proceed: false }
  | {
      proceed: true;
      node: typeof nodes.$inferSelect;
      worker: Awaited<ReturnType<typeof resolveExtractor>> & object;
      params: ExtractorParams;
      /** documentation collections index to L5 but skip L4 (entities, facts). */
      retrievalOnly: boolean;
      existingData: Record<string, unknown>;
    };

/**
 * Run every admission check, in order, recording a `skipped` trace for
 * whichever one refuses. `{ proceed: false }` means the caller returns without
 * spending anything; the trace already says why.
 */
export async function admitForExtraction(
  nodeId: string,
  ownerId: string,
): Promise<ExtractAdmission> {
  // Every early-return below now records a `skipped` trace so the
  // operator can see WHY the extractor declined to run this node.
  // Previously these were silent returns and "I uploaded X but
  // nothing happened" was un-debuggable. See migration 0029 +
  // recordSkippedTrace in @mantle/tracing.

  const worker = await resolveExtractor(ownerId);
  if (!worker) {
    await recordSkippedTrace({
      kind: 'extractor_run',
      ownerId,
      subjectId: nodeId,
      subjectKind: 'node',
      disposition: 'no_extractor_worker',
      details: {
        hint: 'Configure an extractor at /settings/ai-workers and mark it default.',
      },
    });
    return { proceed: false };
  }

  // Load the node.
  const [node] = await db.select().from(nodes).where(eq(nodes.id, nodeId)).limit(1);
  if (!node) {
    await recordSkippedTrace({
      kind: 'extractor_run',
      ownerId,
      subjectId: nodeId,
      subjectKind: 'node',
      disposition: 'node_not_found',
      details: { worker_slug: worker.slug },
    });
    return { proceed: false };
  }
  // Owner check: only the brain's own items are learned. A node owned by
  // anything else (a member's personal space) is never extracted, whichever
  // path notified us, so no container ever learns a private item.
  if (node.ownerId !== ownerId) {
    await recordSkippedTrace({
      kind: 'extractor_run',
      ownerId,
      subjectId: nodeId,
      subjectKind: 'node',
      disposition: 'not_brain_owner',
      details: { worker_slug: worker.slug },
    });
    return { proceed: false };
  }
  // Exempt nodes are refused before ANY pass: no side pass, no embedding, no
  // key check. The Forum archive pages carry every
  // forum topic, private ones too, and stay out of the brain; a team request
  // a member filed waits until an admin acts on it (extract-exempt.ts).
  if (isExtractExempt(node)) {
    await recordSkippedTrace({
      kind: 'extractor_run',
      ownerId,
      subjectId: nodeId,
      subjectKind: 'node',
      disposition: 'extract_exempt',
      details: {
        node_type: node.type,
        worker_slug: worker.slug,
        hint:
          'Forum archive pages are never indexed (data.source = forum-archive); a team request ' +
          'is indexed once an admin edits, closes or answers it (data.reviewed_at).',
      },
    });
    return { proceed: false };
  }
  // A page or drawing the derived_mixed mark flagged (0247, 0248) that the
  // hand-run re-fold has not rewritten yet: its stored chunks may still hold an
  // embed's words, and a summary written now would clear the mark. So no
  // model and no side pass: it is indexed locally from its LIVE text (the
  // body comes from pages.doc or draws.scene, folded), which is the
  // re-fold's own work, stamped refolded in the same write. An edit before
  // the re-fold (it nulls the vector) lands here and is searchable again at
  // once. A terminal skip, so no drain re-queues it; its next edit or a
  // per-node re-extract runs the model as usual.
  if (
    (node.type === 'page' || node.type === 'draw') &&
    node.derivedMixed &&
    (node.data as Record<string, unknown> | null)?.refolded !== true
  ) {
    const indexed = await indexLocalOnly(node, ownerId, { refolded: true });
    await recordTerminalSkip(
      {
        kind: 'extractor_run',
        ownerId,
        subjectId: nodeId,
        subjectKind: 'node',
        disposition: 'derived_mixed_unrefolded',
        details: {
          node_type: node.type,
          worker_slug: worker.slug,
          ...indexed,
          hint: 'Marked by the clean-derived migration and not re-folded yet: indexed locally from its own text (no model) and stamped refolded; the next edit summarises it (workspaces plan 5.3).',
        },
      },
      node,
    );
    return { proceed: false };
  }
  if (HARD_SKIP_TYPES.has(node.type)) {
    await recordSkippedTrace({
      kind: 'extractor_run',
      ownerId,
      subjectId: nodeId,
      subjectKind: 'node',
      disposition: 'hard_skip_type',
      details: {
        node_type: node.type,
        worker_slug: worker.slug,
        hint: `Type '${node.type}' is hard-coded as skip (transient/internal kinds).`,
      },
    });
    return { proceed: false };
  }

  // Conversation digests are ALREADY summaries (authored by the
  // summarizer into data.summary, with no data.content). Re-running the
  // extractor on them re-summarises from the *title* and overwrites
  // data.summary with a useless paraphrase — destroying the real digest
  // and corrupting Layer-3 memory (the responder reads data.summary).
  // Never extract them.
  const digestData = (node.data ?? {}) as Record<string, unknown>;
  const isConversationDigest =
    node.type === 'note' &&
    ((node.tags ?? []).includes('conversation-digest') ||
      digestData.kind === 'conversation_digest');
  if (isConversationDigest) {
    const embedded = await embedAuthoredSummary(node, ownerId);
    const skip: SkipInit = {
      kind: 'extractor_run',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      disposition: 'conversation_digest',
      details: {
        node_type: node.type,
        worker_slug: worker.slug,
        embedded: embedded === true,
        hint: 'Conversation digests are authored summaries — the extractor must not re-summarise them; a missing vector is rebuilt from the topic and the summary.',
      },
    };
    await (embedded === null ? recordSkippedTrace(skip) : recordTerminalSkip(skip, node));
    return { proceed: false };
  }

  // A chat archive summary (the "New chat" note, docs/conversation.md §6c) is
  // an authored summary too, and it blends the user's words with the brain's
  // own answers. It is found by its embedding (search, find_window, content
  // hits by relevance) and never extracted: facts must not come from the
  // brain's own replies.
  if (node.type === 'note' && digestData.kind === 'chat_archive') {
    const embedded = await embedAuthoredSummary(node, ownerId);
    const skip: SkipInit = {
      kind: 'extractor_run',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      disposition: 'chat_archive',
      details: {
        node_type: node.type,
        worker_slug: worker.slug,
        embedded: embedded === true,
        hint: 'Chat archive summaries are authored at archive time and are never a fact source; a missing vector is rebuilt from the topic and the summary.',
      },
    };
    await (embedded === null ? recordSkippedTrace(skip) : recordTerminalSkip(skip, node));
    return { proceed: false };
  }

  // Telegram turns: EMBED-ONLY. Short conversational lines are worth making
  // semantically searchable (search_nodes, Remy recall) but not worth an LLM
  // summary/fact pass each — which is why they're deliberately absent from
  // extract_types. Embeddings are local + cached, so this is ~free. Closes the
  // architecture §16 "telegram messages aren't embedded" gap.
  if (node.type === 'telegram_message') {
    const tgData = (node.data ?? {}) as Record<string, unknown>;
    const tgText = typeof tgData.text === 'string' ? tgData.text.trim() : '';
    let embedded = false;
    if (tgText.length >= 2 && !node.embedding) {
      try {
        const vec = await embed(ownerId, tgText.slice(0, 2000));
        await db.update(nodes).set({ embedding: vec }).where(eq(nodes.id, node.id));
        embedded = true;
      } catch (err) {
        console.error(
          '[extractor] telegram embed failed:',
          err instanceof Error ? err.message : err,
        );
      }
    }
    // Under 2 chars there is nothing to embed, now or later: terminal. A
    // failed embed is not (the drain retries it once the embedder is back).
    const skip: SkipInit = {
      kind: 'extractor_run',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      disposition: 'telegram_embed_only',
      details: {
        node_type: node.type,
        worker_slug: worker.slug,
        embedded,
        hint: 'Telegram turns get an embedding for search but no summary/fact extraction.',
      },
    };
    await (tgText.length < 2 ? recordTerminalSkip(skip, node) : recordSkippedTrace(skip));
    return { proceed: false };
  }

  // A private file (indexing: metadata): its content stays out, so neither side
  // pass reads it, on any list, and the names of a database it had go. Resolved
  // once, here, and read again by the metadata gate below.
  const indexing = node.type === 'file' ? await resolveEffectiveIndexing(ownerId, node) : null;
  const isPrivate = indexing?.effective === 'metadata';
  if (isPrivate) await removeFileDbNames(node.id);
  // A book's page windows kept for older bytes go (window stage,
  // packages/content/src/window-stage.ts): new bytes never take them, and a
  // replace that builds no database would leave them.
  else if (node.type === 'file') {
    await removeOtherWindowStages(node.id, (node.data as Record<string, unknown> | null)?.sha256);
  }

  // A .dclg our writer made from a PDF (isDoclangOwnNode): its page map is
  // its text and its passages, on the embedder, with no model call of any
  // kind and no database of its own (the PDF holds the rows; docs/pipelines.md,
  // "The DocLang writer").
  if (!isPrivate && node.type === 'file' && isDoclangOwnNode(node.data)) {
    const indexed = await indexDoclangPageMap(node, ownerId);
    await recordSkippedTrace({
      kind: 'extractor_run',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      disposition: 'doclang_page_map',
      details: {
        worker_slug: worker.slug,
        node_type: node.type,
        ...indexed,
        hint: "A DocLang file written from a PDF's own read: indexed by its page map on the local embedder, no model call; its rows are the PDF's.",
      },
    });
    return { proceed: false };
  }

  // The file's database, and a Table on a box that still makes them, independent
  // of the text-extraction allowlist below (registers should reach /tables even
  // if 'file' isn't in target_types). Best-effort: never let it block or fail the
  // text-extraction pass. Deduped + published inside the helper.
  if (!isPrivate) {
    await maybeAutoTableSpreadsheet(node, ownerId).catch((err) => {
      // Flagged fatal (a failed read that is no verdict on the document): every
      // pass depends on it, so let the whole extract fail and retry rather than
      // complete a node that silently lost its database or registry workbook. A
      // retryable parser read is retried the same way.
      if ((err as { fatalToExtract?: boolean })?.fatalToExtract || retryableRead(err)) throw err;
      log('extractor').error(`auto-table failed: ${errorMessage(err)}`);
    });
    // A mixed PDF's .dclg from the read just built (doclang-after.ts): no
    // model, a new version only when its bytes change.
    if (node.type === 'file') {
      const d = (node.data ?? {}) as Record<string, unknown>;
      const name = typeof d.filename === 'string' ? d.filename : node.title;
      const doclang = await doclangAfterRead(ownerId, {
        id: node.id,
        ext: extOf(name),
        sha256: d.sha256,
      });
      if (doclang?.startsWith('failed')) log('extractor').error(`the DocLang file: ${doclang}`);
    }
  }

  // target_types is the new home for the type allowlist. We still
  // accept extract_types for legacy backfilled rows in the same
  // params blob — extractTypes prefers the new name.
  const params = (worker.params ?? {}) as ExtractorParams;
  const extractTypes = params.target_types ?? params.extract_types ?? DEFAULT_EXTRACT_TYPES;

  // Pull embedded diagrams/screenshots out into their own image files, on the
  // same terms: independent of the text allowlist, best-effort, never fatal
  // but for a retryable parser read. Read AFTER params so the per-document
  // image cap is configurable.
  if (!isPrivate) {
    await maybeExtractEmbeddedImages(node, ownerId, params.max_embedded_images_per_doc).catch(
      (err) => {
        if (retryableRead(err)) throw err;
        console.error(
          '[extractor] embedded images failed:',
          err instanceof Error ? err.message : err,
        );
      },
    );
  }

  // Brain depth: documentation collections default to 'retrieval' — index to
  // L5 (summary + embedding + chunks) but SKIP L4 (entity reconciliation,
  // relations, facts) so system-meta ("Mantle uses HNSW") never lands in the
  // personal profile + graph. Every other type is always 'full'. The depth is
  // stamped on the node from doc_collections.brain_depth at sync time.
  const brainDepth = effectiveBrainDepth(
    node.type,
    (node.data as Record<string, unknown> | null)?.brain_depth,
  );
  const retrievalOnly = brainDepth === 'retrieval';
  // `*` is a wildcard meaning "any non-HARD_SKIP type" — already enforced above.
  if (!extractTypes.includes('*') && !extractTypes.includes(node.type)) {
    // A kind the extractor does not summarise (an app, by default) that
    // carries a published summary is indexed from it: one local embedding.
    // A published app with none gets it here, in its extract job (Journal
    // v3 J9): at most one summarizer call, behind the gates above and the
    // cost guard and hash inside (app-summary.ts). A failed call is a
    // terminal skip, never a throw: no retry repeats a paid call, and its
    // stamp names the code it was made for, so no later job asks again for
    // that code. An older summary the app still holds is indexed first: the
    // index drops a skip stamp, so the stamp is written after it.
    const made = await summarizeAppForIndex(node, ownerId);
    const indexed = await indexFromPublishedSummary(made.node, ownerId);
    if (made.status === 'failed') {
      await recordTerminalSkip(
        {
          kind: 'extractor_run',
          ownerId,
          subjectId: node.id,
          subjectKind: 'node',
          disposition: APP_SUMMARY_FAILED,
          details: {
            node_type: node.type,
            worker_slug: worker.slug,
            indexed_older_summary: indexed,
            hint: "The summarizer call for this app failed or gave nothing; it is not asked again until the app's code or manifest changes. An older summary it holds stays indexed. Pass `summary` on app_publish to give it one.",
          },
        },
        node,
        made.hash ? { hash: made.hash } : undefined,
      );
      return { proceed: false };
    }
    if (indexed) return { proceed: false };
    await recordTerminalSkip(
      {
        kind: 'extractor_run',
        ownerId,
        subjectId: node.id,
        subjectKind: 'node',
        disposition: 'type_not_in_allowlist',
        details: {
          node_type: node.type,
          allowed_types: extractTypes,
          worker_slug: worker.slug,
          hint: `Add '${node.type}' (or '*') to the worker's target_types param to extract it.`,
        },
      },
      node,
    );
    return { proceed: false };
  }

  // Metadata-only files: the owner (or an ancestor folder's flag) asked for
  // this file's CONTENT to stay out of the brain. Runs BEFORE the key
  // pre-flight because it needs no LLM: the spine is deterministic text and
  // the embedding is local. It also runs before the already_extracted guard,
  // carrying its own idempotency (data.indexing_applied) — the guard's
  // summary+embedding+marker check can't distinguish which MODE produced
  // them, and a mode flip must re-run.
  if (indexing) {
    const { effective, source, sourcePath } = indexing;
    if (effective === 'metadata') {
      const mdData = (node.data ?? {}) as Record<string, unknown>;
      const alreadyMetadata =
        mdData.indexing_applied === 'metadata' &&
        typeof mdData.summary === 'string' &&
        node.embedding &&
        mdData.extract_completed_at;
      if (alreadyMetadata) {
        await recordSkippedTrace({
          kind: 'extractor_run',
          ownerId,
          subjectId: node.id,
          subjectKind: 'node',
          disposition: 'metadata_only_current',
          details: { worker_slug: worker.slug, node_type: node.type, title: node.title },
        });
        return { proceed: false };
      }
      const spine = metadataSpineText(node);
      let vec: number[] | null = null;
      try {
        vec = await embed(ownerId, spine);
      } catch (err) {
        // No embedding this pass — keep going. The summary + FTS still index
        // the spine; the completion marker is withheld below so the next
        // notify retries the vector once the embedder is back.
        console.error(
          '[extractor] metadata-only embed failed:',
          err instanceof Error ? err.message : err,
        );
      }
      // The node's head first (plan U1); the embed above already ran, so a
      // retry repeats only these two writes.
      await withDeadlockRetry(() =>
        withHeads([node.id], 'update', async (tx) => {
          // Reap content chunks — on a full→metadata flip they are exactly the
          // content the owner just un-indexed, and search would keep serving
          // them. A fresh upload has none; the delete is a no-op there.
          await tx.delete(contentChunks).where(eq(contentChunks.nodeId, node.id));
          // Strip the content CACHES too (`- 'text' - 'agent_text' - 'content'`), not just the
          // chunks: `search_tsv` is a generated column over data (its long text
          // capped, 0388), so extracted text left in `data` keeps matching keyword search —
          // exactly the leak this mode promises not to have (2026-08-22 audit).
          // Disk keeps the bytes; a flip back to full re-reads from there
          // (readNodeBodyRaw's documented fallback), so nothing is lost.
          await tx
            .update(nodes)
            .set({
              data: sql`(${dropIndexWork(nodes.data, readIndexWork(node.data))} - 'text' - 'agent_text' - 'read_cut' - 'content' - 'extract_skipped' - 'extract_parked') || ${JSON.stringify(
                {
                  summary: spine,
                  summary_model: 'metadata-only',
                  indexing_applied: 'metadata',
                  ...(vec ? { extract_completed_at: new Date().toISOString() } : {}),
                },
              )}::jsonb`,
              ...(vec ? { embedding: vec } : {}),
            })
            .where(eq(nodes.id, node.id));
        }),
      );
      await recordSkippedTrace({
        kind: 'extractor_run',
        ownerId,
        subjectId: node.id,
        subjectKind: 'node',
        disposition: 'metadata_only_indexed',
        details: {
          worker_slug: worker.slug,
          node_type: node.type,
          title: node.title,
          indexing_source: source,
          ...(sourcePath ? { inherited_from: sourcePath } : {}),
          embedded: Boolean(vec),
          hint: 'Content deliberately not read — indexed by name/type/tags only (data.indexing).',
        },
      });
      return { proceed: false };
    }
    // Falling through to a FULL pass: stamp which mode this run applies so a
    // later metadata flip knows there is content to reap. Stamped here (not in
    // update_index) to anchor the contract next to its counterpart above.
    // Harmless duplicate writes are avoided by only writing on change.
    const fullData = (node.data ?? {}) as Record<string, unknown>;
    if (fullData.indexing_applied !== 'full') {
      await db
        .update(nodes)
        .set({ data: sql`${nodes.data} || '{"indexing_applied":"full"}'::jsonb` })
        .where(eq(nodes.id, node.id));
    }
  }

  // A re-embed (markContentChanged stamped 'embed': a new title, a
  // table's cell commit). Never a model call: the vector from the title and
  // the kept summary, or, with no summary on an item indexed before, from the
  // title and the text read locally (embedWork). Before the cost guard and
  // the key pre-flight, which it needs neither of. A table keeping its
  // summary is admitted here too: the model step reuses the summary (no model
  // call, so no key) and rebuilds its profile passages, unless no workspace
  // with an assistant reads it: then the cost guard below indexes it locally,
  // as with no stamp.
  const work = embedWork(node);
  let allowed: boolean | undefined;
  const workAllowed = async () => (allowed ??= await llmWorkAllowed(node.id));
  if (work === 'table_summary' && (await workAllowed())) {
    return {
      proceed: true,
      node,
      worker,
      params,
      retrievalOnly,
      existingData: (node.data ?? {}) as Record<string, unknown>,
    };
  }
  if (work === 'summary' || work === 'local') {
    const embedded =
      work === 'summary'
        ? await reembedFromSummary(node, ownerId)
        : await embedTitleLocally(node, ownerId);
    await recordSkippedTrace({
      kind: 'extractor_run',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      disposition: 'embed_only',
      details: {
        worker_slug: worker.slug,
        node_type: node.type,
        title: node.title,
        from: work,
        embedded,
        hint:
          work === 'summary'
            ? 'Only the vector was stale (a new title): re-embedded from the title and the kept summary, no model call (A10 #7).'
            : 'Only the vector was stale (a new title) and there is no summary to keep: embedded from the title and the text read locally, no model call (A10 #7).',
      },
    });
    return { proceed: false };
  }

  // The LLM-work cost guard (workspaces plan 5.3): no workspace with an
  // assistant reads this item, so it gets chunks and a vector on the local
  // embedder and no model work (no summary, no facts, no vision or OCR).
  // Before the key pre-flight: it needs no model. Under today's levels every
  // brain item passes (llm-guard.ts).
  if (!(await workAllowed())) {
    const indexed = await indexLocalOnly(node, ownerId);
    await recordSkippedTrace({
      kind: 'extractor_run',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      disposition: 'no_assistant_workspace',
      details: {
        worker_slug: worker.slug,
        node_type: node.type,
        ...indexed,
        hint: 'No workspace with an assistant reads this item: indexed for search on the local embedder, no LLM work (workspaces plan 5.3).',
      },
    });
    return { proceed: false };
  }

  // Key pre-flight via the shared resolver — keyless `local` passes, a
  // misconfigured cloud worker skips with the matching trace disposition. The
  // chat call resolves the key the same way (resolveChatKey is the single
  // source of truth), so this only guards/traces; it doesn't feed the call.
  const keyCheck = await resolveChatKey(ownerId, worker);
  if (!keyCheck.ok) {
    console.error(`[extractor] worker '${worker.slug}' ${keyCheck.detail} — skipping`);
    await recordSkippedTrace({
      kind: 'extractor_run',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      disposition: keyCheck.disposition,
      details: { worker_slug: worker.slug, node_type: node.type, api_key_id: worker.apiKeyId },
    });
    return { proceed: false };
  }

  // Skip only when a PRIOR RUN FULLY COMPLETED: summary + embedding present
  // AND the extract_completed_at marker (stamped as the final step of a
  // successful pass). Guarding on summary+embedding alone was the
  // retry-idempotency hole: those are written FIRST (update_index), so any
  // failure in the later steps (chunks, entities, relations, facts) made
  // every pg-boss retry skip here — the node stayed chunk-less/fact-less
  // forever, invisibly. Legacy nodes that predate the marker re-extract
  // once on their next notify (edits clear summary anyway, so in practice
  // this only costs a stray duplicate notify on an old node) and get
  // stamped.
  //
  // An 'extract' stamp is a content change still waiting: never skipped,
  // whatever else the row holds (defence in depth).
  // The pass it admits drops the stamp in its xmin-guarded write, so the next
  // notify skips here again: one pass, never a loop.
  const existingData = (node.data ?? {}) as Record<string, unknown>;
  if (
    existingData.summary &&
    node.embedding &&
    existingData.extract_completed_at &&
    readIndexWork(existingData) !== 'extract'
  ) {
    await recordSkippedTrace({
      kind: 'extractor_run',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      disposition: 'already_extracted',
      details: {
        worker_slug: worker.slug,
        node_type: node.type,
        title: node.title,
        existing_summary_chars:
          typeof existingData.summary === 'string' ? existingData.summary.length : null,
        has_embedding: true,
      },
    });
    return { proceed: false };
  }
  return { proceed: true, node, worker, params, retrievalOnly, existingData };
}
