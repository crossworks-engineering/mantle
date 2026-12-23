/**
 * The extractor — Stage-C agent that populates content_index, facts, and
 * entities from each new content_store row.
 *
 * Triggered by pg_notify('node_ingested') from migration 0018. Per node:
 *
 *   1. Resolve the active extractor agent. Skip if none enabled.
 *   2. Skip if node type isn't in agent.memory_config.extract_types.
 *      Defence in depth: HARD_SKIP_TYPES (secret, branch) are skipped
 *      regardless of config — secrets must NEVER be summarised or fact-
 *      extracted, period.
 *   3. Read the source body (typed dispatch by node type).
 *   4. content_index pass — generate 1-2 sentence summary + embedding.
 *      Write to nodes.data.summary, nodes.data.summary_model,
 *      nodes.data.entities, and nodes.embedding.
 *   5. Fact extraction pass (if memory_config.extract_facts !== false):
 *      a. LLM call → JSON array of candidate facts (with entity mentions).
 *      b. For each candidate fact:
 *           - Embed it.
 *           - Vector-search top-3 near-existing facts.
 *           - Classifier LLM call returns ADD | UPDATE | DELETE | NOOP.
 *           - Apply: INSERT new, supersede an existing row, retire an
 *             old fact, or no-op.
 *      c. Entity reconciliation: dedup via trigram name match +
 *         embedding similarity; create new entities for misses;
 *         add 'mentioned_in' edge from entity to source node.
 *   6. Bump agent's last_used_at + usage_count.
 *
 * Stays pure-logic — no listener registration here. main.ts wires the
 * pg_notify channel to extractNode().
 */

import { eq, sql } from 'drizzle-orm';
import {
  db,
  bumpWorkerUsage,
  indexWorkSql,
  nodes,
  parseIndexWork,
  summaryToIndex,
} from '@mantle/db';
import { recordSkippedTrace, startTrace } from '@mantle/tracing';
import { resolveChatRoutes } from '@mantle/runtime/agent';
import { getChatAdapter } from '@mantle/voice';
import { isDocumentTitleMention } from '@mantle/content';
import { readByStampOf, withParserScope } from '@mantle/files';
import { currentReadCuts, noteReadCut, withReadCutSink } from '@mantle/files/read-cut-sink';
import { MODEL_READ_CUT_REASONS } from '@mantle/files/read-cut';
import { notifyReadPartial, readCutStampSql } from './extract/read-cut-stamp';
import {
  BODY_MAX_CHARS,
  MODEL_TEXT_MAX_CHARS,
  TEXT_STORE_MAX_CHARS,
  modelBodyOf,
  modelTextCut,
} from './extract/text';
import { reusesTableSummary, runExtractorModel } from './extract/model';
import { admitForExtraction, type ExtractAdmission } from './extract/gates';
import { loadExtractableBody } from './extract/load-body';
import {
  buildTableIndexPieces,
  writeContentIndex,
  writeRetrievalChunks,
} from './extract/index-writes';
import { processRelations, reconcileEntities } from './extract/entities';
import { dropFileBytes } from './extract/file-bytes';
import { processFacts, retireUnassertedFacts } from './extract/facts';
import { retiresOnNoFacts } from './extract/rules';
import { nodeParserFailures } from './extract/parser-failures';
import { readAgainOf, withAnswerCache } from '@mantle/db/answer-cache';

/** Extract one node. Every parser exchange of the extract counts its
 *  failures on the node (./extract/parser-failures.ts), so a file the
 *  parser gave up on twice stays terminal across restarts and rolls. */
export async function extractNode(nodeId: string, ownerId: string): Promise<void> {
  // When the job started: the fact pass's time share counts from here
  // (./extract/facts.ts FACTS_TIME_SHARE), past the body's read and the
  // model's windows.
  const startedAt = Date.now();
  // One sink for the cuts the readers say during this read (docs/files.md,
  // "Read in part"): the stamp at the end writes them on the node.
  try {
    await withReadCutSink(() =>
      withParserScope({ failures: nodeParserFailures(nodeId, ownerId) }, () =>
        extractNodeInScope(nodeId, ownerId, startedAt),
      ),
    );
  } finally {
    dropFileBytes(nodeId);
  }
}

