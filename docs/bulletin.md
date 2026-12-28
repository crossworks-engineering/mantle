# The Bulletin

Every workspace can have a **Bulletin**: a front page of cards that its
Moderators make of the pages, notes, files and presents the workspace holds.
The local team reads it, and a box that the workspace is shared with reads
the same one, live and read only. So the local view is the preview.

## On and off

The Bulletin is part of every box (owner, 2026-12-28), and every workspace
starts without one. A Moderator turns it on for the workspace, on the
workspace's own screen (Settings > Workspaces) or with `bulletin_set`
(`on: true`). The client shows its menu item only to a user who has a board
that is on. Off again, only the Moderators see the board, and nothing on it
is lost.

A board shows on a linked box when it is on and holds a card
([federation.md](federation.md), "Shared workspaces").

Before that day it was an Enterprise feature, behind the edition switch
`atlas` (first `bulletin`). A settings pack or an `.env` that still says one of
them is fine: it does nothing now. The pack's `sharedName` does nothing
too, because the menu names each shared workspace itself. `GET /api/shell`
still says `features.edition.atlas: true`, for a desktop app from before that
shows its menu item by it.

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

The route runs the tools' own handlers (`packages/tools/src/bulletin/`). A
receiving box reads `bulletin_read` as it reads the rest of a shared
workspace, by `GET /api/shared/:peer/:tool`.

## Where it is kept

In one column, `workspaces.bulletin` (migration 0420): the settings, and the
cards by item id. No title, text or picture is copied into it.
`mantle_ws_set_bulletin` writes it, for a Moderator, as
`mantle_ws_set_landing` writes the landing app.
