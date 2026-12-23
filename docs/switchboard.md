# The Switchboard: chats between the boxes of one company

The Switchboard lets a person on one box write to a person on another box of
the same company, in the messenger they already use, with files and phone
alerts. It is a company's own service, not a public one: only boxes linked to
the company's Control Center ([control-center.md](control-center.md)) can
join, and one company's network never meets another's.

It is Enterprise Edition code behind the switch `switchboard`, off by default
([editions.md](editions.md)).

Step 1, described here, is direct chats between people. Groups across boxes,
@handles across boxes, shared content and agents that ask agents on another
box are later steps.

## How it fits together

```
box A                          the Control Center's box                 box B
messenger (the store)          hub (compose profile `switchboard`)      messenger (the store)
  outbox  ── connector ──────▶ queue: held until box B has it ────────▶ connector ── chat line
  delivery mark ◀───────────── status: delivered, or failed and why ◀── the same connection
```

- **The messenger is the store.** Each box keeps its own copy of the chat in
  the tables it already has ([messenger.md](messenger.md)). The hub keeps no
  history.
- **The hub** (`server/web/workers/switchboard.ts`, compose service
  `switchboard`) runs on the Control Center's box only. Its public address is
  that box's own, at `/switchboard`.
- **The connector** runs inside the push worker, which every box has. The box
  calls the hub and stays connected (a WebSocket). The hub never calls a box,
  so a box behind a firewall needs no way in. It must reach the Control
  Center's box on port 443.
- **The Control Center** decides who is in the network: its list of linked
  boxes, and its own box. Its control service tells each box to join, on each
  run.

| Part                                | File                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------- |
| The hub                             | `server/web/lib/ee/switchboard/hub.ts`                                     |
| The connector                       | `server/web/lib/ee/switchboard/connector.ts`                               |
| What the two say to each other      | `server/web/lib/ee/switchboard/protocol.ts`                                |
| A chat with a person on another box | `packages/content/src/ee/switchboard.ts` (a login's own request)           |
| What the connector stores           | `packages/content/src/ee/switchboard-connector.ts`                         |
| The hub's rows                      | `packages/db/src/ee/switchboard.ts`, `switchboard-hub.ts`                  |
| The box's answer to the join        | `server/web/lib/control/switchboard-box.ts`, `lib/ee/switchboard/join.ts`  |
| Tables                              | migration 0422                                                             |

## Set it up

1. On each box, in its `.env` (or its settings pack):

   ```sh
   MANTLE_EDITION_FEATURES=switchboard=on
   ```

2. On the Control Center's box, both switches and the profile:

   ```sh
   MANTLE_EDITION_FEATURES=control-center=on,switchboard=on
   COMPOSE_PROFILES=...,control,switchboard
   ```

3. Each box must reach the Control Center's box on 443. The Control Center
   already reaches each box; this is the other direction. A gateway in
   between must pass WebSockets and must not cut a connection that is quiet
   for less than 50 seconds (the box says ping every 20).
4. A System user turns the company switch on: **Fleet > Overview >
   Switchboard**. The control service tells every box on its next run, which
   starts at once.

The Fleet screen then shows each box: in, out (its own Admin keeps it off), or
off with the reason (`switch-off`: step 1 is not done there; `bad-call`: its
release is too old), its number of people, how many lines wait for it, and
when it was last connected.

**Off again.** The company switch off closes every chat between boxes at
once. A box's own Admin can take that box out in **Settings > Services**
("Chats with other boxes"). A box that is unlinked from the Control Center is
out at once. Its people leave the other boxes' lists at the same moment, the
chats stay readable on each box, and no new line goes. A line that still
waited on the box is marked "Not delivered". A line the hub had already taken
for a box that left fails within the hour; while the company switch is off it
waits, and goes when the switch comes on again. After 30 days it fails, also
while the switch is off.

A box that is unlinked and linked again has a new place: its old chats stay
readable, and a new message starts a new chat.

## What a person sees

- **New message** has a section "People on other boxes". It finds a person by
  a part of the name or of the box's name, or by an email typed in full.
- Such a chat shows the box's name beside the person's name.
- A line that an agent or a key wrote on a person's account shows "via" and
  its name on the other box too.
- My line shows how far it got: sending, sent (the hub has it), delivered (the
  other box stored it), or "Not delivered" and why. Delivered does not mean
  read.
- Text, replies, files (10 MB each, 5 a line, as in every chat), an edit and a
  delete go across. Reactions, mentions, handles, typing, "online" and calls
  do not.
- A new line rings the phone as a line of this box does ("The push of a
  line", in [messenger.md](messenger.md)).

Over MCP the messenger tools do the same: `messenger_directory` lists such a
person as kind `remote`, and `messenger_create` and `messenger_send` work as
for anyone else. A line from another box starts no agent turn, as no
direct chat does.

## Delivery

- A line and its outbox row are written in one transaction: nothing is sent
  that was not stored, and nothing stored is forgotten.
- Each side takes an item off only after the other has stored it. After a cut
  an item is given again, and the box stores it once (`remote_id` is unique in
  a chat).
- Items to one box go in order.
- A line waits up to 30 days for a box that is away; then its sender reads
  "Not delivered". At most 1,000 lines and 1 GB of files wait from one box for
  another.
- The files of a waiting line are in the hub's folder
  (`${MANTLE_DATA_DIR}/switchboard/held`) and go when the box has them. An
  upload lands in `in` beside it. The line takes the files it names from
  there, and what is left goes with it, or after an hour when no line came.
- Each box has one budget at the hub, whatever its connection: 3,000 short
  lines or 180 MB of files at once, then 300 lines or 19 MB a minute
  (`hub.ts`, `spend`). A box that is over it waits. One that does not wait
  for its answers, as the connector does, is cut off.

## Who can do what

Two checks at the hub decide everything:

1. **The connection.** A box shows a token. The hub compares its hash with the
   one the Control Center noted for a box that is linked and joined now. Every
   request then acts as that box, never as one a message names.
2. **The line.** Its sender is on the sending box's people list, and its
   reader on the reading box's. The name the reader sees comes from those
   lists.

The token is made from the box's own session secret, for one hub and one place
in it. The Control Center learns only its hash, over the signed call. The hub's
address is the Control Center's own (the box's `.env` line), never one a call
names. The hub holds no key of the Control Center.

**What each box learns about the others:** the box's name, and each active
login's name and a SHA-256 of its email (not shown; a box that knows how the
company makes its addresses could guess it). So every login of every box in the
network can see the names of all the others. Keep a box out when its people
must not be seen (a box where another company's people have logins, for
example).

**What the hub's box can read:** the text and files of a line while it waits.
There is no end-to-end encryption: the hub is the company's own IT box.

**Accepted risks.** A box whose server is taken over can write to people of the
other boxes as any login of its own, with any name on its own list, inside its
budget. The chat and the phone alert always show its box's name.
Unlink it, or turn the company switch off.

**Person-only acts.** Turning the company switch on, and putting a box back
in, are a person's acts. An agent may do the opposite of each
(`control_switchboard`, `switchboard`).

## Tests

- `server/web/lib/ee/switchboard/switchboard.db.test.ts`: a real hub and two
  boxes on a real database: a line and its files both ways, an edit, a delete,
  a cut connection, a box taken out, a token of nobody, a false sender.
- `server/web/lib/ee/control/cc-only*.test.ts`: the hub's code loads on a
  Control Center only.
- `server/web/lib/push/message-push.test.ts`: the push of a line.
- mantle-client: `e2e/workspace/switchboard.spec.ts`.
