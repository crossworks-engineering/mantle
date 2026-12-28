# Sharing and federation

Nothing leaves your memory core unless you send it out on purpose. Every item starts private, and each way out is scoped to what you chose and can be taken back.

## Workspaces

Inside the memory core, an item is shared by a grant to a workspace, in its **Access** panel. Every new item starts in one home workspace and nowhere else. Who reads what is on [Who can use a memory core](05-access-tiers.md).

## Public links

Share an item and MantleOS makes a link anyone can open without a login. Turn sharing off and the link stops working at once. **Settings > Shared links** lists every live link.

A link shows its item and the items you tick for it in the item's **Access** panel. An image or embed you add to a page that already has a link is not shown on the link until you tick it there.

## Federation

Federation links your memory core with someone else's. Each memory core stays its own; they answer each other only within what each side granted.

- You add the other memory core under **Settings > Peers** and swap tokens.
- You grant single items, or a whole kind (for example all pages, including pages you make later).
- A linked memory core reads no secret, until an Admin user turns on **Reveal secrets** for it. Then its people can reveal the secrets of a shared workspace, one by one. Email and journal can only be granted one item at a time.
- Revoking the peer closes both directions at once.

A peer can also connect over MCP as one of your logins ([MCP as a login](../07-api/02-mcp-login.md)).

## Example

Your partner runs their own MantleOS memory core. You pair the two memory cores and grant them your "Holiday plans" page. Their assistant asks yours, "what are the flight times?" Your memory core answers from that page only. Everything else in your memory core stays invisible to them.

## Next

- [Who can use a memory core](05-access-tiers.md)
- [Add users](../05-admin/07-logins.md)
- Deep developer references: [workspaces.md](../../workspaces.md), [sharing.md](../../sharing.md), [federation.md](../../federation.md)
