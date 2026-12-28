---
title: Pages
toolGroups: [pages-draft, pages, page-share]
---

## Pages

Pages are rich documents for writing you would hand to someone: a proposal, a
runbook, meeting notes, a spec. They hold headings, tables, columns, to-do
lists, callouts and diagrams. Type `/canvas` to embed a Present canvas: the
page shows its picture, and a click opens the live canvas over the page (see
Present).

- **New page** creates one, in a folder or at the top level. Drag pages in
  the tree into the order you want; everyone sees the same order.
- Edits are saved as a **draft**. Readers keep seeing the last published
  version until you press **Publish**.
- **Review changes** shows what Publish will make live. **Revert the draft to
  the last published version** throws the whole draft away.
- **Marker** marks the sections you want the Pages specialist to work on.
- **Edit as markdown** shows the page as plain markdown text.
- **Access** lists the page's home workspace and every workspace it is
  shared with. Use **Add workspace** to let a workspace's users read it,
  with **Writable** on to let them edit it. **Make an open link** gives a
  read-only link anyone can open.

### The knowledge base of a workspace

A workspace can show its pages, files and presents as a **knowledge base**: a
front page with a search, the steps of the work, what to read first and what
changed lately, and a section for each subject. Pages opens on it when the
workspace has one. **Folders**, at the top left, brings the folders back.

When the workspace is shared with another box, the people there read the same
knowledge base in their own menu, under the name of the workspace. They can
change nothing, and an item or a section that is not shared does not show.

A Moderator lays it out with **Edit layout**. A section shows a folder, and
follows what is filed there, or items you pick. Nothing is moved or copied,
and nobody sees an item they may not open. Turn **Readers see it** off to work
on the layout first.

## Assistant

- "Write this up as a page called Site Handover."
- "Add a section at the end about the generator service."
- "What did the handover page say about the pump?"
- "Make the handover page public and give me the link."
- "Add the Safety folder as a section of our knowledge base." (over MCP)

The assistant's edits land in the draft too. Look at them, then publish, or ask
it to publish or discard the draft for you.

## Technical

A page's body is a JSON document stored on the page row, with the draft in a
separate column until you publish. Everything a page holds can be written as
markdown, so the assistant can write a page as plain text. The published text
is chunked and embedded, so passages turn up in search and in the assistant's
answers.

The assistant works through `page_create`, `page_update_draft`,
`page_commit`, `page_discard_draft` and block tools such as
`page_block_update`, which change one block without rewriting the page.
Sharing uses `page_share` and `page_unshare`. Deleting a page or overwriting
the live version is kept to the Pages specialist.
