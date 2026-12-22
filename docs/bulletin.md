# The Bulletin (Enterprise Edition, Atlas)

Every workspace can have a **Bulletin**: a front page of cards that its
Moderators make of the pages, notes, files and presents the workspace holds.
The local team reads it, and a box that the workspace is shared with reads
the same one, live and read only. So the local view is the preview.

## The switch

The switch key is `atlas` ([editions.md](editions.md), "Edition switches"). EE
registers it off. A box turns it on in its settings pack
(`"features": { "atlas": true }` in `pack.json`) or in its `.env`
(`MANTLE_EDITION_FEATURES=atlas=on`); the `.env` wins. Off, the route answers
404, the `bulletin_*` tools are in no process and no MCP list, and the client
hides the screen.

On, the menu header **Shared** ([federation.md](federation.md), "Shared
workspaces") is called **Atlas**, or what the pack's `sharedName` says
(`GET /api/shell` `features.sharedName`).

A board shows on a linked box only when both boxes have the switch on: the
source box gives the board, the receiving box asks for it.

The switch `bulletin` and its board, which read a feed table of another box
through a public link, are gone (2026-12-22). A pack or an `.env` that still
names `bulletin` turns nothing on.
`scripts/roll.sh` refuses to roll a box that has `bulletin` on, in its `.env`
or its settings pack, and says no `atlas`, to a release with the new name
(step 2k).

## What a board is

- **Cards.** A card names an item. Its title, its summary and its picture are
  read from the item each time, in the reader's own scope, and only while the
  workspace holds the item. So a card shows nobody an item they could not
  open, and an item taken off the workspace leaves the board. A Moderator may
  give the card a label (News, Training, Update, Presentation, Procedure,
  Lesson), its own summary, a pin, and the draft mark (only Moderators see it).
- **The picture** is the image file itself, or the first picture in a page or
  a note that the workspace holds too.
- **The lead** is the card a Moderator chose, else the first of the order:
  pinned first, then the newest (or the newest alone).
- **How long a card stays**: 30 days, 90 days, a year, or until it is taken
  off. A pinned card and the chosen lead stay. A card past its time is kept
  and not shown: a longer time shows it again, and its item can go up again
  as new. Taking a card off never deletes the item.
- A board that is off, or was never made, shows to Moderators only.
- A board that shows 60 cards is full: it takes no other card until a
  Moderator takes one off.

## Who

Every user of the workspace reads its board. A Moderator of it changes it. A
linked box reads as any user does; a box is never a Moderator, so it hears no
draft and no settings.

| Route               | Who                          | Tool            |
| ------------------- | ---------------------------- | --------------- |
| `GET /api/bulletin` | a user of the workspace      | `bulletin_read` |
| `PUT /api/bulletin` | a Moderator of the workspace | `bulletin_set`  |

The route runs the tools' own handlers (`packages/tools/src/ee/bulletin/`). A
receiving box reads `bulletin_read` as it reads the rest of a shared
workspace, by `GET /api/shared/:peer/:tool`.

## Where it is kept

In one column, `workspaces.bulletin` (migration 0420): the settings, and the
cards by item id. No title, text or picture is copied into it.
`mantle_ws_set_bulletin` writes it, for a Moderator, as
`mantle_ws_set_landing` writes the landing app.
