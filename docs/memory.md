# Mantle Memory Architecture

How Mantle holds and retrieves what it knows. This file is the durable
reference for the memory layer; companion to
[`architecture.md`](./architecture.md) which covers the system as a whole.

> **June 2026, retrieval overhaul.** The six layers (below) were always live,
> but the _read path_ that assembles them was simpler than this doc implied
> (raw-cosine top-K, no kind-weighting, no graph, no chunks). It's now been
> rebuilt: hybrid ranking, bulk-email salience, kind-aware recency, auto-chunk
> passages, entity-graph expansion, always-injected preferences, and zero-LLM
> query enrichment, all in the shared
> [`loadConversationContext`](../packages/runtime/src/agent/conversation.ts). See
> [§7](#7-the-retrieval-order-in-the-prompt) for the as-built assembly and
> [`recall-eval.md`](./recall-eval.md) for the measured before/after of each step.

Status (2026-05-19): **all six layers live end-to-end.** Every memory
tier in [§2](#2-the-six-layers) has its writer wired, its reader
wired, and tests for the load-bearing pure helpers. Specifically:

| Layer                 | Writer                                                                             | Reader                                   | Notes                                                           |
| --------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------- |
| `persona`             | `reflector` (live, with 10m→1h failure backoff) + hand-edits at `/settings/agents` | `responder`, `assistant`                 | Persona notes append-only; seed prompt editable                 |
| `recent_turns`        | telegram-poll + assistant route                                                    | responder, assistant                     | Live                                                            |
| `conversation_digest` | summarizer (live, fires on `summarize_due`)                                        | responder, assistant                     | Live                                                            |
| `profile` (facts)     | extractor (live, ADD/UPDATE/DELETE/NOOP classifier)                                | responder, assistant via vector search   | Live                                                            |
| `content_index`       | extractor (summary + entities + embedding per node)                                | responder, assistant, MCP `search_nodes` | Live                                                            |
| `content_store`       | telegram, email, files watcher, web UI, MCP                                        | by-id lookup only                        | Live for emails, telegram, files, notes, tasks, events, secrets |

A seventh capability, **agent delegation** via the `invoke_agent`
builtin, sits beside memory rather than in it: it lets a responder
hand a one-shot prompt to a specialised peer (see [architecture.md
§9b'](./architecture.md#9b-agent-delegation-invoke_agent)).

**Time-windowed recall** is the memory-facing use of that delegation:
where the layers above answer "what do I know about X" by _summary_,
recall replays "what was _actually said_" from the raw message archive
on demand, lossless paging vs. the lossy `conversation_digest`. The
"Remy" agent does it via two builtins (`find_window` locates the window
through digests, `replay_window` pulls the raw turns). See
[`replay.md`](./replay.md).

> **Embedding dimensions, read before trusting any `1536` below.** Since
> 2026-05-31 every `vector` column is **`vector(768)`** with HNSW indexes.
> The shipped **default model** (since v0.103–0.104) is the online
> `openai/text-embedding-3-large`, MRL-reduced to 768 dims and chosen in the
> onboarding **Memory** step (via OpenRouter (the same key as chat) or
> OpenAI direct); local **EmbeddingGemma-300m** via Ollama (768 native,
> keyless) is the opt-in path and the pre-onboarding fallback. This doc
> predates those changes in places: where the prose, SQL sketches, or §6.3
> still say `1536` / an old _current default_, read **768** and the default
> above. The 1536 mentions that remain are either historical "migrated from"
> context or native dims of cloud models in the comparison table.
> [`embeddings.md`](./embeddings.md) is the canonical, up-to-date operator
> guide.

---

## 0. The flow at a glance

Two diagrams, then the rest of the doc explains the boxes.

### 0.1 The write path: how content becomes memory

When any piece of content arrives (email, voice clip, file edit, web-UI
note, MCP call from Claude Desktop), it lands as a row in `nodes`. A
single Postgres trigger fans the rest out asynchronously, so the
ingester doesn't block on the extractor.

```mermaid
flowchart TD
    classDef source fill:#dbeafe,stroke:#3b82f6,color:#0c4a6e
    classDef store  fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef agent  fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef layer  fill:#ede9fe,stroke:#7c3aed,color:#3b0764

    %% Ingest sources
    TG["Telegram poll<br/>(telegram-poll worker)"]:::source
    EM["IMAP sync<br/>(email-sync worker)"]:::source
    FW["Files watcher<br/>(chokidar on disk)"]:::source
    WEB["Web UI<br/>(/notes /tasks /events<br/>/secrets /files)"]:::source
    MCP["MCP server<br/>(Claude Desktop tools)"]:::source

    %% Persist
    N[("nodes row inserted<br/>type ∈ {note,file,email,<br/>task,event,secret,<br/>telegram_message,...}")]:::store
    TG --> N
    EM --> N
    FW --> N
    WEB --> N
    MCP --> N

    %% Specialised tables alongside
    N -.-> TM[("telegram_messages")]:::store
    N -.-> EROW[("emails + email_attachments")]:::store
    N -.-> SR[("secrets sealed bytea")]:::store

    %% Trigger
    N --> TR{{"pg_notify('node_ingested', node_id)<br/>migration 0018, AFTER INSERT"}}

    %% Extractor agent
    TR --> EX["extractor agent<br/>(server/api listens → durable pg-boss queue,<br/>concurrency-capped + retry/backoff)"]:::agent
    EX -- "secret type:<br/>title + description only" --> EX
    EX --> SUM["LLM call:<br/>summary + facts + entities JSON<br/>(model from agents row)"]:::agent
    SUM --> EMB["embed summary →<br/>vector(768)"]:::agent

    %% Layer writes
    EMB --> CI["nodes.data.summary<br/>nodes.embedding<br/>nodes.data.entities[]"]:::layer
    EMB --> FACTS["facts table<br/>(per fact: vector-dedup vs top-3,<br/>classifier ADD/UPDATE/DELETE/NOOP)"]:::layer
    EMB --> ENT["entities + entity_edges<br/>(trigram + vector dedup,<br/>add 'mentioned_in' edge)"]:::layer

    CI -.-> L5["Layer 5: content_index"]:::layer
    CI -.-> L6["Layer 6: content_store<br/>(nodes is the store too)"]:::layer
    FACTS -.-> L4["Layer 4: profile"]:::layer
```

**Key invariants the diagram glosses over:**

- The `secret` type takes a special path. `readNodeBodyRaw` returns
  _only_ title + description + tags, the sealed ciphertext in the
  `secrets` table is never read by the extractor. See
  [docs/secrets.md](./secrets.md) for the threat model.
- The `nodes.embedding` write makes the row findable; clearing it (on
  any meaningful edit) reschedules it through the same trigger path
  on next save.
- Fact classification is itself an LLM call per candidate fact,
  bounded by `memory_config.extract_cost_cap_micro_usd` so a hostile
  or malformed document can't burn the budget. Drops are logged
  per-fact.
- The trigger fires on commit, not insert, a rolled-back transaction
  never fires `node_ingested`. This is what makes the dual insert in
  email-sync (node + emails row in one transaction) safe.

### 0.2 The read path: how a user turn assembles memory

When the user sends a message (Telegram or web `/assistant`), the
responder agent reads from every memory layer, then runs the tool
loop. Same code in both surfaces, `@mantle/runtime` is shared.

```mermaid
flowchart TD
    classDef user   fill:#fde68a,stroke:#ca8a04,color:#713f12
    classDef layer  fill:#ede9fe,stroke:#7c3aed,color:#3b0764
    classDef agent  fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef out    fill:#fce7f3,stroke:#db2777,color:#831843

    U["User sends a message<br/>(Telegram / /assistant)"]:::user
    U --> IN[("telegram_messages or<br/>assistant_messages row<br/>direction: inbound")]

    %% Voice messages route through STT before the responder sees them
    IN -- "if voice attachment" --> STT["STT worker<br/>(ai_workers kind='stt')<br/>Whisper-style transcription"]:::agent
    STT -- "UPDATE text=transcript" --> IN

    IN --> RESP["responder agent<br/>(server/api or<br/>server/web/lib/assistant.ts)"]:::agent

    RESP -- "agent.system_prompt<br/>+ persona_notes" --> L1["Layer 1<br/>persona"]:::layer
    RESP -- "last N rows by sent_at" --> L2["Layer 2<br/>recent_turns"]:::layer
    RESP -- "top-K digests by embedding sim" --> L3["Layer 3<br/>conversation_digest"]:::layer
    RESP -- "vector + ltree search on facts" --> L4["Layer 4<br/>profile facts"]:::layer
    RESP -- "vector + ltree search on nodes" --> L5["Layer 5<br/>content_index"]:::layer

    L1 --> ASSY["buildChatMessages<br/>(@mantle/runtime)"]:::agent
    L2 --> ASSY
    L3 --> ASSY
    L4 --> ASSY
    L5 --> ASSY

    ASSY -- "system + history + user turn" --> LOOP["runToolLoop<br/>(tool calls, max 6 iters)"]:::agent

    LOOP -- "search_nodes / file_read /<br/>event_create / invoke_agent / ..." --> TOOLS["dispatch via<br/>@mantle/tools"]:::agent
    TOOLS -- "depth-2 child:<br/>own trace, allowlisted" --> CHILD["another agent's<br/>runToolLoop"]:::agent
    CHILD --> TOOLS
    TOOLS --> LOOP

    LOOP --> REPLY["final reply text"]:::out

    %% Outbound voice — TTS when user voice-messaged us or LLM emitted [VOICE]
    REPLY -- "if wasVoice OR [VOICE] marker" --> TTS["TTS worker<br/>(ai_workers kind='tts')<br/>OpenAI / ElevenLabs"]:::agent
    TTS --> OUTV[("sendVoice<br/>(OGG/Opus)")]
    REPLY -- "else text" --> OUT[("outbound row in<br/>telegram_messages /<br/>assistant_messages")]
    OUT -. fires when threshold met .-> SD{{"pg_notify('summarize_due',<br/>chat_id)"}}

    %% Tier 6 fetch when full body needed
    LOOP -. "file_read / email_get by id" .-> L6["Layer 6<br/>content_store<br/>(nodes + emails + object store)"]:::layer
    L6 --> LOOP
```

**The two side processes that don't touch a single user turn:**

- **Summarizer**: when undigested-turn count crosses
  `memory_config.summarize_threshold` (default 30),
  `pg_notify('summarize_due', chat_id)` fires. The summarizer agent
  rolls the oldest N turns into a single `conversation_digest` node
  and marks them digested. Reduces the recent_turns window cost
  without losing the content.
- **Reflector**: every 10 minutes (with exponential backoff on
  failure, capped at 1h), reads new outbound activity since its last
  run and decides whether anything notable about the user surfaced,
  preferences, in-jokes, corrections. Appends to `agent.persona_notes`
  jsonb (which is read on every turn as Layer 1).

Both are _reactive_ agents; they're not invoked by the responder, they
react to `pg_notify` and `setInterval` independently. The responder
doesn't know they exist; they don't know the responder exists.

---

## 1. The vision behind the design

Mantle's communication agents (Sarah being the first) are designed as
**continuous-relationship assistants**, not chatbots. There are no
"sessions" the user is aware of. You don't open a thread, ask a question,
close the thread. You speak to Sarah; she remembers everything she's been
told; you pick up wherever you left off.

This frames everything else in this doc:

- **No conversation sessions.** The conversation never ends. (The
  `session_id` Mantle sends OpenRouter is a per-agent cache-affinity key,
  `mantle-agent-<agentId>`, not a conversation boundary: §7 "Prefix
  stability".)
- **The agent has identity.** Sarah has a stable persona that grows
  through use, not a per-call system prompt.
- **Memory is the product.** The killer feature is _recall_, Sarah
  surfacing the right note, fact, or email when you mention it vaguely.
- **Same Sarah everywhere.** Telegram, web, voice, future surfaces, one
  identity, one memory, multiple inputs.

The agent's job is to be the front-door; she can delegate to specialist
agents (extractor, summarizer, future planners) when she needs them.

---

## 2. The six layers

Memory in Mantle is six storage layers, each with a fixed role and its
own retrieval pattern. The keyword in the first column is the canonical
identifier used in code, schemas, and config jsonb keys.

| #   | Keyword               | Display name             | What it holds                                                                                                                                                                          | Lifetime                               | Always in prompt?                               |
| --- | --------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------- |
| 1   | `persona`             | **Persona**              | The agent's stable identity, voice, style, and the relationship notes it has accumulated about _this_ user (preferences observed, in-jokes, corrections).                              | Indefinite; slowly evolves.            | Yes, verbatim.                                  |
| 2   | `recent_turns`        | **Recent Turns**         | The last N raw exchanges between user and agent (`telegram_messages` direction-tagged).                                                                                                | Sliding window (default 20).           | Yes, chronological.                             |
| 3   | `conversation_digest` | **Conversation Digests** | Compressed summaries of older conversations, rolled up in batches by the summarizer agent.                                                                                             | Permanent once written.                | Top-K most relevant prepended.                  |
| 4   | `profile`             | **Profile**              | Durable, dedup'd facts about the user and their world, identity, relationships, projects, preferences. Each fact is declarative and can be updated, contradicted, or retired.          | Indefinite; mutable.                   | Top-K most relevant retrieved.                  |
| 5   | `content_index`       | **Content Index**        | Searchable catalogue over every stored item. Per item: title, tags, 1-2 sentence summary, entities mentioned, embedding. The _spine_ of the books, cheap to scan, never the full body. | Refreshed when source content changes. | Top match prepended as link + summary.          |
| 6   | `content_store`       | **Content Store**        | The source content itself, emails, files, notes, sermons, attachments. Append-only, immutable, citable.                                                                                | Permanent.                             | Fetched by id only when full body is requested. |

These six layers organise naturally around three concerns:

```
ABOUT THE AGENT       persona               (who I am)

ABOUT OUR DIALOG      recent_turns          (what we just said)
                      conversation_digest   (what we used to say)

ABOUT YOUR WORLD      profile               (what I know is true)
                      content_index         (where the receipts are)
                      content_store         (the receipts themselves)
```

This grouping isn't a 7th layer; it's the mental model behind the six.

### Node types currently in use

`content_store` (Layer 6) is a single `nodes` table polymorphic on
`type`. As of 2026-05 the live writers populate:

| Type                     | Surface           | Specialised table                           | Extractor body source                                                                  |
| ------------------------ | ----------------- | ------------------------------------------- | -------------------------------------------------------------------------------------- |
| `note`                   | `/notes`          | ,                                           | `data.content` (markdown)                                                              |
| `page`                   | `/pages`          | `pages` (TipTap doc)                        | `pages.doc_text` (derived plaintext), see [pages.md](./pages.md)                       |
| `file`                   | `/files`          | , (bytes on disk under `MANTLE_FILES_ROOT`) | text files inline; `.pdf` via pdf-parse                                                |
| `task`                   | `/tasks`          | ,                                           | title + status + priority + due_at + body                                              |
| `event`                  | `/events`         | ,                                           | title + starts_at + ends_at + location + body (IANA tz preserved for reminder display) |
| `secret`                 | `/secrets`        | `secrets` (sealed bytea)                    | title + description + tags **only**: sealed payload never reaches the LLM              |
| `email` / `email_thread` | inbox / IMAP sync | `emails` + `email_attachments`              | subject + bodyText (head+tail truncation at 24K chars)                                 |
| `telegram_message`       | Telegram          | `telegram_messages`                         | message text                                                                           |
| `branch`                 | folder nodes      | ,                                           | **never**: `HARD_SKIP_TYPES`                                                           |

The enum also declares `sermon`, `contact`, `printer_project` for
future surfaces; none have writers today and they're hidden from the
agent-settings chip picker. The Postgres enum holds them inert.

### Chunked retrieval (`content_chunks`)

Layer 5's per-node embedding is the coarse "spine". For long documents a
single 768-dim vector is a weak primitive, so the extractor also writes
**section-level chunks** to `content_chunks` (migration 0040): each chunk is a
~2750-char passage (≈700 tokens) with its heading context and its own
embedding.
`chunkDocText` (`packages/content/src/chunk.ts`) does the splitting;
`searchChunks` (`packages/search/src/chunks.ts`, surfaced as the MCP
`search_chunks` tool) does cosine search over them. Generalised across all
content (pages, files, emails, …), not pages-specific. **Idempotent**: the
extractor deletes a node's chunks and re-inserts on every (re)extract, so they
never accumulate, the same delete-then-rebuild rule now also applies to
`mentioned_in` edges (previously appended on every run). Full detail +
re-extract semantics in [pages.md](./pages.md) §5–6.

### Fact subtypes (inside `profile`)

The `profile` layer carries facts of three shapes, distinguished by the
`kind` column on `facts`:

- **Factual**: a verifiable claim about a specific thing. _"Sarah's
  passport expires 2030-06-12."_ Has a value; can be wrong; can be
  updated.
- **Episodic**: a record of something that happened. _"On 2026-05-17
  Alex said he was preaching Romans 8."_ Anchored in time. Doesn't get
  "updated", superseded by newer episodes.
- **Semantic**: an abstraction inferred from many episodes. _"Alex is a
  pastor."_ Stable identity; rarely changes; can be contradicted but
  only by weight of evidence.
- **Preference**: a stable statement about how the user prefers things.
  _"Alex prefers terse replies, no bullet lists."_ Drives style.

Each subtype gets different weight at retrieval time. Preferences are
usually always-injected (small, high signal); episodes are
recency-weighted; semantic facts rarely change and stay in the prefix.

### Two shapes of summary

The word "summary" appears in two places and they're different shapes:

- **Item summary**: 1-to-1 with a single Content Store item. Lives as a
  field inside its `content_index` entry (currently planned as
  `nodes.data.summary`). Generated at ingest by the summarizer or
  extractor; refreshed if the source is edited.
- **Aggregate summary**: 1-to-many. One summary covers N source items.
  Conversation digests are the working example. Lives as its own row
  (today a `note` node tagged `conversation-digest`).

Both compress information through an LLM. They differ in cardinality and
home, not in spirit.

### Topic emergence

A single summarizer run can yield **multiple** digests. The summarizer
groups the batch into contiguous topical stretches and emits one digest
per topic, each carrying:

- `data.topic`, a 2-5-word label ("Lister Gantry Rebuild")
- `data.topic_slug`, a slug derived from the label, also added to
  `nodes.tags` as `topic:lister-gantry-rebuild` for `@>` retrieval
- `data.source_turn_count`, turns in this topic, not the whole batch

Each turn's `digestNodeId` points at its topic's digest. The same
topic recurring weeks later produces a new digest with the same slug;
retrieval finds them all via tag match or vector similarity.

Topics are emergent, not declared. They surface on `/debug` as a rolled-up
table (digests × turns × first/last seen) and on individual digest cards.

---

## 3. The retrieval flow

The killer query for Sarah: _"I made a note on my Lister 3D printer
gantry."_ Sarah must walk the memory stack from cheapest scan to deepest
fetch and surface the right file. Here's how the layers compose:

```
User: "I have made a note on how I want to build my Lister 3D printer gantry."
                                  │
                                  ▼
                  ┌──────────────────────────────────┐
                  │   Working memory assembly         │
                  │   (per-turn prompt builder)       │
                  └────────────────┬─────────────────┘
                                   │
        ┌──────────────────────────┼──────────────────────────┐
        │ pull always-loaded slices                            │
        ▼                          ▼                          ▼
  ┌─────────┐               ┌──────────────┐         ┌──────────────────┐
  │ persona │               │ recent_turns │         │ conversation_    │
  │         │               │              │         │   digest         │
  │ "I am   │               │ last 20      │         │ "Last month      │
  │  Sarah" │               │  chats"      │         │  Alex mentioned  │
  │         │               │              │         │  the 3D printer  │
  │         │               │              │         │  rebuild"        │
  └─────────┘               └──────────────┘         └──────────────────┘
        │                          │                          │
        │ pull relevance-keyed slices                          │
        ▼                          ▼                          ▼
                  ┌──────────────────────────────────┐
                  │           profile                │
                  │  vector + entity search for      │
                  │  facts mentioning "3D printer",  │
                  │  "Lister", "gantry"              │
                  │  → "Alex owns a Lister 3D        │
                  │     printer; project: rebuild    │
                  │     gantry"                      │
                  └────────────────┬─────────────────┘
                                   │
                                   ▼
                  ┌──────────────────────────────────┐
                  │        content_index             │
                  │  multi-step cascade:             │
                  │   ① tag filter   ['note',        │
                  │                   '3d-printing'] │
                  │   ② FTS / embedding rank         │
                  │   ③ read top-3 summaries         │
                  │   ④ pick best match              │
                  │                                  │
                  │  → node 8f3a-… titled            │
                  │   "Lister Gantry Rebuild Plan"   │
                  │   summary: "Linear rail upgrade  │
                  │   for the Lister 3D printer..."  │
                  └────────────────┬─────────────────┘
                                   │
                                   ▼
                   Sarah: "Yes — your note 'Lister
                          Gantry Rebuild Plan' from
                          Apr 12. Want the full plan
                          or just the link?"
                                   │
                  (only if Alex asks for the body, Sarah
                   fetches the content_store row by node.id)
```

The key insight: **Sarah hits the `content_index`, not the
`content_store` directly.** The Index is the spine of the book, title,
tags, summary, embedding. The Store is the body, fetched only when
needed. You don't reread every book on your shelf to remember you own
it; you scan the spines.

Five mini-stages inside the `content_index` cascade:

1. **Tag / FTS pre-filter** (cheap: indexed columns, GIN on tags + tsvector)
2. **Embedding rank** (medium: pgvector cosine similarity)
3. **Read top-K summaries** (very cheap: short text already in the row)
4. **Pick best match**
5. **Fetch the content_store body by id** (only if the user wants the body)

Each step narrows. Cheapest first.

---

## 4. Two retrieval axes: vector and graph

Memory retrieval needs to answer two different _shapes_ of question. They
demand different indexing strategies, and a good system uses both.

### 4.1 Vector retrieval: "what's like this?"

A **vector database** stores high-dimensional numeric representations
(_embeddings_) of text. An embedding model converts a piece of text into
a fixed-length array of floats:

```
"Alex is preaching Romans 8 this Sunday"  →  [0.234, -0.018, 0.091, …, 0.412]   (length 768)
"I'm giving the sermon this weekend"        →  [0.221, -0.030, 0.085, …, 0.398]   (length 768)
```

Two texts with similar _meaning_ produce vectors that are close to each
other in the 768-dimensional space, even with zero shared words. The
core query a vector DB answers:

> Given this query vector, return the N stored items whose vectors are
> closest (usually by cosine similarity).

**Use cases:** "fuzzy" semantic recall, _"what do I know about church
work?"_ hits items that don't say "church" if they're semantically related
(sermon, congregation, pastoral, preaching).

**Examples:** Pinecone, Weaviate, Qdrant, Chroma, Milvus, and, the one
that matters for us, **pgvector**, a Postgres extension that adds a
`vector` column type and similarity operators (`<=>` for cosine,
`<->` for L2).

**Mantle's situation:** pgvector is already loaded
([`infra/postgres/init/01-extensions.sql`](../infra/postgres/init/01-extensions.sql))
and `nodes.embedding` is declared as `vector(768)`
([`packages/db/src/schema/nodes.ts:45`](../packages/db/src/schema/nodes.ts:45)).
The extractor is live: every `content_index` entry and every `facts` row
gets embedded at write time and similarity-searched at read time, same
Postgres, no second service.

Typical query shape against `facts`:

```sql
SELECT content, kind, entity_id
FROM facts
WHERE owner_id = $user
ORDER BY embedding <=> $query_embedding   -- cosine distance, lower = closer
LIMIT 10;
```

**Which embedding model produces those vectors matters.** The shipped
default is `openai/text-embedding-3-large` MRL-reduced to 768 dims (online,
via OpenRouter or OpenAI, chosen in onboarding's Memory step); local
`embeddinggemma:latest` (768 native, via Ollama, $0, no cloud call) is the
opt-in privacy/self-host path. Other choices unlock multilingual recall.
See [`docs/embeddings.md`](./embeddings.md) for the operator-facing decision
guide (OpenAI-large vs Gemma-local vs Gemini with benchmark numbers + the
768-dim constraint that shapes the choice). The runtime mechanics, how the dispatcher resolves the
worker config, how the cache works, how Rebuild Index re-embeds the
whole corpus on a model swap, live in
[`ai-workers.md` §5e](./ai-workers.md#5e-embedding--the-cross-cutting-kind).

### 4.1a Words in other languages (search languages)

Search is a hybrid: the vector arm above, and a word arm over `search_tsv`
([`keyword-query.ts`](../packages/search/src/keyword-query.ts), the rarest
terms of the query, ORed). The vectors work across languages; the words do
not. Every `search_tsv` is built with the `english` rules, so an English
query never matches a Spanish word.

A memory core whose documents are in other languages sets **search languages**
(owner's word 2026-11-24, plan page 0a1eab17): a short list of codes, for
example `es`, empty by default. With the list set, `resolveKeywordQuery`
also takes the query's translation into each language
([`query-translate.ts`](../packages/search/src/query-translate.ts)), drops
the translation's own stop words ("de", "la": Postgres's stop list for that
language, which the `english` rules do not know), picks its rare terms by
the same rule, and adds them to the one OR query, after the original's.
The original's terms keep today's ranks and weights, and each translated
term weighs at most half the term before it, so a row holding the query's
own rarest word still leads. A
Spanish word put through the same `english` rules gives the same token as
the indexed Spanish word, so no new index is needed, and no document is
ever translated. Everything else in search (the vector arm, the fusion,
the access rules) is unchanged.

- **The setting:** the memory core's profile row, key `searchLanguages`
  ([`search-languages.ts`](../packages/search/src/search-languages.ts)), at
  most 3 codes, each a language Postgres ships a stop list for (17 codes:
  Danish, Dutch, English, Finnish, French, German, Hungarian, Italian,
  Nepali, Norwegian, Portuguese, Russian, Spanish, Swedish, Turkish; a
  region such as `pt-BR` is fine). Any other is refused: without a stop
  list its function words would read as rare words on a mostly English
  memory core. A config alone is not enough (Catalan, Romanian, Greek have one
  with no stop words); the DB test holds that each listed one has them. Set on the AI workers screen under the Translator,
  `PUT /api/settings/search-languages` (the Settings area), or the MCP
  tool `search_languages`.
- **The translation:** the Translator worker's model (a memory core without one:
  the summarizer's route), one short call per new query and language, only
  when a person or an agent searches, on the owner's keys: the search box,
  the `search_nodes` and `search_chunks` tools, and the chat's own
  retrieval (a chat message of 300 characters or less is translated, and
  its first answer may wait up to the budget). A search asks for it by
  `translate: true`; a peer, an API key, a call that may not spend the
  owner's keys (ownerKeysOff) and `recall_eval` never do. A query over 300
  characters is not translated. All translations together add at most 8
  terms.
- **The cache:** each answer is kept in the process (2000 at most, oldest
  out), so a repeated query costs nothing. Not in `ai_answer_cache`: that
  table is keyed by the node an answer was paid for, and a query has none.
- **Never slower than the budget:** the search waits at most 1.5 s for its
  translations. Past it, or on an error or a refusal, the search runs on
  what arrived (the original text at the least), with one warn line; a
  late answer still lands in the cache for the next search.
- **With the list empty** the word arm is today's, the same lookup and the
  same answer, after one read of the setting
  (`keyword-query-languages.test.ts` holds it).

Measured on a made-up corpus of 60 English and Spanish passages
(`search-languages.db.test.ts`, the model stubbed at 400 ms): with the list
empty, none of the 6 Spanish target passages came back from the word arm;
with `es`, all 6 did (word rank 2 or 3), and each English passage on the
same subject kept word rank 1. With 900 more English passages (Spanish
about 3%), no Spanish passage came back for its stop words alone. Time per search: 10 ms off, 13 ms with `es`
cached, the model's time plus 13 ms not cached; a 5 s model stopped at the
1.5 s budget. One call on a small hosted model costs about $0.00004.

### 4.2 Graph retrieval: "what's connected to what?"

A **graph database** stores **entities** (nodes) and the named
**relationships** between them (edges). Two primitives:

- **Entity**: a discrete thing in the world. A Person named Sarah, a
  Place called Cape Town, a Project called "kitchen renovation", an
  Event called "Sunday service 2026-05-17".
- **Edge**: a typed, directional relationship. `MARRIED_TO`, `WORKS_AT`,
  `MENTIONED_IN`, `LOCATED_IN`, `PRECEDED_BY`.

Visually:

```
  (Alex)──MARRIED_TO──▶(Sarah)
     │                     │
     │WORKS_AT             │HAS_PASSPORT──▶(Passport: expires 2030-06-12)
     ▼                     │
  (Church X)               └─BIRTHDAY──▶(June 12)
     │
     PREACHES_AT_ON──▶(Sunday 2026-05-17)──TOPIC──▶(Romans 8)
```

**Use cases:** "precise" relational traversal. _"Who is Sarah related
to?"_, start at Sarah, follow edges. _"What did Alex and Sarah do
together this month?"_, find paths between them, filter by date.
_"When was Sarah's passport last mentioned?"_, start at Sarah, follow
`HAS_PASSPORT`, then `MENTIONED_IN`.

Vector search can't answer these. It returns _similar_ things, not
_connected_ things. A vector query for "Sarah's passport" might return
items mentioning "Sarah" or items mentioning "passport"; it cannot tell
you they refer to the same object; only an explicit relationship can.

**Examples of graph DBs:** Neo4j, ArangoDB, AWS Neptune, Memgraph,
JanusGraph. Mem0 uses Neo4j when graph features are enabled.

**Mantle does NOT need a separate graph DB.** At personal scale (millions
of edges or less), graphs are just tables, Postgres handles them fine
with foreign keys and **recursive CTEs**. You only need a dedicated graph
engine when traversal becomes the bottleneck of a high-throughput
production system: social graphs, fraud detection, recommendations at
internet scale. None of those apply here.

> **Shipped + confirmed (2026-05).** The graph axis is live: entity↔entity
> relations extracted into `entity_edges`, multi-hop `graph_path` traversal
> (since 0396 two plpgsql functions that walk level by level, visit each
> entity once and skip retired edges), entity-resolution integrity, and near-dup consolidation. At
> 2,200 edges / 1,365 documents Postgres traverses instantly, and the remaining
> hard problems (entity resolution, verb consistency) turned out to be
> _modelling_ problems a graph engine wouldn't solve, so the "no Neo4j" call
> held under real load. Full design: [`knowledge-graph.md`](./knowledge-graph.md).

### 4.3 Why both together

| Query shape        | Best tool | Example                                       |
| ------------------ | --------- | --------------------------------------------- |
| Fuzzy, theme-based | Vector    | "What do I know about church work?"           |
| Entity-anchored    | Graph     | "What did Sarah and I discuss this month?"    |
| Both               | Hybrid    | "Recent things related to Sarah about travel" |

The killer pattern is **filter, then rank**: use the graph to restrict
the candidate set ("facts that mention Sarah"), then use vectors to rank
within it ("…by relevance to 'travel plans'"). Or the reverse, vector-
rank first, then expand each result's entity neighbourhood for context.

---

## 5. Layer-to-schema mapping

All in one Postgres. Where each layer lives today, what storage tech
sits behind it, and what's planned:

| Layer                 | Storage location                                                                                                                                              | Storage tech in play                                                                                                                                                                                               | Status                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `persona`             | `agents.system_prompt` (seed) + planned `agents.persona_notes` jsonb (or sibling `agent_notes` table if it grows)                                             | **Relational** + **jsonb**                                                                                                                                                                                         | Seed live; evolution unbuilt                             |
| `recent_turns`        | `telegram_messages` rows, direction-tagged. Schema in `packages/db/src/schema/telegram.ts`                                                                    | **Relational** + **btree** index `(chat_id, sent_at desc)`                                                                                                                                                         | ✓ Live                                                   |
| `conversation_digest` | `nodes` rows of `type='note'` with `tags @> ['conversation-digest']`. jsonb data carries summary, period, source turn ids                                     | **Relational** + **jsonb** + **FTS** (tsvector) + **pgvector** (embedded at insert since 2026-06-10, `find_window` cosine-ranks digests; backfill older ones with `pnpm -C server/web backfill:digest-embeddings`) | ✓ Live (migration 0013)                                  |
| `profile`             | `facts` table + `entities` + `entity_edges` for the graph axis (entity↔entity relations, traversed via `graph_path`)                                          | **Relational** + **jsonb** + **pgvector** (every fact embedded) + **Graph** via tables + recursive CTEs (no Neo4j)                                                                                                 | ✓ Live, see [`knowledge-graph.md`](./knowledge-graph.md) |
| `content_index`       | Columns on existing `nodes`: `title`, `tags`, `data.summary`, `data.entities`, `embedding`, `search_tsv`                                                      | **Relational** + **jsonb** + **FTS** (tsvector + GIN) + **pgvector** (IVFFlat) + **ltree** + **GIN** on tags array                                                                                                 | Columns exist; population unbuilt                        |
| `content_store`       | Existing `nodes` + specialised tables (`emails`, `email_attachments`, `telegram_messages`, `secrets`, future `files`) + the object store for attachment bytes | **Relational** + **jsonb** + **ltree** (hierarchical paths) + **S3** (object bytes via RustFS or any S3)                                                                                                           | ✓ Live                                                   |

### 5.1 Storage tech axes: what each one is for

A glossary so the column above reads cleanly:

- **Relational**: plain SQL tables, columns, foreign keys. The default;
  used by every layer for its scaffolding.
- **jsonb**: Postgres native JSON storage with binary representation and
  GIN indexing. Used wherever data is shaped-but-flexible: the type-
  specific payload on `nodes`, agent config, fact metadata, persona
  notes.
- **btree**: standard sorted index. Used for `(chat_id, sent_at)` style
  lookups in `recent_turns` and most "look up by id" queries.
- **FTS (Full-Text Search)**: `tsvector` columns with GIN indexes; the
  `<@`, `@@`, `plainto_tsquery` operators. Cheap keyword retrieval over
  large text. Used by `content_index` and `conversation_digest` for the
  first pass of any text search.
- **pgvector**: `vector(768)` column type plus cosine / L2 similarity
  operators (`<=>`, `<->`). Indexed by IVFFlat (or HNSW) for fast
  approximate nearest-neighbour search. Used wherever semantic similarity
  matters: `content_index.embedding`, `facts.embedding`,
  `entities.embedding`, digest embeddings (insert-time since 2026-06-10).
- **Graph**: _not_ a separate database. Modeled as `entities` +
  `entity_edges` tables in Postgres. Multi-hop traversal is
  `mantle_graph_walk` / `mantle_graph_path` (migration 0396): breadth first,
  level by level, each entity visited once, retired edges (`valid_to` set)
  skipped by default ([`knowledge-graph.md` §6.1](./knowledge-graph.md#61-the-walk-is-two-database-functions-migration-0396)).
  Personal scale doesn't justify Neo4j. The graph axis lives inside the
  `profile` layer.
- **ltree**: Postgres extension for hierarchical paths
  (`inbox.email_jason.2026.may`). GiST-indexed. Used on `nodes.path` so
  every layer can answer "everything under this branch" cheaply.
- **S3** (RustFS, or any S3-compatible store): binary bytes only (attachment
  files). The metadata + content-addressed key live in `nodes`; the bytes live
  in the object store.

The pattern: **everything that can fit in Postgres lives in Postgres.**
The object store is the only off-tier dependency, and only because raw file bytes
don't belong in a row.

### The `facts` table sketch (planned 0014)

```sql
CREATE TABLE facts (
  id              uuid PRIMARY KEY,
  owner_id        uuid NOT NULL REFERENCES auth.users(id),
  content         text NOT NULL,           -- the fact as a sentence
  kind            fact_kind NOT NULL,      -- 'factual'|'episodic'|'semantic'|'preference'
  entity_id       uuid REFERENCES entities(id),  -- primary "about" entity, optional
  confidence      real DEFAULT 1.0,        -- 0..1; lower for inferences
  valid_from      timestamptz,             -- when the fact became true
  valid_to        timestamptz,             -- when it stopped (NULL = still current)
  source_node_id  uuid REFERENCES nodes(id) ON DELETE SET NULL,  -- citation
  embedding       vector(768),
  superseded_by   uuid REFERENCES facts(id),  -- UPDATE replaces a prior fact
  data            jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
```

**Citation is first-class.** Every fact has `source_node_id` pointing
back at the original `content_store` row it was extracted from. This
means:

- You can always trace a fact to its receipt.
- If the source item is edited (e.g. an email re-parsed), derived facts
  can be marked `dirty=true` and re-extracted, much cleaner than
  syncing across two stores.
- If the source is deleted, `ON DELETE SET NULL` makes the fact an
  orphan but doesn't lose it.

### The `entities` + `entity_edges` sketch (planned, after 0014)

```sql
CREATE TABLE entities (
  id          uuid PRIMARY KEY,
  owner_id    uuid NOT NULL REFERENCES auth.users(id),
  kind        text NOT NULL,        -- 'person'|'project'|'place'|'event'|…
  name        text NOT NULL,        -- 'Sarah', 'kitchen renovation'
  aliases     text[] NOT NULL DEFAULT '{}',
  data        jsonb NOT NULL DEFAULT '{}',
  embedding   vector(768),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE entity_edges (
  id           uuid PRIMARY KEY,
  owner_id     uuid NOT NULL REFERENCES auth.users(id),
  source_id    uuid NOT NULL,
  source_kind  text NOT NULL,   -- 'entity'|'fact'|'node'
  target_id    uuid NOT NULL,
  target_kind  text NOT NULL,
  relation     text NOT NULL,   -- 'married_to'|'works_at'|'mentioned_in'|…
  data         jsonb NOT NULL DEFAULT '{}',
  valid_from   timestamptz,
  valid_to     timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX entity_edges_source_idx ON entity_edges(source_id, relation);
CREATE INDEX entity_edges_target_idx ON entity_edges(target_id, relation);
```

Temporal edges (`valid_from`, `valid_to`) borrow from Zep's Graphiti
design and let memory reason about facts that change over time.
"Alex worked at X from 2023 to 2025, now works at Y" stays queryable
as "where does Alex work _currently_?" via `WHERE valid_to IS NULL`.

### Entity reconciliation refinements

`reconcileEntity` in [`server/api/src/agent/extractor.ts`](../server/api/src/agent/extractor.ts)
matches in four steps: (1) exact name/alias, (2) trigram similarity ≥ 0.7,
(3) embedding cosine < threshold, (4) new entity. Steps 2-3 are the merge
paths; they collapse "Mr J Carter", "Carter", "Don Carter", "Jonathan
Carter" into one entity, which is great for spelling variations of the
_same person_ and disastrous for _different people_ who share a surname.

**Same-surname-different-given guard** (added 2026-05-26). When the candidate
is `kind='person'`, the helper `isLikelyDifferentPerson`
([`server/api/src/agent/person-names.ts`](../server/api/src/agent/person-names.ts)) sits
in front of both merge paths and refuses the merge when **both** names look
like a full given-name + surname pair, share a surname, and have clearly
distinct given names. Conservative, anything ambiguous returns false so the
normal merge still wins:

| Candidate vs existing             | Decision                                    |
| --------------------------------- | ------------------------------------------- |
| `Don Carter` vs `Alex Carter`     | distinct → **new entity**                   |
| `Don Carter` vs `Donald Carter`   | prefix overlap → merge (nickname/long-form) |
| `Don Carter` vs `D. Carter`       | initial → merge (could be the same)         |
| `Don Carter` vs `Mr J Carter`     | title + initial → merge (could be the same) |
| `Don Carter` vs `Don Smith`       | different surname → not this rule's concern |
| `Don Co` (org) vs `Alex Co` (org) | non-person → not this rule's concern        |

Org / place / event reconciliation is untouched. The guard cares about every
known name on the existing entity (primary + aliases): the merge is refused
only if the candidate clashes with **all** of them, so a re-extraction of a
contact already aliased into an entity still finds its way home.

Doesn't unwind earlier collapses, if pre-fix data shows a single
`J. Carter` row with five people's aliases, delete the row (facts'
`entity_id` FK is `ON DELETE SET NULL`; `entity_edges` need a manual sweep)
and re-fire `pg_notify('node_ingested')` on the affected source nodes; the
guard does the right thing on the re-extract.

---

## 6. Agents and models that build memory

Every layer is either _populated_ (writes happen) or _consulted_ (reads
happen) by specific agents or by a small embedding subsystem. The
`agents` table holds the chat-style LLM agents with their model, system
prompt, and API key (already live, configurable at `/settings/agents`).
The embedding subsystem is _not_ an agent; it's a stateless utility
called by agents and at retrieval time.

### 6.1 Producers and consumers, layer by layer

| Layer                               | Who writes it                                                                                                        | Who reads it                                                                             | Cadence                                                          |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `persona`                           | `reflector` agent (planned) appends notes; the seed `system_prompt` is hand-written or edited via `/settings/agents` | `responder` (every turn)                                                                 | Reflector: periodic / on signal. Seed: rarely.                   |
| `recent_turns`                      | The ingestion path (telegram-poll worker writes inbound; `responder` writes outbound)                                | `responder` (every turn); `summarizer` (when rolling up)                                 | Continuous                                                       |
| `conversation_digest`               | `summarizer` agent                                                                                                   | `responder` (top-K most relevant prepended each turn)                                    | When undigested-turn count crosses threshold (default 30)        |
| `profile` (`facts` table)           | `extractor` agent                                                                                                    | `responder` (top-K relevant prepended each turn); MCP `search` tool for external clients | On every new `content_store` row; on edits via `dirty=true` flag |
| `content_index` (fields on `nodes`) | `extractor` agent (or a dedicated `indexer` role, for v1 the extractor produces both summary and facts in one pass)  | `responder` (when user mentions content); MCP `search` tool                              | On every new `content_store` row                                 |
| `content_store`                     | Ingestion workers (email-sync, telegram-poll, future file/note ingest)                                               | Fetched by id only when full body is needed                                              | Append-only on ingest                                            |

### 6.2 The agent roles and worker kinds

Memory is built by two distinct populations of LLM-driven things,
they live in two tables now, after the `0027_ai_workers.sql` split:

**Conversational agents** (table: `agents`, UI: `/settings/agents`,
enum: `agent_role`). These reason, take turns, have persona notes,
memory, and tool loops:

| Role        | Status | Default model               | What it does                                                                                                                                                                             |
| ----------- | ------ | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `responder` | ✓ Live | `anthropic/claude-sonnet-5` | The user-facing chat agent (Saskia for Telegram). Reads from every layer, composes replies. Heavy reasoning. Supports voice in/out via the TTS/STT workers below.                        |
| `assistant` | ✓ Live | `anthropic/claude-sonnet-5` | The web-chat counterpart at `/assistant`. Same code path as `responder` via `@mantle/runtime`; same memory, different transport. Falls back to `responder` if no `assistant` row exists. |
| `custom`    | ✓ Live | Whatever you pick           | Catch-all for anything else, e.g. `invoke_agent` delegation targets (specialists Saskia hands off to).                                                                                   |

**One-shot AI workers** (table: `ai_workers`, UI: `/settings/ai-workers`,
enum: `ai_worker_kind`). These don't have personalities; they do one
job per invocation, triggered by system events:

| Kind         | Status               | Default                                       | What it does                                                                                                                                                                                                                                                                                                    |
| ------------ | -------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `summarizer` | ✓ Live               | `anthropic/claude-haiku-4.5` (via OpenRouter) | Produces `conversation_digest` rows. Cheap, runs on a debounced LISTEN.                                                                                                                                                                                                                                         |
| `extractor`  | ✓ Live               | `anthropic/claude-haiku-4.5` (via OpenRouter) | At content ingest: writes per-item summary + entities into `content_index`, extracts facts + runs the ADD/UPDATE/DELETE classifier into `profile`. Per-node-type body resolution in `readNodeBodyRaw` (markdown, PDFs via pdf-parse, email subject+body, structured task/event metadata, secret metadata-only). |
| `reflector`  | ✓ Live               | `anthropic/claude-haiku-4.5` (via OpenRouter) | Reads new outbound activity (Telegram + web `/assistant`) every 10 min; appends to the responder's `persona_notes` when something notable surfaces. Never overwrites the seed `system_prompt`.                                                                                                                  |
| `tts`        | ✓ Live               | OpenAI `gpt-4o-mini-tts`, voice `nova`        | Synthesises voice replies. Triggered when the user voice-messaged us OR the LLM emitted a `[VOICE]` marker. Adapter-driven; OpenAI + ElevenLabs wired.                                                                                                                                                          |
| `stt`        | ✓ Live               | OpenAI `whisper-1`                            | Transcribes inbound Telegram voice notes before the responder sees anything. Adapter-driven; OpenAI wired today.                                                                                                                                                                                                |
| `vision`     | (defined, not wired) | ,                                             | Image → text. Whiteboards / receipts / document scans, when wired.                                                                                                                                                                                                                                              |
| `image_gen`  | (defined, not wired) | ,                                             | Text → image. Reserved for tool-call use by Saskia.                                                                                                                                                                                                                                                             |

**Why Sonnet for `responder` / `assistant`:** these agents do real
reasoning across all six memory layers in the same prompt. Cheaping out
here is the wrong tradeoff, recall quality lives or dies by the
responder's ability to use what's been retrieved.

**Why Haiku for the background agents:** summarization, extraction, and
reflection are well-defined compression tasks. Haiku is 5-10x cheaper
than Sonnet and plenty smart for them. Could go further (DeepSeek,
local Qwen) for cost; we default to Haiku for stability + caching.

**Priority ranking** (the `priority` column on `agents`) decides who
wins when two agents share a role, e.g. two `responder` rows enabled
means the higher-priority one handles Telegram. Drop a row's priority
to switch. See `architecture.md` §9b for the resolution logic.

**Delegation between agents** is opt-in via the `invoke_agent` builtin
tool. Each agent's `memory_config.delegate_to: string[]` lists which
peer slugs it may invoke; empty/missing = no delegation (fail closed).
The child runs one-shot with its own persona + tools + API key, the
parent's conversation history is NOT forwarded. Chain depth is capped
at 2 (parent → child, no grandchildren) and self-invocation is refused
even when the parent's own slug is in the list. Cost is attributed to
the child agent's trace independently, `/debug` "spend by agent" stays
correct. Full design: [architecture.md §9b'](./architecture.md#9b-agent-delegation-invoke_agent).

### 6.3 The embedding subsystem

Embedding text into vectors is its own concern, separate from the chat
agents. Different model type, different endpoint, different scale.

- **What it does.** Given a piece of text, returns a `vector(768)`
  that can be similarity-searched in pgvector. No reasoning, no system
  prompt, no streaming. Pure transform.
- **Default model.** `openai/text-embedding-3-large`, MRL-reduced to **768
  dimensions** (matches our column), chosen in the onboarding **Memory** step
  and routed via **OpenRouter** (the same key as chat) or OpenAI direct. The
  budget pick is `text-embedding-3-small` @768. (History: until 2026-05-31
  the default was cloud `openai/text-embedding-3-small` at 1536 dims,
  recorded in
  [`handoff-local-embeddings-2026-05-30.md`](./_archive/handoff-local-embeddings-2026-05-30.md),
  then local EmbeddingGemma until the v0.103–0.104 flip back to online.)
- **The local opt-in.** `embeddinggemma:latest` (EmbeddingGemma-300m), served
  **locally by Ollama**: 768 native, keyless, $0, vectors never leave the
  box. In the prod compose it sits behind the `local-embedder` profile (off
  by default); its keyless config is also the pre-onboarding fallback.
- **API path.** Cloud models route via OpenRouter's
  `POST https://openrouter.ai/api/v1/embeddings` using the existing
  `openrouter` key in `/settings/keys` (or an OpenAI key direct). The `local`
  provider calls Ollama's embeddings endpoint directly (`POST
/api/embeddings` on the Ollama host), no OpenRouter, no API key.
- **Alternatives**: the full side-by-side (which models fit 768 natively
  vs. need MRL truncation vs. need a schema migration, with benchmark
  numbers and prices) lives in [`embeddings.md`](./embeddings.md). Short
  version: `openai/text-embedding-3-large` (3072 → MRL 768, cloud, default),
  `embeddinggemma:latest` (768, local, opt-in), and
  `google/gemini-embedding-001` (3072 → MRL 768, cloud, top of MTEB) are
  the wired-and-fit options; anything with a different native dim and no
  clean MRL to 768 needs another schema migration to adopt.

- **Switching models (same 768 dims).** Vectors from different models
  live in different spaces, comparing across them returns garbage
  distances. To switch cleanly:
  1. Update `MANTLE_EMBEDDING_MODEL` or the per-agent
     `memoryConfig.embedding_model` to the new slug.
  2. Run `pnpm re-embed --model=<new-slug>` to re-vectorise every
     stored embedding (`nodes`, `facts`, `entities`) using the new
     model. Reuses the cached summary + fact + entity text, skips
     the chat-model extraction entirely; only pays the embedding API.
  3. Use `--dry-run` first to see row count + cost estimate.
     Idempotent: re-running with the same model hits the embedding_cache
     for every row and is free.

- **Where it's called.**
  - **At write time** by the `extractor` (per content_store item +
    per fact), by the `summarizer` (per digest, for relevance ranking),
    and by the entity ingest path (per entity).
  - **At read time** by the responder (to embed the user's incoming
    message + any sub-queries it forms before doing similarity search
    against `facts`, `content_index`, or entities).
- **Caching.** Embeddings are deterministic for a given (model, text)
  pair. Cache by content hash to avoid re-embedding identical strings.
  Free win once volume rises.
- **Where it lives in code.** [`packages/embeddings/src/index.ts`](../packages/embeddings/src/index.ts)
  exposes `embed(text)` and `embedBatch(texts)` for the text path, plus
  `embedMultimodal(inputs)` accepting a mixed array of
  `{ type: 'text' | 'image' | 'audio' | 'file', … }` items. Reads the
  OpenRouter key from the vault via `getApiKey(userId, 'openrouter')`.
  Cache key is `sha256(model || ':' || canonical(input))`, so identical
  strings _and_ identical image URLs collapse to one row.
- **Switching models.** Set `MANTLE_EMBEDDING_MODEL` in `.env.local` to
  globally swap the default (e.g. `google/gemini-embedding-2-preview`),
  or pass `opts.model` per call. The package whitelists multimodal
  models via `MULTIMODAL_MODELS`, passing an image/audio/file input
  to a text-only model throws with a clear message. For cloud models with
  Matryoshka (MRL) support, the output dimension is wired to **768** so the
  response always fits the pgvector column without a schema change.

- **One model, configured in N+1 places, keep them equal.** A common
  question: _why is the embedding model set on the agent (Saskia) and not
  on an ai_worker?_ The answer is that it's on **both**, because there are
  two distinct `embed()` call sites:
  - **Write side**: the `extractor` ai_worker embeds stored content
    (`nodes`/`facts`/`entities`/`content_chunks`). Configured via
    `ai_workers.params.embedding_model` (`server/api/src/agent/extractor.ts`).
  - **Read side**: the responder (Saskia) and web assistant embed the
    _incoming user message_ to do similarity search at query time.
    Configured via `agents.memory_config.embedding_model`
    (`server/api/src/main.ts`, `server/web/lib/assistant.ts`). It lives on
    the agent because the agent is what does the retrieving.

  So it's **not** "on the agent instead of the worker"; it's one model
  per call site. And it is a **memory-core-wide invariant, not a per-component
  preference**: the writer and _every_ reader (responder, assistant, and
  any future agent that does vector retrieval) must use the **same** model,
  or query vectors and stored vectors fall in incompatible spaces and
  similarity search silently returns garbage. The 768-dim `vector` column
  additionally locks the dimension.

  `MANTLE_EMBEDDING_MODEL` (env) is the single source of truth that keeps
  every side aligned by default; the per-row `embedding_model` fields are
  _overrides_ that all fall back to it. **Today the whole system uses the
  one configured embedder (default `openai/text-embedding-3-large`,
  MRL-reduced to 768 dims) uniformly; write and read are aligned.**

  This is correct but fragile: nothing enforces that the N+1 overrides
  agree. We **deliberately keep** the per-row overrides (reviewed
  2026-05-23) rather than collapsing to a single global knob, leaving room
  for a future second corpus, but the operating discipline is: **switch the
  embedding model via `MANTLE_EMBEDDING_MODEL` (or change every row at once)
  and then run `pnpm re-embed`. Never set it on one agent alone**, or you
  split the memory core's vector space.

### 6.4 The agent → layer dataflow

Visual map of who writes what, who reads what:

```
                              ┌─────────────────┐
                              │   responder     │ (Sonnet)
                              │   (user-facing) │
                              │                 │
                              │  READS:         │
                              │   persona       │
                              │   profile       │◀──── reads top-K facts
                              │   conv_digest   │◀──── reads top-K digests
                              │   content_index │◀──── reads top hit (if relevant)
                              │   recent_turns  │◀──── reads sliding window
                              │                 │
                              │  WRITES:        │
                              │   recent_turns  │ (outbound rows)
                              └─────────────────┘
                                       ▲
                                       │ delegates / shares store
                                       │
       ┌───────────────────────────────┼────────────────────────────────┐
       │                               │                                │
┌──────┴──────────┐         ┌──────────┴───────┐         ┌──────────────┴─────┐
│   summarizer    │         │   extractor      │         │   reflector        │
│   (Haiku)       │         │   (Haiku, plan.) │         │   (Haiku, planned) │
│                 │         │                  │         │                    │
│  READS:         │         │  READS:          │         │  READS:            │
│   recent_turns  │         │   content_store  │         │   recent_turns     │
│                 │         │   facts (for     │         │   conv_digest      │
│  WRITES:        │         │     dedup check) │         │                    │
│   conv_digest   │         │                  │         │  WRITES:           │
│                 │         │  WRITES:         │         │   persona_notes    │
└────────┬────────┘         │   content_index  │         └──────────┬─────────┘
         │                  │   facts (profile)│                    │
         │ uses             │                  │                    │
         │                  └────────┬─────────┘                    │
         │                           │ uses                         │
         ▼                           ▼                              │
                  ┌──────────────────────────────────┐              │
                  │   embedding subsystem            │              │
                  │   (text-embedding-3-large @768)  │              │
                  │   utility, not an agent          │              │
                  │   called from anywhere that      │              │
                  │   needs a vector(768)            │              │
                  └──────────────────────────────────┘              │
                                                                    │
                                                                    │
                              ┌─────────────────┐                   │
                              │   ingestion     │                   │
                              │   workers       │                   │
                              │   (email-sync,  │                   │
                              │    telegram-poll│                   │
                              │    etc.)        │                   │
                              │                 │                   │
                              │  WRITES:        │                   │
                              │   content_store │ ───triggers──▶ extractor
                              │   recent_turns  │ ───triggers──▶ summarizer (eventually)
                              │                 │                   │
                              └─────────────────┘                   │
                                                                    │
                              ┌─────────────────────────────────────┘
                              │
                              ▼
                              (reflector consumes the same conversation
                               stream the responder produces, in slow
                               background passes)
```

---

## 7. The retrieval order in the prompt

> **As-built, June 2026.** This assembly lives in one place,
> [`loadConversationContext`](../packages/runtime/src/agent/conversation.ts), shared
> by Telegram + web. The June-2026 retrieval overhaul (the full chronology + the
> measured before/after is in [`recall-eval.md`](./recall-eval.md)) added the
> ranking factors below. The old version of this section ranked everything by raw
> cosine and assembled only persona / facts / content / turns.

> **Corpus map budget (2026-10-05).** The "what exists" block renders inside
> about 6,500 characters (about 2k tokens; per agent `memory_config.corpus_map_chars`).
> Each branch header carries the corpus-wide count; the budget is shared
> round-robin across branches, newest items first, so `tables` and `tasks` are
> never starved by a long `pages` branch; three or more near-identical titles
> fold into one line; page summaries are left out and tables keep their schema
> digest. The block says it is complete only when it is. The old 24k-character
> block cost about 7.6k tokens a turn with no measured answer-quality gain
> (dev-memory-core audit page e3c5d926).
>
> **Setting it.** `/settings/agents` → Memory → **Corpus map size**
> (characters, 1,000 to 50,000; empty = the 6,500 default). The field shows an
> estimate next to the value: characters ÷ **3.3** = tokens. The map is ids,
> counts and short titles, which tokenize denser than prose (about 3.9
> characters per token on dev). Measured on the dev assistant (Grok tokenizer,
> round 0 of the same probe questions): the old 23,904-character map against
> the new 6,463-character one moved round 0 by 5,288 tokens, 3.30 characters
> per token; the whole old map was 7.6k tokens for 24,170 characters, 3.18. It
> is an estimate: the provider's tokenizer decides the real count, and a
> Claude or Gemini tokenizer can differ by 10 to 20%. Saving the form merges
> `memory_config` (an omitted key keeps its stored value; a cleared field
> sends `null`, which removes the key), see `updateAgent`.

```
[tool definitions]                            ← front of every cached prefix (grant order)
[persona prompt + skills + data rule]         ← cache_control (changes on a config edit)
[Journal tier 1 + persona_notes]              ← cache_control (the reflector adds notes)
[conversation_digest — last N digests]        ← shares the next marker (small)
[corpus map]                                  ← cache_control (changes with content writes)
[volatile context — time line + heartbeats]   ← UNCACHED by design (changes every turn)
[Journal tiers 2 + 3 — picked per message]    ← UNCACHED (journal.md §4a)
[profile facts — top-K for this query]        ← UNCACHED (query-ranked, changes every turn)
   facts = top-K by (cosine + KIND-AWARE RECENCY) … PLUS preferences always-injected
[content_index hits — top 5]                  ← ranked by SALIENCE- + RECENCY-adjusted
   distance; system-docs (origin='system') excluded; bulk/marketing demoted;
   no item that a passage below already holds (its place goes to the next item)
[knowledge-graph relationships]               ← entity-anchored: relations of the
   entities whose facts matched ("Cross-Works banks_with Nedbank")
[relevant passages — auto-chunks]             ← the actual section text, not just
   the node summary
   + the rows of the first Table or file database here: the rows that hold a
   word of the question, read from its file per turn, at most 3,000 chars
[recent_turns — last N raw]                   ← drifts each turn
[new user message]                            ← retrieval embedding ENRICHED with
   recent turns when it has 8 words or less ("tell me more", "Seal flush plan?")
```

> **Cache hygiene (2026-06-10).** The cached blocks must be **byte-stable
> between turns** or every turn pays a full prefix re-write. Two per-turn
> ingredients used to live inside breakpoint 1 and silently broke this: the
> `Current time: …` line (millisecond ISO timestamp) and the query-ranked
> top-K facts. Both now render _below_ the breakpoints, the time line +
> heartbeat awareness via `buildChatMessages`'s `volatileContext` arg, facts
> as their own uncached block. Never fold per-turn text into the agent's
> system prompt at a call site; pass it through `volatileContext`.
>
> **Prefix stability (2026-09-23, spike 9, dev-memory-core page e9539aaf).** A change
> busts its own cached block and every block after it, and the ~55k-token tool
> list sits in front of all of them. So: tools, tool-group skills and tools per
> group resolve in the agent's GRANT order, never Postgres row order (row order
> changed on every boot); persona notes have their own marker, so a reflector
> note no longer re-writes the tools and persona; the digest shares the corpus
> map's marker to stay inside Anthropic's cap of four. Every model-call step
> records `meta.cache_fp` (`{tools, blocks[]}`, short hashes) so a cache miss
> shows which part changed. The 1-hour cache TTL was measured and rejected: most
> cold turns come more than an hour apart, where a 1-hour write only costs more.
> With `memory_config.journal_tiers = 'live'` the Journal leaves the front of
> the prefix too: tier 1 rides the persona-notes block, tiers 2 + 3 an uncached
> per-turn block ([journal.md §4a](journal.md#4a-tiers-memory_configjournal_tiers-2026-09-23)).
>
> **Every provider, not only Anthropic (2026-09-23).** Markers exist only on
> Anthropic routes (`anthropic/…`, `~anthropic/…` aliases, direct). The other
> routes (grok, OpenAI, Gemini) cache the longest byte-identical prefix on
> their own, so the same order matters there, and the stable blocks carry a
> `STABLE_PREFIX` tag (a symbol, never on the wire) that `cache_fp.blocks`
> hashes: on grok the fingerprint used to read `blocks: []` and could not
> show a prompt change. Each call also carries a per-agent affinity key:
> OpenRouter's `session_id = mantle-agent-<agentId>` (sticky routing to the
> upstream holding the warm prefix; `cache_fp.provider` records which one
> served the call) and, on grok routes, `x-grok-conv-id` (the `~x-ai/` alias
> included, and on the direct xAI adapter). Before the alias fix no fleet
> agent got it, and warm grok turns read 0.1% of the prompt from cache
> against 75% on Claude.

**The ranking factors (all in the one effective-distance expression):**

- **Hybrid**: the `search` tool / `searchNodes` fuse vector (spine) + FTS
  (booster) via weighted RRF (`semanticWeight` default 0.7). The responder's own
  content hits are vector-led.
- **Salience**: `effective = cosine + λ·(1 − nodes.salience)`. Bulk/marketing
  email (mapped from `emails.delivery_kind`) is demoted so it can't crowd out real
  content. A down-weight, never a filter. See [§7a](#7a-salience--down-weighting-bulk-content) below.
- **Recency**: `+ λ(kind)·(1 − e^(−age/τ))`. **Kind-aware**: episodic facts decay,
  semantic/preference don't, factual mildly; content mildly (anchored on the
  content's own date, an email's send date, not its sync time).
- **Kind-weighting is real now**: preferences are _always-injected_ (not left to a
  vector match); episodic/semantic/factual rank differently via recency. (Earlier
  this doc described kind-weighting that wasn't yet implemented; it is now.)
- **Graph axis**: `entityRelationsFor` injects the 1-hop relations of the turn's
  entities. The "filter by graph, rank by vector" pattern of [§4.3](#43-why-both-together),
  finally in the read path. See [`knowledge-graph.md` §6a](./knowledge-graph.md).
- **Chunks**: `searchChunks` pulls the closest _passages_ into context, so the
  model answers _from_ a document, not just knowing it exists.

Persona first (durable identity), then dialog memory, then per-query content +
graph + passages, then raw recent turns. Early blocks durable, late blocks live.
Up to three Anthropic cache breakpoints emitted here (persona prompt, persona
notes, digests + corpus map); the tool-loop adds one on the latest tail
message, four of four total.
Knobs: `memory_config.{fact_limit, content_hit_limit, chunk_limit,
digest_limit, corpus_map_limit, corpus_map_chars}`; env
`MANTLE_{SALIENCE_LAMBDA,RECENCY_*,QUERY_ENRICH}`.
`chunk_limit` defaults to 8 (the runtime `CHUNK_LIMIT_DEFAULT`, ~22k chars),
enough section passages to cover a long procedure/standard without forcing a
full file read every turn; a per-agent override still wins.

- **Identity (always-on "who you are")**: alongside the always-injected
  preferences, `buildIdentityContext` distils the user's **Journal** (the
  `journal` node type, see [`journal.md`](./journal.md)) into a compact
  `# About the user` block prepended to the cached system prompt on every turn.
  Deterministic (no LLM), bounded + category-grouped, empty when there are no
  journal entries, and opt-out per agent via `memory_config.inject_journal`. This is
  the user telling the memory core who they are in the first person, rather than the
  extractor inferring it, the strongest, most durable signal in Tier-1.

### 7a. Salience: down-weighting bulk content

`nodes.salience` (0..1, default 1.0; migration 0073) is a retrieval weight, blended
into every ranker. For email it's derived from the header classifier
(`emails.delivery_kind`: `marketing→0.25, list→0.5, automated→0.75, direct→1.0`,
see [`email-ingest.md`](./_archive/email-ingest.md)). It is **never** a filter: a marketing
email is still found by an explicit `search`. Set at ingest; legacy mail
reclassified by `pnpm -C server/web classify:backfill`. The audit caught newsletters
crowding out personal notes; this fixes it without losing anything.

### 7b. Supersession: the content-currency layer

`nodes.superseded_by` + `superseded_reason` (migration 0125) lift the facts-layer
lineage primitive (`facts.superseded_by`) to content: an uploaded file whose
content was migrated into a corrected page, or an explicitly-corrected node,
points at its living replacement. Measured motivation
(a work memory core, 2026-07): stale source files often carry MORE chunk vectors than the
pages that replaced them, so passage retrieval preferred the dead copy daily.

Mechanics: the demotion is **materialized into `salience`** at write time
(`version`/`migrated` → `MANTLE_SUPERSEDED_SALIENCE`, default 0.5; `corrected` →
`MANTLE_CORRECTED_SALIENCE`, default 0.3), so every existing ranker picks it up
with zero query changes, still a nudge, never a filter. On the read side,
`search_nodes` / `search_chunks` / `node_read` hits and the responder's
auto-context annotate superseded items with the **living end of the chain**
(`resolveSupersededTargets`, ≤5 hops; cycles are refused at write time) and the
context-block headers instruct the model to prefer the successor. Writers:
`page_from_file` / `page_from_note(s)` stamp `reason='migrated'` automatically
(`supersede_source: false` opts out), and the `content_supersede` tool
(owner-side only; `curation` group) handles corrections + undo. Emails and
folders are refused: email salience is ingest-assigned bulk-mail weighting
that a supersede/undo round-trip would clobber.

---

## 8. Build sequence

Each step delivers value standalone.

1. **`recent_turns`**: DONE (migration 0012, agent runner).
2. **`conversation_digest`**: DONE (migration 0013, summarizer agent).
3. **`packages/embeddings` + embedding_cache**: DONE (migration 0014).
   Shared `embed()`/`embedBatch()` via OpenRouter; content-hash cache
   makes re-embedding identical strings free.
4. **`facts` table + extractor agent (content_index + profile)**: DONE
   (migrations 0015/0016/0017/0018). Extractor runs on
   `pg_notify('node_ingested')`, writes summary + embedding to
   `nodes.data` / `nodes.embedding`, runs the ADD/UPDATE/DELETE
   classifier against existing facts, reconciles entity mentions to
   `entities` + adds `mentioned_in` edges. Configured via
   `memory_config.extract_types` (default `['note']`).
5. **Responder retrieves the full stack**: DONE. Embeds the inbound
   message once, vector-searches facts + content_index, prepends them
   with three Anthropic cache breakpoints (persona+facts / digests /
   content hits + turns).
6. **`persona` evolution**: DONE. Reflector agent runs every 10 min,
   appends to `agents.persona_notes` when it spots a style preference,
   relationship signal, or correction in recent dialog. Capped at 100
   notes per agent (oldest aged out FIFO).
7. **`entities` + graph traversal API**: DONE. `packages/search` exposes
   `searchEntities`, `entityNeighbors`, `entityFacts`, `entityMentions`;
   four matching MCP tools (`entity_search`, `entity_neighbors`,
   `entity_facts`, `entity_mentions`) ship the graph axis to Claude.
   Single-hop at first; the multi-hop walker shipped later as `graph_path`
   (since 0396 the `mantle_graph_walk` / `mantle_graph_path` functions).
8. **Web assistant surface**: DONE (MVP). `/assistant` page + `POST
/api/assistant/turn` route; new `assistant_messages` table (migration
   0021); shared `packages/runtime/src/agent` exports `buildChatMessages` +
   `captureLlmUsage` for both surfaces. Memory layers wired: persona +
   facts + content_index + recent assistant turns. Deferred: streaming
   (request/response for now) and conversation digests for the web (kicks
   in later once volume warrants).

Roughly a weekend per remaining step.

---

## 8a. Capacity & the split policy

Retrieval quality is protected by never letting any single index get large.
The policy: per memory core, **watch** at 10k documents / 100k passage vectors,
**split** at 20k / 250k; a breakout memory core is created via federation before
the loss a split would recover gets large. The document numbers come from the
scaling whitepaper; the passage numbers were measured on a 224k-chunk
single-topic corpus (recall@10 loses about 6 points per doubling, no cliff;
[`recall-eval.md`](./recall-eval.md), "Scale curve"). The dial also shows the
latest measured retrieval score, so size and quality read side by side.

Mechanics: `CAPACITY_POLICY` + `corpusCapacity` in
`packages/content/src/capacity.ts` (documents = non-branch nodes; passage
vectors = embedded `content_chunks`); the dashboard **Memory core capacity** dial
reads the worst axis as % of the split budget; the `brain_capacity` tool
exposes the same numbers to agents, and the weekly `brain_health` heartbeat
(see [`recall-eval.md`](./recall-eval.md)) alerts when a zone leaves green.
Meeting/transcript-heavy corpora hit the passage-vector axis first, the
summarize-before-embed ingest design keeps that axis flat.

## 9. What we deliberately don't do

- **No separate vector DB.** pgvector in one Postgres handles personal-
  scale data with room to spare. Pinecone et al. are right when you
  shard billions of vectors across regions; not us.
- **No separate graph DB.** Neo4j is right when traversal is the
  application's bottleneck. For one user's life, a level-by-level walk in
  plpgsql on a few thousand edges is fast and free.
- **No Mem0 / Letta / Zep as infrastructure.** We borrow the _patterns_
  (taxonomy, retrieval ordering, ADD/UPDATE/DELETE classifier, temporal
  edges) and implement them inside Mantle's Postgres. One store, one
  operational story, full ownership of every prompt and every schema.
  See [`architecture.md`](./architecture.md) for the broader reasoning.
- **No automated background fact mining of all historical content from
  day one.** The extractor runs on new ingest, not on a sweep of
  history. A one-off backfill script can replay older content into the
  memory layer once the pipeline is stable.
- **No user-visible sessions.** Sarah is continuous. Internally we may
  cluster turns into topics; the user never declares one.

---

## 10. Reading the code

Live today, in order of first read:

1. [`packages/db/src/schema/facts.ts`](../packages/db/src/schema/facts.ts),
   shape of a fact (factual / episodic / semantic / preference).
2. [`packages/db/src/schema/entities.ts`](../packages/db/src/schema/entities.ts)
   - [`entity-edges.ts`](../packages/db/src/schema/entity-edges.ts),
     the graph axis.
3. [`packages/embeddings/src/index.ts`](../packages/embeddings/src/index.ts),
   shared `embed`/`embedBatch` via OpenRouter, with hash-keyed cache.
4. [`server/api/src/agent/extractor.ts`](../server/api/src/agent/extractor.ts),
   per-item summary + embedding + facts + entity reconciliation. The
   ADD/UPDATE/DELETE/NOOP classifier prompt lives in here.
5. [`server/api/src/main.ts`](../server/api/src/main.ts) `loadContext()`,
   how persona / facts / digests / content_hits / turns get assembled
   into the responder's prompt.
6. [`packages/runtime/src/agent/messages.ts`](../packages/runtime/src/agent/messages.ts),
   `buildChatMessages` with three Anthropic cache breakpoints.
7. [`server/api/src/agent/summarizer.ts`](../server/api/src/agent/summarizer.ts),
   `conversation_digest` production from `recent_turns`.
8. [`server/api/src/agent/reflector.ts`](../server/api/src/agent/reflector.ts),
   persona_notes evolution from dialog signals.
9. [`server/web/scripts/extract-backfill.ts`](../server/web/scripts/extract-backfill.ts),
   re-fires `node_ingested` for existing nodes missing summary/embedding.

The full lookup at `/debug` shows recent digests, facts, content_index
coverage, persona_notes, Telegram chat state, and agent activity in
one server-rendered page.