async function extractNodeInScope(
  nodeId: string,
  ownerId: string,
  startedAt: number,
): Promise<void> {
  // Everything that decides WHETHER to run — worker + node resolution, the
  // hard skips, the two best-effort side passes, the type allowlist, the
  // metadata-only path, the key pre-flight and the already-extracted guard —
  // lives in ./extract/gates. Order matters there and is documented there;
  // each refusal records its own `skipped` trace, so a `false` here needs no
  // further explanation.
  const admission = await admitForExtraction(nodeId, ownerId);
  if (!admission.proceed) return;
  // Every paid answer of the read is kept as it comes, for this node
  // (@mantle/db answer-cache.ts), so a try again after a wait pays for none
  // of them twice. A person's read again takes only answers kept after it.
  await withAnswerCache(
    () => extractAdmitted(admission, ownerId, startedAt),
    readAgainOf(admission.existingData),
    admission.node.id,
  );
}

async function extractAdmitted(
  admission: Extract<ExtractAdmission, { proceed: true }>,
  ownerId: string,
  startedAt: number,
): Promise<void> {
  const { node, worker, params, retrievalOnly, existingData } = admission;

  // Load the FULL extracted text — image vision, typed body dispatch, and the
  // PDF OCR / native / encrypted / bytes-missing / no-text-layer ladder all
  // live in loadExtractableBody, which records its own terminal skip traces and
  // returns { ok: false } when the node can't be indexed. The model reads
  // all of `rawBody` up to its bound (in windows past one call's size,
  // ./extract/model.ts; one window for an item read for its summary only),
  // and it is what we persist so the doc stays retrievable.
  const bodyResult = await loadExtractableBody(node, ownerId, worker, existingData);
  if (!bodyResult.ok) return;
  const rawBody = bodyResult.rawBody;
  const modelBody = modelBodyOf(rawBody, retrievalOnly);

  // Persist the full text for binary file nodes (pdf/docx/xlsx) — their
  // body lives nowhere else (text files cache it in data.content; emails
  // keep it in the emails table). Without this, only the summary survives
  // and "write out the full document" is impossible. node_read / file_read
  // return data.text so the assistant can reproduce the content on demand.
  const persistedText =
    node.type === 'file' && !existingData.content
      ? rawBody.slice(0, TEXT_STORE_MAX_CHARS)
      : undefined;
  // Past the store's limit the stored text is cut (the passages below
  // cover all of it): said, so the file shows as read in part.
  // Not again when the read said it (the sketch read, as it stored its text).
  if (
    persistedText !== undefined &&
    rawBody.length > TEXT_STORE_MAX_CHARS &&
    !Object.hasOwn(currentReadCuts(), 'text_store')
  ) {
    noteReadCut('text_store', {
      what: 'characters',
      read: TEXT_STORE_MAX_CHARS,
      total: rawBody.length,
      limit: TEXT_STORE_MAX_CHARS,
    });
  }

  // Resolve the chat adapter for this worker's provider: the
  // worker.provider field steers the dispatch. If no adapter is wired for the provider, surface a
  // clear skipped trace rather than crashing — operators see what's
  // missing in /traces. A table reusing its summary calls no model, so it
  // needs no adapter (nor a key).
  const adapter = getChatAdapter(worker.provider);
  const reuse = reusesTableSummary(node, existingData);
  if (!adapter && !reuse) {
    console.error(
      `[extractor] no chat adapter registered for provider '${worker.provider}' — skipping`,
    );
    await recordSkippedTrace({
      kind: 'extractor_run',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      disposition: 'unwired_provider',
      details: {
        worker_slug: worker.slug,
        provider: worker.provider,
        model: worker.model,
        hint: `Register a chat adapter for '${worker.provider}' in packages/voice/src/adapters/index.ts, or switch the worker to a wired provider.`,
      },
    });
    return;
  }

  const routes = resolveChatRoutes(worker);
  console.log(
    `[extractor] node ${node.id.slice(0, 8)} (${node.type}, ${node.title.slice(0, 40)}) via ${reuse ? 'the kept summary' : `${adapter?.adapterName}:${worker.model}`}` +
      (routes.backup ? ` (backup ${routes.backup.provider}:${routes.backup.model})` : ''),
  );

  // Optimistic-concurrency token for the edit-during-extract race. xmin
  // changes on EVERY update of the row, so the conditional update_index
  // below detects "something wrote to this node while the LLM was
  // summarizing" — most importantly a user edit, whose summary/embedding
  // invalidation must not be overwritten with this run's now-stale output
  // (the edit's own re-extract job would then skip on the already_extracted
  // guard, leaving stale memory durably). Captured HERE, after the
  // vision/OCR passes above persisted their own data.text writes, so only
  // foreign writes during the LLM window trip it.
  //
  // The work stamp (data.index_work) is read in the same select: the
  // update_index write lands only on this row version, so the stamp it drops
  // is the one read here, not the one admission saw. A content change that
  // committed while the body loaded set an 'extract' stamp after admission;
  // dropping only admission's stamp would leave it on the row for good, and
  // every later rename would run a full model pass.
  const verRows = await db.execute(
    sql`select xmin::text as v, ${indexWorkSql()} as w from ${nodes} where id = ${node.id}`,
  );
  const ver = (verRows as unknown as Array<{ v?: string; w?: string | null }>)[0];
  const rowVersion = ver?.v ?? null;
  const seenWork = parseIndexWork(ver?.w);

  await startTrace(
    {
      kind: 'extractor_run',
      ownerId,
      subjectId: node.id,
      subjectKind: 'node',
      // NOTE: deliberately no agentId. The trace_kind extractor_run
      // belongs to an ai_worker, but traces.agent_id is FK-constrained
      // to the `agents` table (legacy from the era when extractor was
      // an agent). Passing worker.id silently FK-violated the insert
      // and every trace vanished. worker_slug + worker_id below carry
      // the navigation handle we want.
      data: {
        nodeType: node.type,
        title: node.title,
        model: worker.model,
        provider: worker.provider,
        worker_slug: worker.slug,
        worker_id: worker.id,
      },
    },
    async () => {
      const parsed = await runExtractorModel(
        node,
        ownerId,
        worker,
        routes,
        params,
        modelBody,
        existingData,
      );

      // What of the text the model did not read: past its bound, past a
      // summary-only item's one window (`model_text`, a detail: alone it
      // does not make a file `partial`), or all of it when an answer did
      // not parse (readChars 0, `model_unread`: the model layer stays as it
      // was, and the file is `partial`, the owner, 2026-11-29). Recorded on
      // the item with its sentence (never a silent cut), once (read-cut.ts).
      // Not when no model was asked (a table that keeps its summary).
      const read = parsed.readChars ?? (parsed.reused ? null : modelBody.length);
      const modelCut =
        read === null
          ? null
          : modelTextCut(
              read,
              rawBody.length,
              retrievalOnly ? BODY_MAX_CHARS : MODEL_TEXT_MAX_CHARS,
            );
      const modelKey = modelCut?.read === 0 ? 'model_unread' : 'model_text';
      if (modelCut) noteReadCut(modelKey, modelCut);
      // The model's record of an earlier read goes: this read's own record
      // replaces it, or none when the model read all of the text this time.
      const modelCutsGone = modelCut
        ? MODEL_READ_CUT_REASONS.filter((k) => k !== modelKey)
        : parsed.reused
          ? []
          : MODEL_READ_CUT_REASONS;

      // ─── content_index pass ───────────────────────────────────────────
      // An app's or a canvas's published summary (its author's, or the one
      // an app's extract job wrote; Journal v3 J9) is the summary indexed:
      // this pass never writes over it. Facts and entities still come from
      // the body. Without one, this pass's own summary is the canvas's (from
      // its picture too when a vision worker made the call).
      const indexed = summaryToIndex(existingData, {
        text: parsed.summary,
        model: parsed.model ?? worker.model,
      });
      const summary = indexed.text;

      const { tableProfilePieces, tableSchemaDigest } = await buildTableIndexPieces(node, summary);

      const allEntityMentions = [
        ...parsed.entities,
        ...parsed.facts.flatMap((f) => f.entities ?? []),
      ];
      const seenNames = new Set<string>();
      const uniqueMentions = allEntityMentions.filter((m) => {
        // A document's own title (or a bare "Sermon #12" label) is not a
        // project or event; on a corpus of documents those were most of the
        // entity layer. See isDocumentTitleMention.
        if (isDocumentTitleMention(m, node)) return false;
        const key = m.name.trim().toLowerCase();
        if (seenNames.has(key)) return false;
        seenNames.add(key);
        return true;
      });

      await writeContentIndex(
        node,
        ownerId,
        indexed.model,
        summary,
        uniqueMentions,
        persistedText,
        tableSchemaDigest,
        rowVersion,
        seenWork,
      );

      // ─── chunked retrieval index ─────────────────────────────────────
      await writeRetrievalChunks(node, ownerId, rawBody, tableProfilePieces);

      // ─── entity reconciliation ───────────────────────────────────────
      // Retrieval-only docs skip this entirely: no entity rows, no
      // `mentioned_in` edges — L4 stays empty for them.
      const entityIdByName = retrievalOnly
        ? new Map<string, string>()
        : await reconcileEntities(node, ownerId, uniqueMentions);

      // ─── relation pass (entity↔entity edges → knowledge graph) ───────
      // Runs whenever the deep-extraction tier is on, independent of whether
      // any facts were found — a document can establish relationships
      // ("Sarah works_at Lister") without a fact worth storing. Edges stamp
      // source_node_id + confidence so a relation is citable + auditable, and
      // are rebuilt-keyed-by-node: delete this node's prior relation edges
      // (the only edges that carry source_node_id) then re-insert, so a
      // re-extract REPLACES rather than appends — and a doc that no longer
      // yields a relation has its stale edge cleared.
      //
      // A reused summary (a table's cell commit or new title, A10 #7) made no
      // relations: its edges are the ones the summary's own pass made, and
      // stay. Rebuilding from an empty list used to drop them.
      if (params.extract_facts !== false && !retrievalOnly && !parsed.reused) {
        await processRelations(node, ownerId, parsed, entityIdByName);
      }

      // ─── fact extraction pass ────────────────────────────────────────
      // Retrieval-only docs never persist facts (L4 skip).
      if (params.extract_facts === false || retrievalOnly || parsed.facts.length === 0) {
        // A real answer with no facts: the document no longer states any of
        // the ones it did, so they retire like any fact a re-extract does not
        // re-assert (see retiresOnNoFacts for when it is NOT a real answer).
        if (
          retiresOnNoFacts({
            extractFacts: params.extract_facts,
            retrievalOnly,
            facts: parsed.facts.length,
            reused: parsed.reused,
            summary: parsed.summary,
          })
        ) {
          await retireUnassertedFacts(ownerId, node.id);
        }
        await stampExtractCompleted(node, modelCutsGone);
        void bumpWorkerUsage(worker.id);
        return;
      }

      const tally = await processFacts(node, ownerId, worker, params, parsed, entityIdByName, {
        startedAt,
      });

      console.log(
        `[extractor]   → facts: ADD=${tally.ADD} UPDATE=${tally.UPDATE} DELETE=${tally.DELETE} NOOP=${tally.NOOP} retired=${tally.retired}`,
      );

      await stampExtractCompleted(node, modelCutsGone);
      void bumpWorkerUsage(worker.id);
    },
  );
}

