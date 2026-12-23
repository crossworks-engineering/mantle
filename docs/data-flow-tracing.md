# Tracing data through the 6-layer memory core

How to verify, by hand, that a piece of content landed where it should,
from the raw `nodes` row all the way through summary, embedding, facts,
entities, and the trace trail. Written for an operator (or a future
Claude session) sitting in front of the running dev stack who needs to
answer _"I sent X in, did the system actually digest it, and if not,
where did it stall?"_

Companion to [`memory.md`](./memory.md) (what the six layers _are_),
[`observability.md`](./observability.md) (the trace model), and
[`journey.md`](./journey.md) (the action→layer map + the `/debug/journey`
screen). This file is the **operational** counterpart: the exact queries.

One-shot tracer: [`scripts/trace-node.sh <node-id>`](../scripts/trace-node.sh)
runs everything below for a single node. Read this doc to understand what
it's showing you.

---

## 1. Connecting to the database

The dev stack runs Postgres in a Docker container named `mantle_dev_pg`
(db `postgres`, user `postgres`, see `docker-compose.dev.yml`). Two ways in:

```bash
# One-shot query (use this for scripted / non-interactive tracing):
docker exec mantle_dev_pg psql -U postgres -d postgres -c "select count(*) from nodes;"

# Interactive shell (bun run infra:psql uses -it; only works in a real terminal):
docker exec -it mantle_dev_pg psql -U postgres -d postgres
```

From the host you can also reach it on `127.0.0.1:54323` if you have a
local `psql` (`-h 127.0.0.1 -p 54323 -U postgres -d postgres`), but the
`docker exec` form needs nothing installed and always matches the
container's version.

**Read-only discipline.** Tracing is observation. Stick to `select`.
The only write you ever need for verification is re-firing a single
node's pipeline (§6), and that's a `pg_notify`, not a row mutation.

---

## 2. Mental model: which layers are per-entry

The six memory layers don't all populate per ingested item. Split them:

| Layer                    | Per-entry?             | Where it lands                                                                         |
| ------------------------ | ---------------------- | -------------------------------------------------------------------------------------- |
| L6 `content_store`       | ✅ yes                 | `nodes` + specialised table (`emails`, `telegram_messages`, `secrets`, …)              |
| L5 `content_index`       | ✅ yes                 | columns on `nodes`: `data.summary`, `embedding`, `data.entities`, `search_tsv`, `tags` |
| L4 `profile` (facts)     | ✅ yes                 | `facts` (rows with `source_node_id` = the node)                                        |
| Graph axis               | ✅ yes                 | `entities` + `entity_edges` (relation `mentioned_in`, **entity → node**)               |
| L1 `persona`             | ❌ conversation-driven | `agents.system_prompt` + `agents.persona_notes`                                        |
| L2 `recent_turns`        | ❌ conversation-driven | `telegram_messages` / `assistant_messages`                                             |
| L3 `conversation_digest` | ❌ conversation-driven | `nodes` of type `note`, tag `conversation-digest`                                      |

So tracing **an ingested item** = checking L6 → L5 → L4 → graph, plus the
trace trail. L1–L3 are about dialogue, not document ingest; trace those
separately when debugging the responder.

The whole per-entry flow hangs off one trigger: a `nodes` INSERT fires
`pg_notify('node_ingested', <id>)`, the extractor (`server/api`) picks it
up, and writes L5 + L4 + graph. Every step is mirrored into a `traces`
row.

---

## 3. The footprint trace (query by query)

Substitute the node id for `$N`. Or just run
`scripts/trace-node.sh $N`.

### L6: content_store

```sql
-- core node
select type, title, path, tags, created_at,
       (updated_at > created_at) as touched_by_extractor
from nodes where id = '$N';

-- specialised table (whichever applies)
select from_addr, has_attachments, length(body_text) from emails where node_id = '$N';
select filename, mime_type, size_bytes from email_attachments where file_node_id = '$N';
select direction, text from telegram_messages where node_id = '$N';
```

`touched_by_extractor` (updated_at > created_at) is a quick "did anything
run after insert" tell.

### L5: content_index

```sql
select left(data->>'summary', 120)                       as summary,
       data->>'summary_model'                            as model,
       case when embedding is null then null
            else vector_dims(embedding) end              as emb_dims,
       jsonb_array_length(coalesce(data->'entities','[]')) as n_entities,
       (search_tsv is not null)                          as has_tsv
from nodes where id = '$N';
```

Healthy: `summary` non-empty, `emb_dims = 768`, `n_entities ≥ 1`,
`has_tsv = t`. (**768, not 1536**: the memory core migrated to local
EmbeddingGemma-300m on 2026-05-31; every `vector` column is now
`vector(768)`. See [`embeddings.md`](./embeddings.md).) **Watch the
empty-string trap**, `data->>'summary'` can
be `''` (key present, value blank) which is _not_ NULL. Always check the
text, or wrap in `nullif(data->>'summary','')`.

### L4: profile (facts)

