# Realtime (live UI)

Server-rendered screens that repaint the instant their data changes, no manual
refresh. Built on the Postgres `LISTEN/NOTIFY` Mantle already uses for ingest:
migration 0018 fires `pg_notify('node_ingested', <id>)` on **every** `nodes`
insert. We bridge that channel to the browser over SSE.

## How it flows

```
nodes INSERT ──(trigger 0018)──▶ pg_notify('node_ingested', id)
        │
   lib/realtime.ts  ── one app-wide LISTEN (dedicated connection)
        │            looks up the node's {type, ownerId} once, fans out
        ▼
  /api/realtime  ── SSE stream, per-owner, optional ?types= filter
        │
   useRealtime(types, onChange)  ── EventSource hook (auto-reconnect)
        ▼
   router.refresh()  ── re-runs the server component → new data paints in
```

## Add live updates to a screen (one line)

In a client component, after its initial server data is in props:

```tsx
import { useRealtime } from '@/components/realtime/use-realtime';
// …
const router = useRouter();
useRealtime(['event'], () => router.refresh());
```

If the component freezes its props in `useState` (for optimistic edits), also
sync them so a refresh actually updates the view:

```tsx
useEffect(() => setRows(initialRows), [initialRows]);
```

`types` filters by `node_type` (`['event']`, `['email']`, `['note', 'file']`,
…); omit/empty for all. The events screen
(`app/(app)/events/events-client.tsx`) is the reference consumer.

## Notes & guarantees

- **Owner isolation** is enforced server-side in `/api/realtime`, a change for
  another owner is never emitted.
- **One DB connection total.** A single shared LISTENer serves every connected
  tab; the SSE route only adds an in-process subscriber. The listener is a
  `globalThis` singleton so Next.js dev HMR doesn't stack duplicates.
- **Self-healing.** `EventSource` auto-reconnects on drop; a 25s heartbeat
  comment keeps idle connections off proxy/idle timeouts.
- **Scope today:** four node-flavoured channels, all fanned out the same way,
  `node_ingested` (migration 0018 trigger, every `nodes` insert: events, notes,
  files, emails, telegram, …) and `node_indexed` (the extractor's explicit
  `notifyNodeIndexed` after it writes `data.summary` + `embedding`). The second
  is what makes a freshly-summarised file repaint live; the insert alone has no
  summary yet. Other pure column updates still won't notify; emit on
  `node_indexed` (or add a table+channel) from the code that does the update.
  Tasks add two such table+channel pairs: `tasks_changed` (migration 0148
  triggers on task UPDATE/DELETE — covers deletes and rank/tags-only edits,
  which deliberately don't re-ingest; owner-id payload, broadcast typed
  `task`) and `comments_changed` (migration 0149 triggers on `node_comments`).
  Since 2026-10-09 nothing listens on `comments_changed`: the memory core has no
  comments, so no `comment` event is broadcast (the trigger stays, unheard).
- **A steady pace on the screen.** An extraction announces every file it
  finishes, so a big ingestion is a stream of events. A list screen does not
  load again for each one: the client's `useRefreshPace` shows a single change
  at once and holds a stream to one refresh each ten seconds, and a hidden tab
  refreshes once, when it is looked at. Use it for any `useRealtime` consumer
  that refetches lists.
- **The messenger** (`messenger_changed`, migration 0335): ids and a seq,
  never text, handed only to the streams of the conversation's participants
  (`subscribeMessenger`, the fan-out map) and sent on its own SSE route,
  `GET /api/messenger/stream`. The map drops a room on a participants
  event, keeps an entry 60 s at most, and empties when the last messenger
  stream closes and when the LISTEN comes back. See [messenger.md](messenger.md).

## Source of truth

| Concern                                 | File                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------- |
| The `node_ingested` trigger             | `packages/db/migrations/0018_node_ingested_trigger.sql`                       |
| The `tasks_changed` triggers            | `packages/db/migrations/0148_tasks_changed_notify.sql`                        |
| The `comments_changed` triggers         | `packages/db/migrations/0149_comments_changed_notify.sql`                     |
| The `node_indexed` notify (extractor)   | `packages/db/src/notify.ts` (`notifyNodeIndexed`)                             |
| LISTEN bridge + fan-out (both channels) | `server/web/lib/realtime.ts`                                                  |
| The `messenger_changed` triggers        | `packages/db/migrations/0335_messenger.sql`, `0336_messenger_fix_round_2.sql` |
| Messenger SSE endpoint                  | `server/web/app/api/messenger/stream/route.ts`                                |
| SSE endpoint                            | `server/web/app/api/realtime/route.ts`                                        |
| Client hook                             | `jackdaw/components/realtime/use-realtime.ts`                                 |
| Reference consumer                      | `jackdaw/app/(app)/events/events-client.tsx`                                  |
