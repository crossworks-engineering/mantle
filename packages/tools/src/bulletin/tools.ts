/**
 * A workspace's Bulletin over MCP (docs/bulletin.md): every user of the
 * workspace reads it (`bulletin_read`), and a Moderator of it changes it
 * (`bulletin_set`), as the screen does. MCP only: no agent is granted them.
 *
 * The route (GET and PUT /api/bulletin) runs these same handlers, and a
 * linked box reads a shared workspace's board with `bulletin_read`.
 */
import { z } from 'zod';
import { InputError } from '@mantle/std';
import { CS } from '../client-sourced-rule';
import { toolError } from '../errors';
import type { BuiltinToolDef, ToolHandlerResult } from '../types';
import {
  BULLETIN_DAYS,
  BULLETIN_LABELS,
  bulletinBoard,
  bulletinList,
  changeBulletin,
} from './board';

const NONE = 'No such workspace among yours: see workspaces_list.';

export const bulletin_read: BuiltinToolDef = {
  slug: 'bulletin_read',
  mcpOnly: true,
  policy: { effect: 'read', spends: 'none', scope: 'any' },
  name: "Read a workspace's Bulletin",
  description:
    "Read a workspace's Bulletin: the front page its Moderators make of its pages, notes, files and presents. With no argument it lists the workspaces that have one (and those you moderate). With `workspace` (an id) it returns that board: title, intro, and its cards, the lead first. A card's `id` is the item: read it with page_get, note_get or file_get.",
  inputSchema: {
    type: 'object',
    properties: { workspace: { type: 'string', description: "The workspace's id." } },
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    try {
      if (input.workspace === undefined) {
        return { ok: true, output: { workspaces: await bulletinList(ctx.ownerId) } };
      }
      const id = z.string().uuid().safeParse(input.workspace);
      const board = id.success ? await bulletinBoard(ctx.ownerId, id.data) : null;
      return board ? { ok: true, output: board } : { ok: false, error: NONE };
    } catch (err) {
      return toolError(err, 'bulletin_read');
    }
  },
};

/** What a change may say (the PUT body too). */
const Change = z.strictObject({
  workspace: z.string().uuid(),
  on: z.boolean().optional(),
  title: z.string().trim().max(120).optional(),
  intro: z.string().trim().max(400).optional(),
  hidden: z.array(z.enum(BULLETIN_LABELS)).max(BULLETIN_LABELS.length).optional(),
  order: z.enum(['pinned', 'newest']).optional(),
  lead: z.string().uuid().toLowerCase().nullable().optional(),
  days: z.literal(BULLETIN_DAYS).optional(),
  card: z
    .strictObject({
      id: z.string().uuid(),
      label: z.enum(BULLETIN_LABELS).nullable().optional(),
      summary: z.string().trim().max(400).optional(),
      pinned: z.boolean().optional(),
      draft: z.boolean().optional(),
      remove: z.boolean().optional(),
    })
    .optional(),
});

const labels = { type: 'string', enum: [...BULLETIN_LABELS] };

export const bulletin_set: BuiltinToolDef = {
  slug: 'bulletin_set',
  mcpOnly: true,
  policy: {
    matrix: { none: 'the workspace’s own setting, not an item: its Moderators write it' },
    effect: 'write',
    spends: 'none',
    scope: 'any',
    peerRisky: true,
    idempotent: true,
    recipe: { step: 'forbidden' },
    clientSourced: CS.always('it changes the front page every user of a workspace reads'),
  },
  name: "Change a workspace's Bulletin",
  description:
    'Change the Bulletin of a workspace you moderate: put an item up as a card, change or take off a card, or change the settings. Give only what changes. A new board is off: `on: true` shows it to every user of the workspace. An item goes up only if the workspace holds it: share it with the workspace first. Taking a card off never deletes the item.',
  inputSchema: {
    type: 'object',
    properties: {
      workspace: { type: 'string', description: "The workspace's id." },
      on: { type: 'boolean', description: 'Off, only its Moderators see the board.' },
      title: { type: 'string', maxLength: 120, description: "'' shows the workspace's name." },
      intro: { type: 'string', maxLength: 400, description: 'A short text under the title.' },
      hidden: { type: 'array', items: labels, description: 'Card labels left off the board.' },
      order: {
        type: 'string',
        enum: ['pinned', 'newest'],
        description: 'Which cards come first: the pinned ones, or the newest.',
      },
      lead: {
        type: ['string', 'null'],
        description: 'The item that leads the board; null: the first pinned card, else the newest.',
      },
      days: {
        type: 'integer',
        enum: [...BULLETIN_DAYS],
        description: 'How long a card stays; 0: until it is taken off. A pinned card stays.',
      },
      card: {
        type: 'object',
        description: 'One card, by its item. Not on the board yet: it is put up.',
        properties: {
          id: { type: 'string', description: 'The page, note, file or present.' },
          label: {
            type: ['string', 'null'],
            enum: [...BULLETIN_LABELS, null],
            description: 'What the card is called; null: no label.',
          },
          summary: { type: 'string', maxLength: 400, description: "'' shows the item's own." },
          pinned: { type: 'boolean', description: 'A pinned card comes first and stays.' },
          draft: { type: 'boolean', description: 'Only Moderators see a draft card.' },
          remove: { type: 'boolean', description: 'Take the card off the board.' },
        },
        required: ['id'],
      },
    },
    required: ['workspace'],
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    try {
      const parsed = Change.safeParse(input);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new InputError(`${issue?.path.join('.') || 'input'}: ${issue?.message ?? 'invalid'}`);
      }
      const { workspace, ...change } = parsed.data;
      return { ok: true, output: await changeBulletin(ctx.ownerId, workspace, change) };
    } catch (err) {
      return toolError(err, 'bulletin_set');
    }
  },
};

export const BULLETIN_TOOLS: readonly BuiltinToolDef[] = [bulletin_read, bulletin_set];
