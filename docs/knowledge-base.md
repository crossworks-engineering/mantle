# The knowledge base: a view of Pages

A workspace can have a **knowledge base**: a third view of Pages, next to
Folders and Recent. Pages opens on it when the workspace has one. It shows the pages, files and presents of the workspace in
sections that its Moderators put in order, for people who come to read and not
to file. It is a view. Nothing moves and nothing is copied: a page stays in
its folder in Pages, a file in Files, a present in Present. Every box has it.
There is no switch.

## What a layout is

- **Sections**, in order. Each has a title, a short description, an icon, and
  one of two sources:
  - **A folder** of Pages, Files or Present, with its subfolders. It is live:
    what someone files there is in the section.
  - **Picked items**: pages, files and presents by hand, in the Moderator's
    order.
- **A step of the work**: a section with this tick stands in the row of steps
  above the other sections, in order.
- **Hidden**: the section stays in the layout and nobody sees it.
- **Start here**: up to five items to read first. They need no section.
- A title, a short text under it, and **on**. Off, only Moderators see the
  view. A knowledge base with no section to show counts as off.

What is in no section is not in the view. It is in Pages, Files or Present as
before.

## Who

Every user of the workspace reads it. A Moderator lays it out. An item shows
only while the workspace holds it, and only to a reader who may open it: the
reads run in the reader's own scope, so the view gives no access. A section in
which a reader sees nothing is left out.

| Route                                     | Who                          | Tool      |
| ----------------------------------------- | ---------------------------- | --------- |
| `GET /api/kb`                             | a user: the list             | `kb_read` |
| `GET /api/kb?workspace=<id>`              | a user of the workspace      | `kb_read` |
| `GET /api/kb?workspace=<id>&section=<id>` | a user of the workspace      | `kb_read` |
| `GET /api/kb?workspace=<id>&q=<words>`    | a user of the workspace      | `kb_read` |
| `PUT /api/kb`                             | a Moderator of the workspace | `kb_set`  |

The route runs the tools' own handlers (`packages/tools/src/kb/`). The tools
are in the MCP list only: no agent of the box is granted them.

## How it reads

- The front page gives each section's count and first three items, the items
  to start with, and the five newest changes in the sections.
- A section lists up to 1,000 items, by the folder they are in, in the tree's
  own order. Up to seven items it gives each one's summary too.
- A search looks only in the sections shown (the 20,000 items changed last),
  with the box's own search (`searchNodes`).
- An item's content comes from the item's own route: a page's published text,
  never its draft.

## Where it is kept

In one column, `workspaces.kb` (migration 0423): the settings, and the
sections with a folder's or items' ids. No title or text of an item is copied
into it. `mantle_ws_set_kb` writes it, for a Moderator, as
`mantle_ws_set_bulletin` writes the Bulletin ([bulletin.md](bulletin.md)).
A folder or an item that is deleted, or that the workspace no longer holds,
leaves the view and does not stop a change; the editor says it is gone.

## On a linked box

A box that a workspace is shared with reads its knowledge base live, with
`kb_read` over the link ([federation.md](federation.md), "Shared
workspaces"), as the box's own login: `kb_read` is one of
`SHARED_READ_TOOLS`. It shows a view that is on, and only what the workspace
holds. Nothing of it is kept on that box, and it is read only there. Its
Pages screen for the shared workspace opens on the view, as at home; a page
or a file in it is read as any other shared item is, and a present opens on
its own box.
