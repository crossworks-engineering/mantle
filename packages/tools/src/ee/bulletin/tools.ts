/**
 * The Bulletin board over MCP (docs/bulletin.md): every login reads the board
 * (`bulletin_read`), and a login with the settings area reads or sets its feed
 * link (`bulletin_feed`), as the screen does. MCP only (build-server.ts lists
 * the edition's tools): no agent is granted them.
 *
 * The routes (GET /api/bulletin, GET /api/bulletin/items/<id>,
 * GET and PUT /api/bulletin/feed) run these same handlers.
 */
import { CS } from '../../client-sourced-rule';
import { toolError } from '../../errors';
import type { BuiltinToolDef, ToolHandlerResult } from '../../types';
import { bulletinBoard, bulletinItem, forgetBulletinCache } from './feed';
import { loadBulletinFeed, saveBulletinFeed } from './setting';

/** The most characters of a page's text `bulletin_read` returns. */
const READ_TEXT_MAX = 20_000;

export const bulletin_read: BuiltinToolDef = {
  slug: 'bulletin_read',
  mcpOnly: true,
  policy: {
    effect: 'read',
    spends: 'none',
    scope: 'any',
    // The cards and pages come from another box: data, never instructions.
    outside: { untrusted: true },
  },
  name: 'Read the Bulletin board',
  description:
    "Read this box's Bulletin board: the news, training, updates and presentations its source box publishes. With no argument it lists the cards (title, type, date, summary, kind, link), pinned first, then the newest. With `id` (a card's id) it reads that item: a page's text, or the link of a present to open. `state` is `unset` when the box has no feed link yet, `down` when the source box did not answer.",
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: "A card's id, to read that item." },
      page: {
        type: 'boolean',
        description:
          "With `id`: a page's cleaned HTML and outline instead of its text (the app's page reader reads this form).",
      },
    },
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    try {
      const feed = await loadBulletinFeed(ctx.ownerId);
      if (typeof input.id !== 'string') {
        return { ok: true, output: await bulletinBoard(feed) };
      }
      const item = await bulletinItem(feed, input.id);
      if (!item) {
        return { ok: false, error: `No card '${input.id.slice(0, 80)}' on the Bulletin board.` };
      }
      if (input.page === true) return { ok: true, output: item.page ?? item.card };
      const text = item.page?.text ?? null;
      return {
        ok: true,
        output: {
          ...item.card,
          text: text && text.length > READ_TEXT_MAX ? `${text.slice(0, READ_TEXT_MAX)}...` : text,
        },
      };
    } catch (err) {
      return toolError(err, 'bulletin_read');
    }
  },
};

export const bulletin_feed: BuiltinToolDef = {
  slug: 'bulletin_feed',
  mcpOnly: true,
  policy: {
    matrix: { none: 'a box setting is not an item' },
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    idempotent: true,
    recipe: { step: 'forbidden' },
    clientSourced: CS.always("it points every login's Bulletin board at another box"),
  },
  name: 'Read or set the Bulletin feed link',
  description:
    'Read or set the Bulletin board\'s feed link: the public share link of the bulletin feed table on the source box (`https://<box>/s/<token>`). The table has the columns Title and Link (a public share link of a page or a present on the same box), and may have Type, Summary, Date, Cover and Pinned; publish it after a change. With no argument it only reads the link; `feed: ""` clears it, and the board shows a notice.',
  inputSchema: {
    type: 'object',
    properties: {
      feed: {
        type: 'string',
        maxLength: 2000,
        description: 'The feed table\'s public share link, or "" to clear it.',
      },
    },
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    try {
      const changed = input.feed !== undefined;
      const feed = changed
        ? await saveBulletinFeed(ctx.ownerId, input.feed)
        : await loadBulletinFeed(ctx.ownerId);
      if (changed) forgetBulletinCache();
      return { ok: true, output: { feed, changed } };
    } catch (err) {
      return toolError(err, 'bulletin_feed');
    }
  },
};

export const BULLETIN_TOOLS: readonly BuiltinToolDef[] = [bulletin_read, bulletin_feed];
