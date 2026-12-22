# Memory benchmarks (LoCoMo, LongMemEval, the plant set)

`bun run --cwd server/api bench:memory` scores the memory core on the two public long-term
memory benchmarks, end to end, through the shipped code: ingest, extraction,
retrieval, an answer and a judge. [recall-eval.md](recall-eval.md) measures
retrieval on your own gold set; this measures whole answers on public data,
so the number sits next to other memory systems'.

The same command runs a third set, made for business content: the
[plant set](#the-plant-set), 36 fixed cases on a made-up plant. Run it before
and after any change to retrieval.

Code: [`server/api/src/bench/`](../server/api/src/bench/).

## What a run does

Each haystack (a LoCoMo conversation; a LongMemEval question's history) gets
its own scratch database, cloned from one migrated template, so every
haystack is a fresh memory core. In a child process per haystack:

1. **Seed.** A memory core owner with its Admin workspace, the OpenRouter key, an
   `extractor` worker, the embedding config and a responder with the default
   memory settings, as the Admin workspace's assistant (an assistant in no
   workspace has nothing to answer in, and the context loader refuses it).
   No decider worker, so retrieval is deterministic.
2. **Ingest.** Each session becomes a note titled and headed with its date
   (the extractor reads only title and body, and resolves "yesterday" against
   a date it can see). `created_at` is set to the session date. Then
   `extractNode` runs on each note: the same code the extract queue runs.
3. **Answer.** `loadConversationContext` retrieves for the question. The
   memory blocks are rendered by `buildChatMessages`, exactly as the
   responder would see them (facts, items, relations, passages, digests, the
   corpus map). One call to the answer model, with our answer prompt
   ([`prompts.ts`](../server/api/src/bench/prompts.ts)) and the question date.
4. **Judge.** The published judges: Mem0's LoCoMo judge (Apache-2.0) and
   LongMemEval's official per-type checks (MIT). The judge grades the final
   "Answer:" line.

Accuracy counts every attempted question. An error or an unreadable verdict
counts as wrong.

## Running it

Run it on the workstation against a throwaway Postgres, never a memory core's. It
creates and drops only databases named `mantle_bench_*` and `mantle_scratch_*`,
but it needs a superuser to do that.

```bash
docker run -d --name bench-pg -e POSTGRES_PASSWORD=pw -p 55441:5432 \
  -v "$PWD/infra/postgres/init:/docker-entrypoint-initdb.d:ro" pgvector/pgvector:pg18
cd server/api
BENCH_PG_ADMIN_URL=postgres://postgres:pw@localhost:55441/postgres \
BENCH_OPENROUTER_API_KEY="$(cat ~/.config/mantle-bench/openrouter.key)" \
bun run bench:memory --dataset=locomo --download --haystacks=1 --questions=20 --max-usd=2
```

| Flag                                        | Meaning                                                                                                                                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--dataset=locomo\|longmemeval\|plant`      | Required. `plant` is [the plant set](#the-plant-set).                                                                                                |
| `--download`                                | Fetch the data file to `~/.cache/mantle-bench/data/` when missing.                                                                                   |
| `--dry-run`                                 | Print the plan and a cost estimate; no database, no model call.                                                                                      |
| `--ingest-only`                             | Ingest and extract, ask nothing (with `--keep-db`: inspect facts).                                                                                   |
| `--haystacks=N` `--questions=N`             | The first N haystacks; the first N questions of each.                                                                                                |
| `--per-category=N`                          | Up to N questions of each category, in file order (LongMemEval).                                                                                     |
| `--only=id,id`                              | Only these haystacks.                                                                                                                                |
| `--max-usd=N`                               | Hard spend cap (default 1). Checked during ingest and per question.                                                                                  |
| `--answer-model` `--judge-model`            | Default: AMB's published pair (Gemini 3.1 Pro, Gemini 2.5 Flash Lite).                                                                               |
| `--extractor-model` `--embedding-model`     | Default: the memory core's shipped defaults.                                                                                                               |
| `--concurrency=N` `--extract-concurrency=N` | Haystacks in parallel (2); notes extracted in parallel (4).                                                                                          |
| `--out=DIR` / `--resume=DIR`                | Where results go; resume skips haystacks already written there.                                                                                      |
| `--keep-db`                                 | Keep the scratch databases for inspection.                                                                                                           |
| `--memory-config='{"chunk_limit":20}'`      | The responder's retrieval limits (`chunk_limit`, `content_hit_limit`, `fact_limit`, ...); default: the code's.                                       |
| `--answer-prompt=infer\|strict`             | `infer` (default) lets the model reason from what the memory says; `strict` (runs A, A2) makes it say so when the answer is not stated.              |
| `--snapshot=NAME`                           | Keep each haystack's ingested database as `mantle_bsnap_NAME_<haystack>`; when it already exists, answer on a copy of it instead of ingesting again. |
| `--retrieve-only`                           | Retrieve and record the context and the evidence check; no answer, no judge (costs only the query embeddings).                                       |

**Comparing retrieval changes.** Extraction is a model call, so two fresh
ingests of the same data differ, and a small retrieval change drowns in that
noise. Make one snapshot (`--snapshot=lc1` on the baseline run), then run every
variant with the same `--snapshot=lc1`: the runs differ only in the code under
test, and pay no extraction. `--retrieve-only` on a snapshot measures evidence
reach for the whole dataset in minutes, for next to nothing; spend on answers
only for the variants that reach further. A snapshot holds the schema of the
code that made it: make a new one after a migration. Drop old ones with
`drop database` on the benchmark server (they are named `mantle_bsnap_*`).

Output: `results.jsonl` (one line per question: the exact memory context the
answer model got, its full response, the judge's text), `summary.json` and
`report.md`.

**Why an answer is wrong.** Both datasets label which sessions hold each
answer. Each result records how many of those sessions reached the context,
by note title (`evidence_found`), and whether the answer said the memory
lacked it (`said_missing`). The report splits the wrong answers:

- **retrieval miss:** a session holding the answer never reached the
  context. Fix retrieval.
- **answer miss:** every such session reached the context and the answer
  was still wrong. Fix the answer prompt or model, or the gold is wrong.

The title check is a lower bound: facts carry no title, so a session that
reached the context only as facts counts as not found. Read the saved
context for the cases that matter.

**Manual runs only.** Every run spends real money; nothing schedules it
(cost-safety rule). Estimates at the default models: a full LoCoMo run is
about \$49, nearly all of it the answer model (about \$10 with a Flash Lite
answer model); one conversation with 20 questions is under \$1.

## Reading a number

The AMB leaderboard ([vectorize-io/agent-memory-benchmark](https://github.com/vectorize-io/agent-memory-benchmark))
publishes runs with the same answer and judge models: LoCoMo, Hindsight 92.0%
at about 36k context tokens per question and a hybrid-search baseline 79.1%;
LongMemEval-S, Hindsight 94.6% and the baseline 74.0%. Their answer prompt
differs from ours, and a sample run is not a full run. The report prints
those references and our context size beside our score: our per-turn memory
context is bounded (about 22k characters, near 6k tokens), a far smaller
budget than theirs.

Known limits:

- The extractor read at most 8,000 characters of a note's body in the runs
  recorded here (24,000 on 2026-11-28, the first and the last part of a
  longer one; since the windows, all of it up to 1,000,000). No LoCoMo
  session is that long (the longest is about 7,500); many LongMemEval
  sessions are, so their tails reach retrieval only as passages.
- Recency ranking decays against the real clock, not the question date. All
  benchmark sessions are years old, so the decay is nearly flat across them.
- A single call answers each question (AMB's "rag" mode). The responder's
  own tools (search, read a note) are not used.

## The plant set

`--dataset=plant` is a fixed eval on business content: 70 made-up items of an
invented refinery and 36 fixed cases. Nothing in it is real: no client, no
real document, no real person. It needs no download. It answers one question:
did a change make retrieval better or worse?

Code: [`server/api/src/bench/plant/`](../server/api/src/bench/plant/). The
documents are in `docs.ts`, `long-docs.ts` and `equipment.ts`, the cases in
`cases.ts`, the measures in `score.ts`.

### The corpus

| Kind                      | What                                                                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Pages                     | procedures and change records, with headings; one long manual                                                                 |
| Files                     | datasheets, inspection reports, monthly reports, as a read Word file gives them (plain text, no headings); one long procedure |
| Notes                     | a shift log, mails, minutes                                                                                                   |
| Tables                    | the equipment list and the drawing register, with rows                                                                        |
| File with a file database | the line list                                                                                                                 |

Two workspaces. `Plant` holds the plant's items. `Contracts` holds three
commercial items. The member who asks most cases is a user of `Plant` only.

Planted on purpose: tags and document numbers with close neighbours
(`P-101`, `P-101A`, `P-101B`; `DS-0417` and `DS-0471`); sibling reports whose
body never names the vessel or the month, only the title does; exact copies
of one passage in several items; two documents of more than 30,000
characters, each with one answer after character 8,000 and one after
character 24,000.

### The cases

| Group        | Cases | What it shows                                            |
| ------------ | ----- | -------------------------------------------------------- |
| `exact`      | 6     | a tag or a document number with close neighbours         |
| `title`      | 4     | a passage that makes sense only with its document title  |
| `duplicate`  | 2     | the same passage must not fill the top results twice     |
| `long`       | 4     | an answer after character 8,000 or 24,000                |
| `rows`       | 4     | an answer that is a row of a Table or of a file database |
| `multi`      | 5     | several documents, or "what do we have on X"             |
| `followup`   | 2     | a follow-up after message 20 of a chat                   |
| `access`     | 3     | a member and a workspace they may not read               |
| `none`       | 4     | the right result is "not in memory"                      |
| `paraphrase` | 2     | other words than the document; controls                  |

Each case has a question, the login that asks it, its gold documents, the
text of the gold passage where there is one, a gold answer and the strings a
right answer must hold.

### What is measured

Each case runs two steps, as the login that asks it, inside that login's
workspace:

- **The automatic context.** `loadConversationContext`, called as a workspace
  assistant's turn calls it, with the lean budget (8 passages, 5 items, 10
  facts) and 3 chat digests of the member's own thread, which is what a
  workspace assistant ships with.
  Is every gold document among the passages or the items? Is the gold
  passage among the passages?
- **The retrieval step.** The passage search (`searchChunks`) with the
  question as the query. The rank of the gold passage gives recall at 1, 3,
  5, 8 and 10.

With them: passages that repeat the text of an earlier one (in the top 8 of
the search, and in the context), results from a workspace the asker may not
read (it must be 0, the corpus map included), the time of each step, and the
spend. Without `--retrieve-only`, one answer call and the bench's own judge
(the LongMemEval checks) give a second number, and a plain check says if the
answer holds the must-hold strings.

A `none` case has no right result at the retrieval level: only the answer is
judged. A case whose gold passage is in no passage of its gold document is
reported as BROKEN: fix the case, not the product.

### Running it

On a throwaway Postgres of your own, never one that another memory core or another
run uses: a workspace read logs in as a role of the whole server, and the run
sets that role's password.

```bash
cd server/api
BENCH_PG_ADMIN_URL=postgres://postgres:pw@localhost:55441/postgres \
BENCH_OPENROUTER_API_KEY="$(cat ~/.config/mantle-bench/openrouter.key)" \
bun run bench:memory --dataset=plant --answer-model=google/gemini-3.5-flash-lite \
  --snapshot=plant1 --retrieve-only
```

The first run ingests (about USD 0.13, 3 minutes) and keeps the snapshot.
Each later run with the same `--snapshot` takes about 40 seconds and costs
less than one cent (the 36 query embeddings and the digests of two chats).
Leave out `--retrieve-only` for answers and the judge (about USD 0.07 with
the Flash Lite answer model; pass it, the default answer model costs five
times more). The estimate the run prints before it starts is about 2.5 times
too high for this set.

The snapshot holds the database, not the files of the Tables and the file
databases: they are in `<out>/store` of the run that made it. Copy that
folder into the `--out` folder of each later run before it starts
(`cp -a <first-out>/store <out>/`). Without it the rows of the Tables and of
the line list do not reach the context, and the `rows` cases score lower.

`results.jsonl` holds, for each case, the measures (`plant`) and what the
search step found (`plant_found`: item, passage number, distance), to read a
miss.

| Flag                                   | Meaning                                                                                              |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `--cases=x1,t3`                        | Only these cases.                                                                                    |
| `--memory-config='{"digest_limit":0}'` | Over the plant defaults (`chunk_limit` 8, `content_hit_limit` 5, `fact_limit` 10, `digest_limit` 3). |
| `--baseline=DIR/summary.json`          | Adds "won, lost, rank moved" against an earlier run, case by case.                                   |
| `--rerank=FILE` `--rerank-pool=N`      | A rerank step for the retrieval step: see below. Off by default.                                     |
| `--reranker=MODEL`                     | The brain's own reranker worker on this model (packages/search): see below. Off by default.          |

**Before and after a change.** A change at search time (ranking, the keyword
side, the cut): run both sides on one snapshot, and pass the first run's
`summary.json` as `--baseline`. A change at ingest time (what a passage
vector holds, the extractor's cut): each side needs its own ingest and its
own snapshot.

**How steady the numbers are.** On one snapshot, every retrieval number is
the same from run to run. Between two ingests of the same code, the passages
and their vectors are the same (they come from the text alone), and the
search ranks were equal in 35 of 36 cases (one moved by one place: the
description of a Table is written by a model). The summary and the facts
come from a model, so "context right" moved by 2 cases between two ingests.
The judged number moves by 1 or 2 cases between two runs on one snapshot
(the answer model). So: for a change at search time, read every number, on
one snapshot. For a change at ingest time, read the search numbers first.

The run brings the table statistics up to date (`ANALYZE`) before it asks.
The keyword side of the search reads which words are rare from those
statistics. Autovacuum keeps them current on a box; a bench database is
asked seconds after its ingest, and without this step 10 of 36 cases changed
rank with the moment the snapshot was made.

**A rerank step.** `--rerank=FILE` names a module whose default export takes
the question and the passages the search found (a pool of `--rerank-pool`,
default 30) and returns their ids, best first:

```ts
import type { Reranker } from '../server/api/src/bench/plant/score';

const rerank: Reranker = async ({ query, passages }) => {
  // Call a rerank model here. Return passage ids, best first.
  return passages.map((p) => p.id);
};
export default rerank;
```

The recall numbers are then those of the reranked list, and the report shows
the time of the step. The bench ships no rerank module, and a module reaches
the retrieval step only. To measure the product's own step, on the context
and the retrieval step both, pass `--reranker=MODEL` instead: the bench
brain then has an enabled `reranker` worker on that model (its pool is
`--rerank-pool`, default 30), and the run prints the step's calls, cost and
time.

### Baseline

Recorded on 2026-11-28, on the code of v0.712.46, one full run with a fresh
ingest. Models: `google/gemini-3.5-flash-lite` (extractor and answers),
`google/gemini-2.5-flash-lite` (judge), `openai/text-embedding-3-large` at
768 dimensions. The file is
`server/api/src/bench/plant/baseline-v0.712.46.json` (pass it as
`--baseline`).

| Group        | Cases | R@1   | R@3   | R@8   | Context right | Repeats, search | Repeats, context | Judged right |
| ------------ | ----- | ----- | ----- | ----- | ------------- | --------------- | ---------------- | ------------ |
| `exact`      | 6     | 6/6   | 6/6   | 6/6   | 6/6           | 1               | 1                | 6/6          |
| `title`      | 4     | 0/4   | 0/4   | 3/4   | 4/4           | 2               | 2                | 4/4          |
| `duplicate`  | 2     | 2/2   | 2/2   | 2/2   | 2/2           | 3               | 3                | 2/2          |
| `long`       | 4     | 2/4   | 4/4   | 4/4   | 4/4           | 0               | 0                | 3/4          |
| `rows`       | 4     | 2/4   | 3/4   | 4/4   | 3/4           | 0               | 0                | 1/4          |
| `multi`      | 5     | 3/5   | 4/5   | 5/5   | 2/5           | 2               | 2                | 3/5          |
| `followup`   | 2     | 0/2   | 0/2   | 1/2   | 0/2           | 0               | 0                | 0/2          |
| `access`     | 3     | 1/1   | 1/1   | 1/1   | 3/3           | 0               | 0                | 3/3          |
| `none`       | 4     | n/a   | n/a   | n/a   | n/a           | 1               | 1                | 4/4          |
| `paraphrase` | 2     | 2/2   | 2/2   | 2/2   | 2/2           | 2               | 0                | 2/2          |
| **all**      | 36    | 18/30 | 22/30 | 28/30 | 26/32         | 11              | 9                | 28/36        |

No result came from a workspace the asker may not read (0 in 36 cases, the
corpus map included). The search step took 19 ms a case and the automatic
context 655 ms a case, on a bench host with a local Postgres. The run took
271 seconds (ingest 162) and cost USD 0.20 (ingest 0.13, answers 0.07, judge
under 0.01).

The 9 cases that do not pass, and what each shows:

| Case       | Shows                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t1`       | A passage that needs its title is not in the top 10 of the search. The 3 other `title` cases are at rank 4, 7 and 8: none in the top 3.           |
| `d1`, `d2` | Exact copies of one passage take 2 and 1 extra places in the top 8.                                                                               |
| `r1`       | The equipment list does not reach the context. For the 3 other `rows` cases the Table or the file is there, but its rows are not: 1 of 4 answers. |
| `m1`       | "What do we have on the P-101 pumps": 2 of 6 documents in the context.                                                                            |
| `m2`, `m5` | One of two documents is missing from the context.                                                                                                 |
| `f1`       | A 3 word follow-up: the datasheet of the pump of the earlier turns does not reach the context.                                                    |
| `f2`       | A question about message 1 of a long chat. The digest of the chat is in the context and names the report; the report itself is not fetched.       |

The `long` cases pass at the search step (the passages cover the whole
document), but the facts hold the answer for 0 of 4.

### After F2 and F7 (2026-11-28)

Three changes of the passage search, measured on the plant set: a tag of the
query (`P-101`, `DWG-0042-R3`) matches as one term (audit F2, `queryTags` and
`tagMatchSql` in `packages/search/src/keyword-query.ts`); a passage vector is
made from the item title and the heading with the text, on a new read, a
refold that rewrites the passages and an embedding rebuild (audit F7,
`passageEmbedText` in `packages/embeddings`); old passages keep their vector
until then; and exact copies take one place in the result (audit
F7, `oneIdPerText` in `packages/search/src/rrf.ts`).
Retrieval only, on two ingests of the same corpus (the title change needs
its own ingest):

| Group        | R@1 before | R@1 after | R@3 before | R@3 after | R@8 before | R@8 after | Repeats, search |
| ------------ | ---------- | --------- | ---------- | --------- | ---------- | --------- | --------------- |
| `exact`      | 6/6        | 6/6       | 6/6        | 6/6       | 6/6        | 6/6       | 1 to 0          |
| `title`      | 0/4        | 1/4       | 0/4        | 3/4       | 3/4        | 4/4       | 2 to 0          |
| `duplicate`  | 2/2        | 2/2       | 2/2        | 2/2       | 2/2        | 2/2       | 3 to 0          |
| `rows`       | 2/4        | 3/4       | 3/4        | 3/4       | 4/4        | 4/4       | 0 to 0          |
| `multi`      | 3/5        | 3/5       | 4/5        | 3/5       | 5/5        | 5/5       | 2 to 0          |
| `followup`   | 0/2        | 0/2       | 0/2        | 0/2       | 1/2        | 1/2       | 0 to 0          |
| **all**      | 18/30      | 20/30     | 22/30      | 24/30     | 28/30      | 29/30     | 11 to 0         |

The groups not listed (`long`, `access`, `none`, `paraphrase`) kept their
recall; their repeats in the search went to 0 too (`none` had 1,
`paraphrase` 2). Won: `t1` (from out of the top 10 to rank 7), `t2` to
`t4`, `r3` and `f2` (rank 7, was out of the top 10). Lost: `f1` (rank 5 to
9, out of the top 8) and `m1` (rank 3 to 4). "Context right" went from
27/32 to 29/32. The "before" is a new ingest of the base code; the baseline
above has 26/32 from its own ingest, because the summaries and facts are
written by a model. The repeats in the context went from 9 to 4 (the rest
come from the best passage of a fact's source, which the context loader
adds after the search). The tag change alone moved no case: on 70 items no
tag names more rows than the keyword pool, so the old arm already found
them. Its own test is `packages/search/src/passage-tags.db.test.ts`. The
search step stayed at 20 ms a case. A query `P101` does not find the text
`P-101` by the keyword arm (the other way it does).

**A rerank step on top (measured before it was built; the built step is
in "The brain's reranker" below).**
`cohere/rerank-5-fast` on OpenRouter, a pool of 30 passages, the title and
the heading with each passage. Recall at 1, 3 and 8: 26/30, 28/30, 29/30
(without it 20/30, 24/30, 29/30). All 4 `title` and all 4 `long` cases move
to rank 1; `f1` moves from rank 9 to 10. The step took 675 ms a query
(median; 792 ms at the 90th percentile, 1,511 ms at most). One call of 30
plant passages (about 900 characters each) was 8,166 tokens and USD 0.00016.

### The brain's reranker (2026-11-30)

The rerank step is in the product now: the `reranker` AI worker, on by
default (docs/ai-workers.md, "The Reranker"). The bench brain is not a
seeded brain: it has no reranker unless the run asks. `--reranker=MODEL`
gives the bench brain an enabled one on the bench key, so the automatic
context and the retrieval step run the shipped code, not a module. One new
ingest of v0.712.60 (snapshot `mr1`, USD 0.155), then four runs on it:
`cohere/rerank-5-fast`, pool 30, timeout 1.5 s, the answer and judge model
`google/gemini-3.5-flash-lite`.

| Run          | R@1   | R@3   | R@8   | Context right | Judged right | Search ms | Context ms |
| ------------ | ----- | ----- | ----- | ------------- | ------------ | --------- | ---------- |
| reranker off | 19/30 | 24/30 | 30/30 | 29/32         | 32/36        | 21        | 689        |
| reranker on  | 26/30 | 28/30 | 29/30 | 30/32         | 35/36        | 756       | 1,443      |

- Search ranks: `t1` (7 to 1), `t3`, `t4`, `l2`, `l3`, `r3` (2 or 3 to
  1), `m5` (8 to 1), `m1` (4 to 2), `f2` (7 to 2). Lost: `f1` (now rank
  10, out of the top 8). Context: won `m2`.
- Judged: won `m2`, `m5` and `f1`, lost none. Off missed `m1`, `m2`, `m5`,
  `f1`; on missed `m1`. The judged number moves by 1 or 2 between two runs
  on one snapshot, so read it with the search numbers.
- The step: 72 calls a run (the context and the retrieval step each rerank
  once a case), none failed. Median 728 ms, 90th percentile 906 ms, at
  most 1,419 ms (the judged run: 700, 867, 969). It adds about 0.75 s to
  each search and to each turn's context load.
- Cost: USD 0.01419 for 72 calls, about USD 0.0002 a call of 30 passages
  (OpenRouter's `usage.cost`). About USD 0.20 for 1,000 turns, more when
  the `search_chunks` tool searches too.
- The bench seeds no decider, so `passage_scoring` is off in these runs.

### What it does not measure

- The tools of a turn (`search_chunks`, `read_section`, `file_sql`,
  `table_sql`). A `rows` case scores if the Table or the file reached the
  context, not if the rows were read.
- The decider's passage scoring and pruning: the bench seeds no decider, so
  retrieval stays the same from run to run.
- A real reader. A file arrives with its text already read, and the file
  with a database carries a short stand-in text.
- Scale. 70 items are a fixed ruler, not a load test.
- Other languages, old and replaced content, mail and chat channels.
- The corpus map of a workspace web turn: the bench renders the map the
  loader gives.

### The chat history cases

`bun run --cwd server/api bench:history` runs 10 made-up chats through the history
part of the automatic context: the last `history_limit` messages and
`history_recall` (Jev). Nothing in them is real. The plant set's documents
are not needed and not loaded: each case is a chat and a new message.

Code: [`history-cases.ts`](../server/api/src/bench/plant/history-cases.ts)
(the chats and the answer key), [`history-score.ts`](../server/api/src/bench/plant/history-score.ts)
(the measures), [`run-history.ts`](../server/api/src/bench/plant/run-history.ts)
(the run).

| Group      | Cases | What it shows                                                   |
| ---------- | ----- | --------------------------------------------------------------- |
| `switch`   | 2     | the chat moved to another subject and the message stays there   |
| `return`   | 3     | the message goes back to a subject left earlier                 |
| `followup` | 2     | "yes, do it" or "the other one", needing an older exchange      |
| `same`     | 1     | one subject from start to end: nothing is off topic             |
| `meta`     | 1     | a summary of the chat: every exchange is needed                 |
| `short`    | 1     | three exchanges: nothing to score                               |

Each case runs as a login of the Admin workspace, with its chat recorded as
turns of the Admin assistant, and the decider seeded as a fresh memory core ships
it, with `history_recall` live and every other use off. The other memory
blocks are off (no facts, items, passages, digests or corpus map), so the
turn embeds nothing and the context is the history alone.

Measured per case: the exchanges a reply needs that the history kept and
lost, the other exchanges it kept, the history's size in tokens (3
characters a token, the decider's rate), the decider's calls and wall time.
A run takes about 30 seconds on a throwaway Postgres and costs well under
one cent.

```bash
cd server/api
BENCH_PG_ADMIN_URL=postgres://postgres:pw@localhost:55441/postgres \
BENCH_OPENROUTER_API_KEY="$(cat ~/.config/mantle-bench/openrouter.key)" \
bun run bench:history --out=/tmp/hist1
```

The chats are short next to a real one (replies of 1 to 3 sentences), so
read the token numbers as a share, not as a size.
