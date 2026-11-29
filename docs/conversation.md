# Unified conversation stream

**Status: SHIPPED (2026-06-03).** Every chat channel, web `/assistant`, Telegram,
and any future surface (WhatsApp, …), now writes ONE per-(owner, agent)
conversation store (`assistant_messages`), one summarizer rolls it up, and the
`/assistant` window renders all of it. This doc began as the plan-on-paper and is
now the as-built reference; the phase checklist in §8 maps each step to its commit.
The migration arc: schema `0071` (additive) → shared `conversation.ts` module → web
adopts it → unified summarizer → Telegram cutover + trigger swap `0072` → backfill →
UI.

Companion docs:

- [`architecture.md`](./architecture.md) §9b (Telegram responder), §9g (web
  `/assistant`), §9b' (digests), the per-surface detail, now pointing here for the
  unified model.
- [`replay.md`](./replay.md), "Remy" reads `conversation-digest` notes; her
  `find_window` matches by tag (re-key-safe) and `replay_window` reads web from
  `assistant_messages` (channel='web') + Telegram from `telegram_messages`.
- [`ai-workers.md`](./ai-workers.md) §5, the `summarizer` worker, now driven from
  a single per-agent entry point (`summarizeAgentConversation`).

---

## 0. The problem (what this replaced)

Before unification, every chat channel forked the entire stack. The two channels
duplicated four things each:

| Concern                      | Telegram                                                                                                                           | Web `/assistant`                                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Conversation store           | `telegram_messages` (keyed per **chat**)                                                                                           | `assistant_messages` (keyed per **owner+agent**)                                                                                      |
| History load                 | `loadContext` reads `telegram_messages` by `chat_id` ([main.ts:327](../server/api/src/main.ts))                                    | `loadContext` reads `assistant_messages` by `agent_id` ([assistant.ts:218](../server/web/lib/assistant.ts))                           |
| Digests                      | `summarizeChat(chatPk)` → notes keyed `data.chat_id`                                                                               | `summarizeWebConversation(ownerId)` → notes `source:web`                                                                              |
| Summarize trigger            | `summarize_due` on `telegram_messages` INSERT, payload `chat_id` ([0013](../packages/db/migrations/0013_conversation_digests.sql)) | `summarize_web_due` on `assistant_messages` INSERT, payload `owner_id` ([0044](../packages/db/migrations/0044_web_summarize_due.sql)) |
| Memory core node per message | yes (`type=telegram_message`)                                                                                                      | no                                                                                                                                    |
| Attachments                  | `telegram_messages.attachments` (file_ids)                                                                                         | ephemeral artifacts only, not persisted                                                                                               |

Adding WhatsApp means a _fifth_ copy of all of that. Three things make this worse
than it looks:

1. **Every channel re-implements memory.** History loading, digest production, the
   summarize trigger, and the prompt-build context are copy-pasted per channel and
   drift independently.
2. **The web summarizer is already per-_owner_, not per-_agent_**, a latent
   inconsistency with the "one stream per agent" goal, and the web responder passes
   `digests: []` so it never even reads its own digests back.
3. **There is no single place to _see_ a conversation.** A turn sent on Telegram
   never appears on `/assistant` and vice-versa, even though both are "the same
   assistant."

## 1. The goal

> For each agent, all comms (whatever channel they arrive on) end up in **one**
> conversation stream. The `/assistant` window for that agent shows everything
> (text, voice, images, from any channel). Exactly **one** summarizer runs over that
> stream. A single source of truth per agent.

Channels stop being pipelines and become **transports**: thin adapters that receive
on a wire, handle their own delivery concerns, and read/write the shared stream. The
responder, the summarizer, and the UI never know which channel a turn came from.

## 2. Target architecture

