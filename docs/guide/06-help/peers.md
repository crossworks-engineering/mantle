---
title: Linked memory cores
toolGroups: [federation]
---

## Linked memory cores

Linked memory cores are other people's MantleOS memory cores, and this screen sets what each one may read
from yours. Each memory core stays separate; a linked memory core can only ask yours questions
about what you shared with it. A new linked memory core sees nothing.

Two memory cores link with two tokens, one for each direction. To link one:

1. Press **Link a memory core**. Under **Their memory core**, enter a **Name** (only you
   see it) and their **Address**, then press **Add memory core**. If they already
   linked you, paste **Their token (if you have it)** too.
2. Copy **Your token for them**. It is shown once. Send it to the other
   owner, with this memory core's address shown on the screen.
3. When their memory core shows a token for you, open the link and paste it under
   **Their token**. Neither side has to go first.

Lost your token for them? Open the link and press **New token for** (their
name). The old token stops working at once. The **Connection** switch turns a link off
without removing it.

Then choose what they see. **Share whole categories** shares every item of a type (Pages, Notes, Files,
Contacts, Tables, Drawings, Events, Tasks), including ones you add later.
Below that, **Search an item to share** shares single items.

**Tools (MCP)** is separate. **Acts as** is **Nobody (share only)** at
first. Set it to **Owner (admin)** or a member login, and the linked memory core can call
this memory core's tools with that login's rights. Choosing the owner makes a new
token for them. **Write** stays off unless you turn it on. Even with Write
on, a linked memory core (like an API key) may not change the content of a page or a note
others read: one granted to a workspace other than Admin, or with a public
link. Change those in the app. **Risky tools allowed**
is only for a linked memory core that acts as the owner, at most 64 tools, and most links
need none.

You can also ask Claude, connected to both memory cores over MCP, to link them
and share a workspace. It needs a System user on each. No token is shown: the
two memory cores swap a link code (`mtllink_...`), which opens nothing by
itself. A link that acts as the owner is still made on this screen.

## Assistant

- "Does her memory core have the insurance renewal date?"
- "Ask the accountant's memory core for last year's filing."

Answers come from the linked memory core's data as it is now, and say which linked memory core they came
from. If the linked memory core removes a share, the next question returns nothing.

## Technical

Each linked memory core has two tokens, one per direction. The token they gave you is sealed
with your master key; for the token you gave them, only a hash is kept.
Removing a linked memory core stops both tokens and drops every share. A question inside
what you shared is answered without asking you, so the share list is the
whole boundary. Every request from a linked memory core is written as a `federation_request`
trace.

The assistant uses `peer_list`, `peer_query`, `peer_search_chunks`,
`peer_node_get` and `peer_tools`. More detail: [Sharing and
federation](../04-concepts/06-sharing-and-federation.md).