```sql
select kind, content, confidence,
       (embedding is not null) as emb,
       (entity_id is not null) as linked
from facts where source_node_id = '$N' order by kind;
```

Each fact should be embedded (`emb = t`) and usually entity-linked.
`kind` ∈ `factual | episodic | semantic | preference`.

### Graph: entity edges

```sql
-- Edges point ENTITY → NODE with relation 'mentioned_in' (this is the
-- only relation in use today; all edges are this shape).
select e.kind, e.name
from entity_edges ed join entities e on e.id = ed.source_id
where ed.target_id = '$N' and ed.relation = 'mentioned_in';
```

Edge count should match `n_entities` from L5.

### Observability: the trace trail

```sql
select kind, status, coalesce(data->>'disposition','-') as disposition,
       cost_micro_usd, tokens_in, tokens_out, step_count, started_at
from traces where subject_id = '$N' order by started_at;

-- steps of the latest extractor_run
select s.name, s.kind, s.status, coalesce(s.meta->>'model','') as model
from trace_steps s join traces t on t.id = s.trace_id
where t.subject_id = '$N'
  and t.started_at = (select max(started_at) from traces
                      where subject_id = '$N' and kind = 'extractor_run')
order by s.started_at;
```

A healthy extractor run is 8 steps:
`llm_extract → embed_batch → update_index → reconcile_entities →
(embed_batch × N) → process_facts`. A text past 24,000 characters has one
`llm_extract` step for each window (its input says `part` and `parts`),
then one `llm_summary` step, before the rest.

---

## 4. Signature guide: reading the result

Three outcomes you'll see, and how to tell them apart at a glance:

| Signature                                                                                                                                 | What it means                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extractor_run` **success** + summary set + facts > 0 + edges > 0                                                                         | **Healthy.** Content reached the memory core.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `extractor_run` **skipped**, disposition `body_too_short`                                                                                 | Declined, by design. < 20 chars of body, an unsupported file type or a title-only node. 0 facts/edges expected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `extractor_run` **skipped**, disposition `no_text_layer`                                                                                  | A scanned/image-only PDF whose OCR fallback also produced nothing (no/unwired vision worker, or a blank scan). Look for a preceding `photo_ingest` (`mode=pdf_ocr`) trace showing the rasterize + vision attempt. 0 facts/edges.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `extractor_run` **skipped**, disposition `pdf_unreadable`                                                                                 | The render in the parser failed (`POST /pdf/rasterize`), which says nothing final about the document: the parser busy, or a first `timeout` or `crashed` for these bytes. Not terminal: the drain retries it. `details.error` has the message; the `rasterize_pdf` step on the preceding `photo_ingest` trace has it too, with the parser's code. The second failure of the same bytes is `document_unreadable`.                                                                                                                                                                                                                                                                         |
| `extractor_run` **skipped**, disposition `pdf_too_large`                                                                                  | A textless PDF the parser refused as too large to render (`too_large`): every page past the canvas limit (`MAX_RENDER_PIXELS` in `packages/files/src/rasterize.ts`; only a page bigger than the PDF spec allows gets there), or drawing nothing once an embedded image past `PDF_MAX_IMAGE_PIXELS` (75 M pixels, as the PDF declares them) is dropped; or a file over 256 MB. Terminal (`data.extract_skipped`): the same bytes give the same answer. `details.error` names the pages and why. An over-cap image on a page with other content is not a skip: pdfjs drops that one image and the rest of the page still reads.                                                            |
| `extractor_run` **skipped**, disposition `document_unreadable`                                                                            | A verdict on the document: the parser failed on the same bytes twice in the same job (`too_large`, `timeout` or `crashed`: a document past a cap, too slow, or one that ran the parser container out of memory), or a reader refused them at the first read (`failed`, `unsupported`, `bad_request`; not a PDF's first verdict, whose OCR and password paths go on from the title). `details.parser_code` names which. Terminal (`data.extract_skipped`), so the drain does not pick it up again; `details` carries the parser's code and a plain hint. A parser that is only busy or restarting never gets here: the extract job fails and pg-boss retries it ([parser.md](parser.md)). |
| `extractor_run` or `pipeline_run` **skipped**, disposition `read_stopped_runner`                                                          | The read of the file's bytes began 3 times (`READ_STOPS_MAX`) and the runner process died in each one: a stalled event loop the autoheal sidecar restarted, an out-of-memory kill, a crash. The file is on hold: no extract and no pipeline run of these bytes starts, whatever sends the job again (a retry, the dead letters re-driven on a start, a drain). `details.stops` has the count. Terminal for an extract (`data.extract_skipped`); the count is `data.parser_failures["runner:<sha256>"]`. New bytes or a reindex give the file a new try (`server/api/src/agent/extract-read-stops.ts`).                                                                                   |
| `extractor_run` **skipped**, disposition `already_extracted`                                                                              | Declined; node already had `data.summary` + `embedding`. Re-fires no-op.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `extractor_run` **skipped**, disposition `unsupported_media`                                                                              | An audio/video file: stored + playable, deliberately not indexed. A transcript exists only if `video_ingest` was run on it (look for a page with `transcriptSource`). 0 facts/edges expected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `extractor_run` **skipped**, disposition `no_parser`                                                                                      | A file of a type with a reader whose bytes are not that type (a renamed CAD or DWF file, a damaged legacy sheet). 0 facts/edges expected. A type no reader takes is a `success` with a `default_text` step (docs/parser.md, "A file no reader takes"); older traces have `no_parser` for it.                                                                                                                                                                                                                                                                                                                                                                                             |
| `extractor_run` **success** but summary **empty** + 0 facts                                                                               | **Silent miss.** The LLM ran (cost was spent) but its output couldn't be used, historically a JSON-parse failure where the model appended prose after the object (fixed in `extractor-parse.ts`, but the _signature_ is the diagnostic). Check the agent console for `[extractor] LLM returned non-JSON`.                                                                                                                                                                                                                                                                                                                                                                                |
| `extractor_run` **success**, summary set, entities > 0, fewer facts than candidates + `process_facts` step **skipped** (`facts_deferred`) | **Facts deferred, not dropped.** The per-run budget (`extract_cost_cap_micro_usd`) was spent, the pass used its time share, or the provider said "not now" on a classify call, so the rest of the candidates went to a facts job of their own (`data.extract_incomplete.reason = 'facts_deferred'` until it ends). Look for the later `extractor_run` with `data.source: 'facts_deferred'`. A cap of `0`/negative means _unlimited_. Nothing to recover by hand.                                                                                                                                                                                                                         |

> **Known observability gap:** the silent-miss case records a `success`
> trace, not `error`/`skipped`, so it's invisible in `/traces`, only the
> console log betrays it. A future improvement is to mark empty-output
> runs distinctly.

---

## 5. Baseline snapshot

Before injecting a test entry, capture "normal" so you can spot the delta:

```sql
select 'nodes by type' as scope, type::text as k, count(*)::text as n from nodes group by type
union all select 'facts by kind', kind::text, count(*)::text from facts group by kind
union all select 'totals','entities', count(*)::text from entities
union all select 'totals','entity_edges', count(*)::text from entity_edges
union all select 'totals','traces', count(*)::text from traces
order by scope, k;
```

To find the entry you just sent, sort by recency:

```sql
select id, type, title, created_at,
       (nullif(data->>'summary','') is not null) as has_summary,
       (embedding is not null) as has_embedding
