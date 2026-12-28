/**
 * A workspace's knowledge base over MCP (docs/knowledge-base.md): every user
 * of the workspace reads it (`kb_read`), and a Moderator of it changes its
 * layout (`kb_set`), as the screen does. MCP only: no agent is granted them.
 *
 * The route (GET and PUT /api/kb) runs these same handlers.
 */
import { z } from 'zod';
import { InputError } from '@mantle/std';
import { embed } from '@mantle/embeddings';
import { CS } from '../client-sourced-rule';
import { toolError } from '../errors';
import { keyOrPeerVia, ownerKeysOff } from '../surface';
import type { BuiltinToolDef, ToolHandlerContext, ToolHandlerResult } from '../types';
import {
  KB_ICONS,
  KB_PICKED_MAX,
  KB_SECTIONS_MAX,
  KB_START_MAX,
  NO_WORKSPACE,
  changeKb,
  kbHome,
  kbList,
  kbSearch,
  kbSection,
} from './kb';

const uuid = z.string().uuid().toLowerCase();

const Read = z
  .strictObject({
    workspace: uuid.optional(),
    section: z.string().trim().min(1).max(40).optional(),
    q: z.string().trim().min(1).max(400).optional(),
  })
  .refine((v) => v.workspace || !(v.section || v.q), 'name the workspace too.')
  .refine((v) => !(v.section && v.q), 'give a section or a search, not both.');

/** The query's vector; without one the search goes by the words alone, as
 *  search_nodes does. */
async function vectorOf(ctx: ToolHandlerContext, q: string): Promise<number[] | undefined> {
  try {
    return await embed(ctx.ownerId, q);
  } catch {
    return undefined;
  }
}

/** A tool's arguments, or the first thing wrong with them. */
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new InputError(`${issue?.path.join('.') || 'input'}: ${issue?.message ?? 'invalid'}`);
}

export const kb_read: BuiltinToolDef = {
  slug: 'kb_read',
  mcpOnly: true,
  policy: { effect: 'read', spends: 'none', scope: 'any' },
  name: "Read a workspace's knowledge base",
  description:
    "Read a workspace's knowledge base: its pages, files and presents in the sections its Moderators laid out. With no argument it lists the workspaces that have one (and those you moderate). With `workspace` it returns the front page: what to read first, the sections, the latest changes. Add `section` for every item of one section, or `q` to search only what is in the knowledge base. An item's `id` is the item itself: read it with page_get, file_read or present_get.",
  inputSchema: {
    type: 'object',
    properties: {
      workspace: { type: 'string', description: "The workspace's id." },
      section: { type: 'string', description: "A section's id, from the front page." },
      q: { type: 'string', maxLength: 400, description: 'What to look for.' },
    },
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    try {
      const { workspace, section, q } = parse(Read, input);
      if (!workspace) return { ok: true, output: { workspaces: await kbList() } };
      const output = section
        ? await kbSection(workspace, section)
        : q
          ? await kbSearch(workspace, q, {
              queryEmbedding: await vectorOf(ctx, q),
              translate: !ownerKeysOff(ctx) && keyOrPeerVia(ctx) === null,
            })
          : await kbHome(workspace);
      if (output) return { ok: true, output };
      return {
        ok: false,
        error: section ? 'No such section: read the workspace’s front page first.' : NO_WORKSPACE,
      };
    } catch (err) {
      return toolError(err, 'kb_read');
    }
  },
};

/** What a change may say (the PUT body too). */
const Change = z.strictObject({
  workspace: uuid,
  on: z.boolean().optional(),
  title: z.string().trim().max(120).optional(),
  intro: z.string().trim().max(400).optional(),
  start: z.array(uuid).max(KB_START_MAX).optional(),
  sections: z
    .array(
      z
        .strictObject({
          id: z
            .string()
            .regex(/^[a-z0-9-]{1,40}$/)
            .optional(),
          title: z.string().trim().min(1).max(80),
          description: z.string().trim().max(200).default(''),
          icon: z.enum(KB_ICONS).default('book'),
          step: z.boolean().default(false),
          hidden: z.boolean().default(false),
          folder: uuid.nullable().default(null),
          items: z.array(uuid).max(KB_PICKED_MAX).default([]),
        })
        .refine((s) => !(s.folder && s.items.length), 'a section has a folder or items, not both.'),
    )
    .max(KB_SECTIONS_MAX)
    .refine((all) => {
      const ids = all.flatMap((s) => s.id ?? []);
      return new Set(ids).size === ids.length;
    }, 'two sections have the same id.')
    .optional(),
});

export const kb_set: BuiltinToolDef = {
  slug: 'kb_set',
  mcpOnly: true,
  policy: {
    matrix: { none: 'the workspace’s own setting, not an item: its Moderators write it' },
    effect: 'write',
    spends: 'none',
    scope: 'any',
    peerRisky: true,
    destructive: true, // sections and start replace the whole list; no revision
    recipe: { step: 'forbidden' },
    clientSourced: CS.always('it changes a view every user of a workspace reads'),
  },
  name: "Lay out a workspace's knowledge base",
  description:
    'Lay out the knowledge base of a workspace you moderate: its title, what to read first, and its sections in order. Give only what changes, but a list always whole: read `settings` with kb_read first, and send every section back with its id. A section shows a folder of Pages, Files or Present (live, with its subfolders) or items you pick. The workspace must hold them. No item is moved, changed or shared by this.',
  inputSchema: {
    type: 'object',
    properties: {
      workspace: { type: 'string', description: "The workspace's id." },
      on: { type: 'boolean', description: 'Off, only its Moderators see it.' },
      title: { type: 'string', maxLength: 120, description: "'' shows the workspace's name." },
      intro: { type: 'string', maxLength: 400, description: 'A short text under the title.' },
      start: {
        type: 'array',
        items: { type: 'string' },
        maxItems: KB_START_MAX,
        description: 'The ids of the items to read first, in order.',
      },
      sections: {
        type: 'array',
        maxItems: KB_SECTIONS_MAX,
        description: 'Every section, in order.',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'As kb_read gave it; none for a new section.' },
            title: { type: 'string', maxLength: 80, description: 'Its name, as readers see it.' },
            description: {
              type: 'string',
              maxLength: 200,
              description: 'What it holds, in a line.',
            },
            icon: { type: 'string', enum: [...KB_ICONS], description: 'Its picture.' },
            step: {
              type: 'boolean',
              description: 'Show it as a step of the work, in order, above the other sections.',
            },
            hidden: { type: 'boolean', description: 'Keep it in the layout, show it to nobody.' },
            folder: {
              type: ['string', 'null'],
              description: 'A folder’s id: the section shows what is filed in it.',
            },
            items: {
              type: 'array',
              items: { type: 'string' },
              maxItems: KB_PICKED_MAX,
              description: 'Without a folder: the ids of pages, files and presents, in order.',
            },
          },
          required: ['title'],
        },
      },
    },
    required: ['workspace'],
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    try {
      const { workspace, ...change } = parse(Change, input);
      return { ok: true, output: await changeKb(ctx.ownerId, workspace, change) };
    } catch (err) {
      return toolError(err, 'kb_set');
    }
  },
};

export const KB_TOOLS: readonly BuiltinToolDef[] = [kb_read, kb_set];