/** Final step of a fully-successful extraction pass. The already_extracted
 *  skip guard requires this marker IN ADDITION to summary+embedding, so a
 *  pg-boss retry after a partial failure (chunks/entities/relations/facts)
 *  re-runs instead of skipping. A fact pass that deferred the rest of its
 *  candidates (the cost cap's pace, the time share, or the provider's "not now") still
 *  stamps: the read is done, and `data.extract_incomplete`
 *  (`facts_deferred`) says facts are still to come from their own job. Deliberately a plain jsonb merge with
 *  no version condition: a user edit clears summary/embedding, and the guard
 *  is a conjunction, so a stale stamp can never suppress the edit's
 *  re-extract. Drops a terminal-skip stamp left by an earlier pass that found
 *  nothing to read (@mantle/db extract-exempt.ts). A file gets `read_by` in
 *  the same write: the core reader of its type and that reader's version
 *  (@mantle/files read-stamp.ts), so a newer reader shows it as stale.
 *  The cuts the readers said in this read go on in the same write
 *  (`read_cut`, readCutStampSql). */
async function stampExtractCompleted(
  node: typeof nodes.$inferSelect,
  /** The model's cuts of an earlier read that go (MODEL_READ_CUT_REASONS):
   *  both when the model read all of the text this time (an edited page
   *  that is short now), the other one when this read says its own. */
  modelCutsGone: readonly string[],
): Promise<void> {
  const stamp = {
    extract_completed_at: new Date().toISOString(),
    ...(node.type === 'file'
      ? { read_by: readByStampOf((node.data ?? {}) as Record<string, unknown>, node.title) }
      : {}),
  };
  await db
    .update(nodes)
    .set({
      data: sql`((${nodes.data} - 'extract_skipped' - 'extract_parked') || ${JSON.stringify(stamp)}::jsonb${readCutStampSql()})${sql.join(
        modelCutsGone.map((k) => sql` #- array['read_cut', ${k}::text]`),
        sql``,
      )}`,
    })
    .where(eq(nodes.id, node.id));
  await notifyReadPartial(node);
}

// bumpAgentUsage was removed when the extractor moved to ai_workers.
// Use bumpWorkerUsage from @mantle/db instead.

// Public surface kept where it always was: the queue imports extractNode, the
// chat test and tracing import chatComplete / the prompt from './extractor'.
export { chatComplete } from './extract/model';
export { DEFAULT_EXTRACTOR_PROMPT } from './extract/prompts';