from nodes order by created_at desc limit 10;
```

---

## 6. Re-running extraction on ONE node (safely)

To re-test the pipeline on a node that already exists (e.g. after a code
fix), re-fire its trigger, **for that single node only**:

```sql
select pg_notify('node_ingested', '<node-id>');
```

The extractor re-runs _iff_ the node is still eligible: the
already-extracted guard is `if (data.summary && embedding)`, and an
**empty-string summary is falsy**, so a node that previously silent-missed
is re-processed. A node with a real summary will skip
(`already_extracted`), clear `data.summary` first if you truly need to
force it.

> **Do NOT confuse this with a backlog.** `pg_notify('node_ingested', id)`
> is one node. A full re-process of history is
> `bun run --cwd server/web extract:backfill`, that one _does_ sweep old content
> (and spend LLM budget). Never run the backfill to test a single change.
> Old **emails** are never re-pulled by anything short of the IMAP cursor
> resetting; restarting the stack does not re-ingest mail.

---

## 7. Gotchas worth remembering

- **The agent must run the code you're testing.** The dev stack runs from
  the **main** worktree, and a watch mode may not reload
  workspace-package (`packages/*`) changes. After editing a package or
  merging, **restart `server/api`**: otherwise you're tracing stale code.
- **New deps need `bun install` in the worktree the stack runs from**
  (main), then a restart, before a dynamically-imported parser resolves.
- **Empty string ≠ NULL** for `data.summary` (see §3). This trips up
  "has it been extracted?" checks constantly.
- **Edge direction is entity → node** (`mentioned_in`). Querying
  `source_id = node` finds nothing; the node is the `target_id`.
- **Emails get an `extractor_run` trace but no `content_ingest` trace**,
  the IMAP path doesn't call `recordIngest`. So the node-biography anchor
  is absent for mail; `extractor_run` is the only trace.
- **Attachments are real `file` nodes** under `inbox.<user>.attachments`,
  linked back via `email_attachments.file_node_id`. They extract through
  the same path as any file (PDF via pdf-parse, Word via mammoth, Excel
  via exceljs). A **scanned / image-only PDF** (no text layer) is
  read page by page by the Scan reader, every page, a `photo_ingest`
  trace with `data.mode='pdf_scan'` (one `extract_scan_reader` step a
  page; docs/ai-workers.md, "Scanned PDFs outside a book"); only if it
  reads no text does the extractor record `skipped: no_text_layer`. Standalone **photos** still go through the
  image vision path (`isImageNeedingVision`).