```
                ┌─────────────── transports (delivery + wire only) ───────────────┐
   web POST ───▶│  web        telegram-poll        whatsapp-poll (future)          │
                └───────────────┬───────────────────────┬─────────────────────────┘
                                ▼ recordTurn()           ▼ recordTurn()
                   ┌──────────────────────────────────────────────────┐
                   │  assistant_messages  (per owner+agent, +channel)   │ ◀ single source of truth
                   └───────────────┬───────────────────┬──────────────┘
                    INSERT trigger ▼                    ▼ loadConversationContext()
                  pg_notify('summarize_due', agent_id)  │
                                   ▼                     ▼
                   summarizeAgentConversation()    runToolLoop()  ─ reply ─▶ transport.send()
                                   ▼
                   conversation-digest notes (tagged by agent_id)
```

**Two axes, cleanly separated:**

- **Conversation + memory axis**: `assistant_messages`. Cross-channel, per agent.
  Owns history, digests, and display. This is the source of truth.
- **Transport + memory core axis**: `telegram_messages` (and a future `whatsapp_messages`).
  Owns dedup (`update_id`), threading (`message_id`), delivery state, attachment
  `file_id`s, and the `type=telegram_message` memory core node. Stays channel-specific.

The two are linked by a back-reference (`assistant_messages.external_ref`), but the
responder/summarizer/UI only ever touch `assistant_messages`.

### Why keep `telegram_messages` at all?

Because it does jobs the conversation stream shouldn't: Telegram-specific dedup,
delivery retries, the `file_id`s needed to download a voice clip, and the per-message
memory core node that makes an individual Telegram line findable by search. Per the design
decision (2026-06-03), raw-message **node-backing stays as-is**: the memory core axis is
unchanged. The conversation stream is a _separate, additional_ write, not a
replacement. This is a deliberate dual-write (see §7 Risks).

## 3. Schema change

Migration `0071_unified_conversation.sql`. Extend `assistant_messages`
([schema](../packages/db/src/schema/assistant-messages.ts)), chosen over a rename to
`conversation_messages` to keep the blast radius small (existing `/assistant` code,
indexes, recall queries keep working):

```sql
ALTER TABLE assistant_messages
  ADD COLUMN channel      text  NOT NULL DEFAULT 'web',   -- 'web' | 'telegram' | 'whatsapp'
  ADD COLUMN attachments  jsonb NOT NULL DEFAULT '[]',    -- [{kind,url?,mime?,caption?,nodeId?,fileId?}]
  ADD COLUMN external_ref jsonb;                          -- {accountId,chatId,messageId,updateId}

CREATE INDEX assistant_messages_owner_agent_channel_created_idx
  ON assistant_messages (owner_id, agent_id, channel, created_at);
```

- **`channel`**: drives the UI badge and which transport sends an outbound reply.
  Today: `web`, `mobile`, `telegram`, `whatsapp`, and `mcp` (a turn an MCP
  client answered as the agent and wrote back with `responder_turn_record`; its
  `model` is the client's model, `data.authored_by` names the client, and no
  phone push goes out for it; see [connecting-claude.md](./connecting-claude.md)).
- **`attachments`**: what makes voice/images render in `/assistant`. Shape maps onto
  the existing `Artifact` type the chat already renders
  ([assistant-client.tsx `ArtifactView`](<../jackdaw/app/(app)/assistant/assistant-client.tsx>)).
- **`external_ref`**: lets the Telegram sender thread replies and lets us
  dedup/back-link to the transport row without a join table.

### Trigger swap: deferred to cutover, NOT Phase 0

The column adds above are **additive and non-breaking** (defaults/nullable, so existing
rows and INSERTs are untouched); they ship in `0071` immediately.

The trigger swap below is the **one breaking step** and must NOT land before the code
is ready: the moment it applies, Telegram's `summarize_due` trigger and the
`summarize_web_due` trigger are gone and `summarize_due` starts carrying an `agent_id`
payload, which the current `main.ts` LISTEN handlers don't understand. So it ships in
a **separate cutover migration** (`0072_unified_conversation_triggers.sql`) landed
together with Phases 3 + 4 (Telegram writing `assistant_messages` + the unified
summarizer). A single trigger on the unified table then replaces both existing ones;
because _every_ channel now writes `assistant_messages`, one trigger covers them all,
keyed on the stream identity (`agent_id`):

