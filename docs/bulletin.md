# The Bulletin board (Enterprise Edition)

A Workspace screen with preview cards: news, training, updates and
presentations that one source box publishes for every box of a company.
Each box reads them from the source box through public share links. It
stores nothing, and it adds no table.

## On the source box

1. Make a table, the **bulletin feed table**, with these columns (names in
   any case):

   | Column  | Needed | What                                                       |
   | ------- | ------ | ---------------------------------------------------------- |
   | Title   | yes    | the card's title                                           |
   | Link    | yes    | a public share link of a page or a present on the same box |
   | Type    | no     | News, Training, Update, Presentation, or any word          |
   | Summary | no     | the card's text; a page with none shows its first lines    |
   | Date    | no     | newest first                                               |
   | Cover   | no     | a picture link; a page with none shows its first picture   |
   | Pinned  | no     | a checkbox; pinned cards come first                        |

2. Share the table by a public link. Share each item (page or present) by
   its own public link and put that link in the Link column.
3. Publish the table after a change: a draft row does not show.

A public link is open to all who hold it. Put no client data in a
bulletin item.

A Link of another box, or of a web page, shows as a card that opens in a
new tab; the board reads nothing from it.

## On each box

Set the feed link, the table's public share link (`https://<box>/s/<token>`):

- on the Bulletin screen, at the bottom (a login with the settings area), or
- over MCP: `bulletin_feed` with `feed`. With no argument it reads the link;
  `feed: ""` clears it.

## The switch

The switch key is `bulletin` (base `docs/editions.md`, "Edition switches").
EE registers it off. A box turns it on in its settings pack
(`"features": { "bulletin": true }` in `pack.json`) or in its `.env`
(`MANTLE_EDITION_FEATURES=bulletin=on`); the `.env` wins. Off, the routes
answer 404, the `bulletin_*` tools are in no process and no MCP list, and
the client hides the menu item (GET /api/shell `features.edition`).

The screen is in base mantle-client (`/bulletin`, its menu item in
Workspace after Pages), so the desktop app shows it too. Every login may
open it, as its routes serve members.

## What a login sees

- The cards: the pinned first, then the newest, at most 60.
- A page opens on this box, in the page reader. Its text is cleaned here by
  an allow list (`packages/tools/src/ee/bulletin/clean-html.ts`): nothing that
  can run or load stays, and its pictures load from the source box.
- A present opens its public link in a new tab. A present cannot be framed
  here: the source box allows no other site to frame a shared canvas
  (`frame-ancestors 'self'`), and the client frames only its own brain
  (`client/web/lib/csp.ts`, `frame-src`).
- No feed link: a short notice. Source box down: a notice; nothing else on
  the box is affected.

Over MCP, `bulletin_read` lists the cards, or with `id` reads one item's
text.

## How it reads

The routes and the tools run one implementation
(`packages/tools/src/ee/bulletin/`):

| Route                           | Who                   | Tool            |
| ------------------------------- | --------------------- | --------------- |
| `GET /api/bulletin`             | every login           | `bulletin_read` |
| `GET /api/bulletin/items/<id>`  | every login           | `bulletin_read` |
| `GET`, `PUT /api/bulletin/feed` | a login with settings | `bulletin_feed` |

The board reads the table's `/s/<token>/view` and `/s/<token>/rows` (at
most 500 rows), then each item's `/s/<token>/view`, four at a time. It
keeps the board for 2 minutes (30 seconds when the source did not answer)
and each item for 10 minutes, in memory only. So a box reads the source at
most about 60 times in 2 minutes, well under the source's limit of 120
share views a minute per address. Each read goes through the egress check
(`egressFetch`), with an 8 second limit.

The feed link is kept on the brain's profile row (`bulletinFeed`), as the
search languages are.