```sql
CREATE OR REPLACE FUNCTION notify_summarize_due() RETURNS trigger AS $$
BEGIN PERFORM pg_notify('summarize_due', NEW.agent_id::text); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER assistant_messages_summarize_due_trg
  AFTER INSERT ON assistant_messages FOR EACH ROW
  EXECUTE FUNCTION notify_summarize_due();

DROP TRIGGER IF EXISTS telegram_messages_summarize_due_trg ON telegram_messages;
DROP TRIGGER IF EXISTS assistant_messages_summarize_web_due_trg ON assistant_messages;
-- the `summarize_web_due` channel is retired
```

> **Cost-safety note.** Per [MEMORY: cost-safety / no-reextract-trigger], this trigger
> only ever `pg_notify`s; it never itself runs an LLM. The summarizer's own
> threshold check (undigested < N) remains the gate that decides whether a model is
> actually called. No runaway risk introduced.

## 4. Shared conversation module

New file `packages/runtime/src/agent/conversation.ts`, the single read/write API both
surfaces call. This dedups the two near-identical `loadContext` copies.

```ts
recordTurn({ ownerId, agentId, channel, direction, text, model?, attachments?, externalRef? })
  → inserts one assistant_messages row, returns it.

loadConversationContext({ ownerId, agent, inboundText, queryVec? })
  → { personaNotes, facts, contentHits, digests, history }
     history = assistant_messages WHERE owner+agent, last N turns, ALL channels, chronological
     digests = conversation-digest notes WHERE data.agent_id = agent.id
```

History is reply text plus, on outbound turns whose persisted `toolStats` ledger
says something the prose may not, a one-line `[tool record: …]` suffix: failures,
approval-queued calls, and the artifacts written (id + title, captured from
write-style tools' own success output). This is the tool-outcome read-back from
the 2026-08 context-transfer audit (dev-memory-core task `64170cb0`): without it, "did
that work?" and "where did you update it?" were unanswerable once the reply
prose didn't restate the outcome. All-success read-only turns get no suffix, so
chat-only history is byte-identical to before.

Its twin is the **media read-back**: a turn carrying attachments gets a
`[media record: image "caption" = media:<node-id>]` line, on inbound turns (the
user's uploads) as well as outbound (what a tool produced). Same reasoning, same
silence when there's nothing to say. Without it the `attachments` column was
write-only as far as the model was concerned: an image generated on one turn
could not be named on the next, and the field failure was a page stored with a
`media:` id the model had rebuilt from the 8-char prefix the corpus map printed
then (the prompt prints whole ids now: the map, the content hits and the
passages, which also name their `from_ordinal` for `read_section`, and
the tool record of a past turn).
Only attachments with a `nodeId` are quoted, a transport handle (a Telegram
`fileId`) is not resolvable by the `media:` dialect, so quoting it would spend
tokens on something unusable. Three per turn, then `+N more`.

The write side is now gated too: every `media:` / `page:` / `mention:node:` id
in a page body is checked against a real node before the write lands (the
`markdown_refs` precondition, `packages/tools/src/preconditions.ts`).

The "per-agent, cross-channel" semantics live here. The digest filter changes from
`data.chat_id = chatPk` (Telegram) / `source = 'web'` (web) to a uniform
`data.agent_id = <agent>`.

## 5. Per-surface changes

### 5a. Web (`server/web/lib/assistant.ts`)

- `loadContext` → call `loadConversationContext` (it now also returns real digests,
  closing the current `digests: []` gap for free).
- Inbound/outbound inserts → `recordTurn(channel='web', attachments=[image artifact])`.
- Pass real `digests` into `buildChatMessages`. Lowest-risk surface (same table).

### 5b. Telegram (`server/api/src/main.ts`): as built

- **Keep** the `telegram_messages` insert (node, dedup, file_ids, delivery), the
  transport/brain record.
- **Add** `recordTurn(channel='telegram', externalRef={accountId,chatId,messageId},
attachments=[…])` for both inbound and outbound.
- **Where inbound is recorded:** in `handleMessage`, NOT the poll worker, the
  responder agent is only resolved at handle time (`resolveResponderAgent`), and the
  stream is per-agent. It runs right after the agent is resolved + voice is
  transcribed, before `loadConversationContext`; the atomic `processed`-claim earlier
  in `handleMessage` guarantees exactly-once. (This resolved the original "poll worker
  vs handleMessage" open question; poll time has no agent.) The inbound row is then
  excluded from its own context load via `excludeMessageId` + `before`.
- **Outbound** is recorded once per reply (full text) inside `persist_outbound`,
  alongside the per-chunk `telegram_messages` rows.
- `loadContext` → `loadConversationContext` (per-agent, cross-channel); the old
  per-chat `loadContext` is removed. Digests filter by `data.agent_id`, not chat.
- Outbound reply still sends via the bot (`sendMessage`/`sendVoice`), threading off the
  inbound message id. Telegram attachments (photos/voice/docs) are mapped onto the
  conversation row (`toConversationAttachments`) so they render in `/assistant`, no
  bytes stored, just `file_id` + (for ingested photos/docs) the file node id.

### 5c. Summarizer (`server/api/src/agent/summarizer.ts`)

- Collapse `summarizeChat(chatPk)` + `summarizeWebConversation(ownerId)` into one
  **`summarizeAgentConversation(ownerId, agentId)`** reading
  `assistant_messages WHERE owner+agent AND digest_node_id IS NULL`.
- Digest notes tagged `conversation-digest` + `agent:<id>`; `source` kept only as
  informational metadata, not a query key.
- Mark turns digested via `assistant_messages.digest_node_id`
  (`telegram_messages.digest_node_id` goes vestigial).
- `main.ts`: one `summarize_due` LISTEN handler keyed on `agentId`; delete
  `summarize_web_due` + `scheduleSummarizeWeb`.

### 5d. `/assistant` UI

- `recentAssistantMessages` / `assistantMessagesBefore` + the messages API return
  `channel` + `attachments`.
- [assistant-client.tsx](<../jackdaw/app/(app)/assistant/assistant-client.tsx>): map
  `attachments` → the existing `Artifact` shape (already renders `<audio controls>` +
  image preview); add a small channel badge on non-web turns.
- Telegram voice notes need a playable URL, served via the existing
  attachment-download route off the stored `file_id` / node id.

## 6. Backfill (one-time)

`server/web/scripts/backfill-conversation.ts`, dry-run by default (same convention as
`dedupe:edges`):

- For each `telegram_messages` row, insert a matching `assistant_messages` row
  (`channel='telegram'`, `agent_id` resolved from `chat.responder_agent_id` → the
  inbound channel's `agent_id` → highest-priority conversational agent (the
  channels model, docs/comms-channels.md; pre-refactor this was the account's
  `responder_agent_id`); map direction/text/attachments/`external_ref`; preserve
  `sent_at` → `created_at`).
- **Idempotent**: skip rows whose `external_ref.messageId` already exists.
- **Don't storm the trigger**: insert with the summarize trigger disabled (or a
  `backfill` short-circuit) so the backfill doesn't fire thousands of `summarize_due`
  notifies.
- **Re-key existing digests**: stamp `data.agent_id` onto pre-existing
  `conversation-digest` notes (they currently carry `data.chat_id` / `source`), or the
  responder briefly loses old digests after cutover.

## 6a. Per-login assistants (migration 0143)

Multi-admin logins (0111) share the anchor owner, so before 0143 every login
resolved to the SAME default agent, two co-admins chatting at once interleaved
in one thread, and each turn's history block fed the other person's words to the
model.

The fix rides on the split this document already established: because the stream
is keyed `(owner_id, agent_id)`, and the `conversation_changed` NOTIFY payload
(0091), read cursors (0090), digests and the inbox all key off the agent too,
giving a login its own agent row splits every one of them for free.

`agents.assigned_user_id` (nullable, `ON DELETE SET NULL`, partial-unique) binds
an agent to one login. Moving parts:

- **Clone**: `cloneAgentFields` (`server/web/lib/agent-clone.ts`, unit-tested)
  copies the source's route, prompt, skills, tool groups and `delegate_to`.
  It does NOT copy persona notes (they're about a different human) and cannot
  copy a Telegram binding (`channels` rows key off `agent_id`). Priority lands
  one BELOW the source, so `pickWebDefaultAgent`'s slug tiebreak can never let a
  clone become the memory-core-wide default for headless callers (reminders,
  heartbeats).
- **Identity, the `{{name}}` token.** A copied prompt named its SOURCE: an
  assistant called Tommy opened with _"You are Mira, an RBI specialist"_
  (observed live at v0.220.0). `name` and `system_prompt` are separate columns
  and nothing kept them in step, the same reason renaming any agent in
  `/settings/agents` left it introducing its old name. So the name is now a
  token, resolved once per turn:
  - `composeSystemPromptWithSkills` (`packages/runtime/src/agent/skills.ts`)
    substitutes `{{name}}` → `agents.name`. It resolves at that seam, not deeper
    in `renderPersonaBlock`, so Studio's composed-prompt preview shows exactly
    what the model sees (no hidden prompts). `agentName` is a REQUIRED option so
    a new call site cannot forget it.
  - The persona bank emits the token instead of interpolating a name, so fresh
    installs are name-agnostic. `PERSONA_NAME_TOKEN` is declared separately in
    `@mantle/content` (a browser-safe leaf that agent-runtime depends on,
    importing back would cycle); `persona-bank-token.test.ts` is the tripwire
    against drift.
  - Cloning rewrites whole-word occurrences of the source's name to the token,
    NOT to the new name, baking "Tommy" in would re-break on the next rename.
  - A prompt with no token is byte-identical, so existing memory cores' cached
    prefixes are untouched. `{{secret:service/label}}` is a different mechanism
    resolved in the HTTP dispatcher and is never matched.
- **Resolution**: `resolveAgentForActor` (`server/web/lib/assistant.ts`) at the
  HTTP boundary: explicit slug → the login's assigned agent → the runtime's
  memory core default. `resolveAssistantAgent` in `@mantle/runtime` is
  unchanged; it runs outside the request and must not learn about logins.
- **Cookie handshake**: `mantle_assistant_agent` is per-browser and sticky, so
  a co-admin already chatting to the shared agent would keep landing there. The
  thread payload carries `assigned: {slug, assignedAt}`; the client adopts a
  newer `assignedAt` once against a `localStorage` watermark.
- **Not privacy, then.** Before workspaces, content stayed keyed to the
  anchor, every login saw every agent in the picker, and `replay_window`
  replayed any thread: thread separation only. Since W7c each user reads
  only their own threads (section 6d), and replay reads only the asking
  login's own (docs/workspaces.md).
- **Releasing never deletes.** `DELETE /api/users/[id]/agent` only clears the
  binding; the agent and its archive stay, per the reasoning in migration 0127.

## 6b. Deleting an agent: keep or delete its conversation

`DELETE /api/agents/[id]?conversation=keep|delete` (`deleteAgent`,
`server/web/lib/agents.ts`). The stream is per agent, so once the agent row is
gone no UI can open its thread; the owner decides what happens to it.

- **`keep`** (the default, and what a bare `DELETE` does): the 0127 behaviour.
  `assistant_messages.agent_id` goes NULL by the FK's `ON DELETE SET NULL`; the
  turns stay replayable (`replay_window` reads web turns by owner) and the
  agent's digests stay in `find_window` and search.
- **`delete`**: in one transaction, the agent's `assistant_messages` rows and
  its `conversation-digest` notes (matched on `data.agent_id`, not the
  `agent:<slug>` tag, which a later agent can reuse) are removed, then the
  agent. Nothing agent-less is left for replay or search to return.
- Either way, read cursors and `channels` rows CASCADE, and traces stay (the
  audit log). Telegram transport rows (`telegram_messages` and their
  `telegram_message` nodes) are ingested memory core content, like emails, and are
  not touched; `replay_window` with `surface='telegram'` still reads them.
- The response is `{ ok, conversation, deletedMessages, deletedDigests }`. An
  unknown `conversation` value is a 400 and deletes nothing.
- Pinned by `server/web/app/api/agents/[id]/agent-delete.db.test.ts`.

## 6c. New chat: archived threads (migration 0231)

"New chat" in the UI (and `/new` on Telegram) archives the open chat and starts
a fresh one. The old chat stays saved and searchable under **Previous chats**.
The code and API say "archive"; the UI says "New chat" and "Previous chats".

**Data model: time ranges.** `chat_threads` holds one row per thread of an
agent's chat: `[started_at, archived_at)` over that agent's
`assistant_messages`. The open thread has no end, and there is at most one per
agent chat (`chat_threads_one_open_uq`). Messages never move and have no thread
column: a turn belongs to the thread whose range holds its `created_at`. An
agent with no row keeps its forever-thread (no lower bound), so nothing changes
until someone presses New chat.

**What the fresh chat reads** (`loadConversationContext`, lower bound = the open
thread's `started_at`):

| Path                                                       | Archived turns                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------- |
| History window (`history_limit`, default 20)               | out                                                                             |
| Digests (3 newest)                                         | out (`period_start >= started_at`)                                              |
| `history_recall` (Jev over older rows and the recent part) | out                                                                             |
| Follow-up query enrich                                     | out                                                                             |
| Content hits                                               | the archive summary note comes back **by relevance**, like any note             |
| Journal, pages, tasks, notes the agent wrote               | in, as before                                                                   |
| `find_window`                                              | in: digests plus one result per archived thread (`kind: 'thread'`, `thread_id`) |
| `replay_window`, search                                    | in                                                                              |

`snapshot.history.since` (and `continuedFrom`) on the context trace show the
bound.

**The summary note.** The archive request makes ONE model call on the
summarizer worker: the thread's digests plus its undigested tail (capped: 60
digests, 40 turns, 1,200 chars a turn), returning a title and a summary. It
writes a `note` (`data.kind = 'chat_archive'`, tag `chat-archive`, embedded with
`digestEmbedText`, path Notes / Auto-filed / Assistant) and stores its id and
the title on the thread. The extractor refuses it (terminal skip
`chat_archive`): no facts and no entities, because it blends the user's words
with the memory core's own answers. Cost: about 0.002 to 0.005 USD per archive on a
flash-lite summarizer. No trigger, no timer and no retry loop run it: if the
call fails (or there is no summarizer worker), the thread keeps a plain title
(its first user line) and `POST /api/assistant/threads/<id>/summarize` retries
on a person's click. A thread that has a summary is never summarised again.

**The summarizer and cuts.** A digest must never hold turns from both sides of
a cut. `summarizeAgentConversation` finds the oldest undigested turn; when it
sits in a closed range, the run digests that range alone, up to its end, even
below the threshold (a closed range never grows, so this is ceil(turns / batch)
runs, then never again). It rides the same `summarize_due` notify; nothing new
starts model work.

**Continue from this.** `POST /api/assistant/threads/<id>/continue` archives the
current chat (an empty one is only re-seeded) and opens a thread with
`seed_thread_id`. While that thread is open, the archived thread's summary leads
the digests ("Continued from the archived chat ..."), not its raw turns. A
previous chat with no summary (its call failed at archive time) is summarised
first, on that click only. An
archived thread is read-only: there is no route that writes into it.

**API** (owner-scoped, agent resolved like `/api/assistant/thread`):

- `GET /api/assistant/threads?agent=` lists threads, newest first, open on top.
- `POST /api/assistant/threads {agent?}` = New chat. `{archived, open}`;
  `archived: null` for an empty chat; 409 while a reply is still pending.
- `GET /api/assistant/threads/<id>` = one thread, its summary and its latest
  100 messages; older pages via `/api/assistant/messages?thread=<id>&before=`.
- `/api/assistant/thread` and `/api/assistant/messages` (no `thread`) return
  the OPEN thread only, plus `thread` (the open thread row, null if never
  archived) on the first.
- Telegram: `/new` (also `/newchat`, `/archive`) inside the per-chat lock; the
  command is not recorded and never reaches the model.

**Deleting an agent** with `conversation=delete` also removes its archive
summary notes; `chat_threads` rows CASCADE with the agent.

**Not yet** (later phases): the mobile app, auto New chat after idle
time (Jason: off), and the Forum v2 thread list (section 10a of the forum plan:
archived threads list under "your agent").

## 6d. One thread per user (migration 0269, workspaces W7c)

Each user has their own thread with each assistant, and reads only their own
threads: the owner's answer of 2026-10-11 ("Admin users no longer read other
users' chats"), the owner included (a second Admin user never reads the
owner's history with the Admin assistant).

- **Key.** A thread is `(owner, agent, login)`. Every `assistant_messages` and
  `chat_threads` row names its login: the stamp trigger (0250, widened in 0269)
  fills in the anchor login when no other login asked (a heartbeat, an owner
  Telegram bot), and 0269 gave every older row the anchor login. Row security
  on both tables: own login only, in a scope that holds the row's workspace.
  At most one open thread per `(agent, login)`; read cursors
  (`assistant_read_cursors`) are per `(agent, login)` too.
- **Reads.** `loadConversationContext` reads the history, the open thread, the
  follow-up enrich and the digests of one login (the turn's login, else the
  owner surface's, else the anchor). Below Admin it reads them for the login
  the turn answers (the Team assistant's turn). The summarizer
  (`summarizeAgentConversation`) digests each login's turns on their own; a
  digest carries `data.login_id` and `nodes.login_id`, is made in the agent's
  workspace (`withChatNoteHome`), and is read only for that login. The
  shipped Team assistant reads 3 digests since 2026-11-28 (before, 0: a
  member's chat had no memory past its history window); the upgrade sync
  carries that to the shipped Team responder. A hand-made assistant keeps
  the value it holds (a clone made before may hold 0: set its digest limit
  on the assistant's settings). Turns from before the change are digested
  too, by the same `summarize_due` notify of a new message: one batch of 20
  turns for each run, until the backlog of each thread is gone (a bounded
  catch-up, one cheap call a batch). An assistant of a workspace other than
  Admin with `digest_limit: 0` is not summarised, and the reflector never
  reflects on one of another workspace, whatever its digests: no new LLM
  work.
- **The member chat folded in.** `team_messages` rows of member logins are
  `assistant_messages` rows of the Team workspace's assistant now (same ids,
  `data.digest_skip`, `data.trace_id`, `data.used_private`); team-portal
  contact rows are history in `archive_team_messages`; `team_messages` is
  frozen. The copy raised no `summarize_due` or `conversation_changed`
  (both stay quiet where `mantle.conversation_notify = off`). A member's
  finished reply raises `login_notice` from `assistant_messages`.
- **Routes.** `/api/assistant/*` (turn, stream, messages, thread, threads,
  read, conversations, transcribe) serve any login for its own threads
  (`getChatLoginOr401`, `server/web/lib/assistant-chat.ts`). An assistant of a
  workspace other than Admin runs on the workspace turn engine
  (`server/web/lib/workspace-turn.ts`: no Journal, no "About the user", the
  member limits for a login that is not an Admin user). `/api/member/chat*`
  and `/api/team-admin/member-chats` answered 410 until arch A7 (no route
  since); the team chat tools
  (`team_chat_list`, `team_chat_read`) are retired (W7b), and the old portal
  threads are history in `archive_team_messages`.

## 7. Risks & call-outs

- **Multiple Telegram chats on one agent interleave** in the single stream. For the
  single-user setup (one bot per responder, DMs only) this is correct and desired,
  noted, not partitioned.
- **Reminders and heartbeats stay memory-core-wide**: they resolve one agent (the
  pinned `reminderAgentSlug`, or `heartbeats.agent_slug`), so a per-login
  assistant does not get its own reminders. Deliberate; per-login routing is
  separate work.
- **`/settings/config` "adopt" converges only the effective persona**
  (`syncPersonaSkills`), so it won't reach clones. The boot reconcile does,
  `reconcilePersonaCapabilitiesByRole` and `wireDelegation` both operate on every
  enabled responder/assistant, so clones stay current across version bumps.
- **Dual-write transactionality**: Telegram writes both `telegram_messages` and
  `assistant_messages`; wrap in one transaction so a crash can't half-record a turn.
- **Digest re-keying**: see §6; old digests must gain `agent_id` or be migrated.
- **Recall / `find_window`**: VERIFIED: Remy's `find_window` matches digests purely by
  the `conversation-digest` tag + period + embedding (it only reads `data.source` as a
  display label), so the re-key to `data.agent_id` is safe. `replay_window`, however,
  replayed raw turns from BOTH `telegram_messages` AND `assistant_messages`, after
  cutover a Telegram turn lives in both, so `surface='all'` would double-count it. Fixed
  in Phase 3: the `assistant_messages` branch is now filtered to `channel='web'` (Telegram
  still replays from `telegram_messages`, which stays authoritative).
- **Telegram short-term continuity at cutover**: the responder reads raw history from
  `assistant_messages` (per agent). Pre-cutover Telegram turns live only in
  `telegram_messages` until the Phase 6 backfill, and pre-cutover digests carry
  `data.chat_id` (not `data.agent_id`). So immediately after cutover a Telegram thread's
  short-term history + digests look empty until new turns accumulate. **Run Phase 6
  (backfill + digest re-key) promptly after Phase 3 to close this gap.** Replies keep
  working throughout; only recalled context is affected.
- **`flattenChatMessagesForAdapter`** rejects multimodal/tool messages; the summarizer
  path stays single-turn text, so unaffected, but worth a regression check.

## 8. Sequencing

Phases 0–5 are the core shippable arc; 6–7 are migration + cleanup. Suggested order,
committing per phase on `main` with `pnpm --filter @mantle/web run typecheck`:

```
0  schema (ADDITIVE only)         0071_unified_conversation.sql  ✅ columns + index, no trigger change
1  shared module                  packages/runtime/src/agent/conversation.ts            ✅
2  web onto shared module         server/web/lib/assistant.ts                             ✅
4  one summarizer                 server/api/src/summarizer.ts + main.ts                ✅
3  Telegram cutover               server/api/src/main.ts (inbound+outbound recordTurn,  ✅
                                   loadConversationContext) + summarizeChat removed
   + trigger swap                 0072_unified_conversation_triggers.sql                ✅
   + replay_window double-count   packages/tools/src/builtins-recall.ts (channel='web') ✅
5  UI: channel badge + attachments server/web/.../assistant-client.tsx + messages API  ✅
6  backfill + digest re-key       scripts/backfill-conversation.ts (pnpm backfill:conversation)  ✅
7  docs                           promote this file from DESIGN → as-built; update architecture.md §9b/§9g
```

> **Operator note:** the backfill is dry-run by default; `--apply` to write. It's
> idempotent (skips already-backfilled rows by `external_ref.telegramRowId` /
> `messageId`) and disables the `summarize_due` trigger for the insert burst.
> Run it once per environment **with the Phase 3 deploy** (it closes the Telegram
> short-term-continuity gap). Dev was backfilled 2026-06-03: 177 turns, 17 digests
> re-keyed (5 orphaned web digests with no referencing rows left as-is).

(Web before Telegram so the shared module is proven on the lower-risk surface first.)

## 9. Proof the abstraction holds: WhatsApp later

A new channel needs only: a poll/webhook worker that calls
`recordTurn(channel='whatsapp', …)`, and a send function keyed off `external_ref`.
**No** new conversation table, **no** new summarizer, **no** new history-loader, **no**
`/assistant` change beyond a badge glyph. That is the entire payoff of this refactor.
</content>
</invoke>
