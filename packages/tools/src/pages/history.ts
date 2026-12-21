/**
 * Page history (docs/pages.md, "History"): the docs a page kept when a
 * commit published a new one. The store is @mantle/content pages/history.ts.
 * Listing and reading a version are for whoever reads the page. Restore is
 * for whoever may edit the page, as by hand: it writes the version into the
 * page's DRAFT only, so the author reviews it and commits (page_commit), and
 * that commit keeps the doc it replaces.
 */
import { getPageVersion, listPageVersions, restorePageVersion } from '@mantle/content/pages';
import { nodeUrl } from '@mantle/content';

import type { BuiltinToolDef } from '../types';
import { str } from '../coerce';
import { notFound, toolError } from '../errors';
import { PAGE_NODE_ID_PRE } from './common';
import { CS } from '../client-sourced-rule';

const PAGE_ID = { type: 'string', description: "The page's id (UUID) - from `page_list`." };
const VERSION_ID = {
  type: 'string',
  format: 'uuid',
  description: 'The version id, from `page_history_list`.',
};

export const page_history_list: BuiltinToolDef = {
  slug: 'page_history_list',
  policy: {
    matrix: { action: 'read', param: 'id', kinds: ['page'] },
    effect: 'read',
    spends: 'none',
    scope: 'any',
    // Earlier bodies may hold text taken out before the page was shared
    // with a peer: a peer asks first (audit, 2026-12-21).
    peerRisky: true,
    keyArea: 'pages',
  },
  preconditions: PAGE_NODE_ID_PRE,
  name: "List a page's versions",
  description:
    'List the earlier versions of a page, newest first. Each time a commit published a new body, the body it replaced was kept. Each version has its id, seq (v1, v2 ...), the page version it was, when it was replaced, and who replaced it. `mayRestore` says whether you may restore one. Read one with `page_history_get`; put one back with `page_history_restore`.',
  inputSchema: {
    type: 'object',
    properties: { id: PAGE_ID },
    required: ['id'],
  },
  handler: async (input, ctx) => {
    const id = str(input.id).trim();
    if (!id) return { ok: false, error: 'id is required' };
    try {
      const res = await listPageVersions(ctx.ownerId, id);
      if (!res) return notFound('page', id, 'page_list / search_nodes');
      ctx.step?.setOutput({ id, count: res.versions.length });
      return { ok: true, output: { id, versions: res.versions, mayRestore: res.mayRestore } };
    } catch (err) {
      return toolError(err, 'page_history_list');
    }
  },
};

export const page_history_get: BuiltinToolDef = {
  slug: 'page_history_get',
  policy: {
    matrix: { action: 'read', param: 'id', kinds: ['page'] },
    effect: 'read',
    spends: 'none',
    scope: 'any',
    // Earlier bodies may hold text taken out before the page was shared
    // with a peer: a peer asks first (audit, 2026-12-21).
    peerRisky: true,
    keyArea: 'pages',
  },
  preconditions: PAGE_NODE_ID_PRE,
  name: 'Read a version of a page',
  description:
    'Read one earlier version of a page (from `page_history_list`) as plain text (`content`), to compare it with the page now (`page_get`) or to find what changed. An earlier version is not in search: only the published body is.',
  inputSchema: {
    type: 'object',
    properties: { id: PAGE_ID, version_id: VERSION_ID },
    required: ['id', 'version_id'],
  },
  handler: async (input, ctx) => {
    const id = str(input.id).trim();
    const versionId = str(input.version_id).trim();
    if (!id || !versionId) return { ok: false, error: 'id and version_id are required' };
    try {
      const res = await getPageVersion(ctx.ownerId, id, versionId);
      if (!res) {
        return {
          ok: false,
          code: 'not_found',
          error: `page ${id} or version ${versionId} not found: list the versions with page_history_list`,
        };
      }
      ctx.step?.setOutput({ id, seq: res.version.seq });
      return { ok: true, output: { id, version: res.version, content: res.text } };
    } catch (err) {
      return toolError(err, 'page_history_get');
    }
  },
};

export const page_history_restore: BuiltinToolDef = {
  slug: 'page_history_restore',
  policy: {
    // With replace_draft it throws away a draft that is not kept anywhere.
    destructive: true,
    matrix: { action: 'edit', param: 'id', kinds: ['page'] },
    effect: 'write',
    spends: 'none',
    scope: 'any',
    itemArgs: [{ param: 'id' }],
    keyArea: 'pages',
    keySharedContent: true,
    clientSourced: CS.onNodes('id'),
  },
  preconditions: PAGE_NODE_ID_PRE,
  name: 'Restore a version of a page',
  description:
    "Put an earlier version of a page (from `page_history_list`) into the page's DRAFT. The published body does not change until a commit: the user reviews the draft in the editor and commits it, or you call `page_commit` when they ask. That commit keeps the body it replaces, so a restore is undone the same way. If the page already holds a draft, the call refuses unless `replace_draft` is true; ask the user before you throw a draft away.",
  inputSchema: {
    type: 'object',
    properties: {
      id: PAGE_ID,
      version_id: VERSION_ID,
      replace_draft: {
        type: 'boolean',
        description: 'Replace a draft the page already holds. Default false.',
      },
    },
    required: ['id', 'version_id'],
  },
  handler: async (input, ctx) => {
    const id = str(input.id).trim();
    const versionId = str(input.version_id).trim();
    if (!id || !versionId) return { ok: false, error: 'id and version_id are required' };
    try {
      const res = await restorePageVersion(ctx.ownerId, id, versionId, {
        replaceDraft: input.replace_draft === true,
      });
      if (!res.ok) {
        if ('draftExists' in res) {
          return {
            ok: false,
            error:
              'the page holds a draft: nothing was restored. Ask the user, then commit or discard the draft, or call again with replace_draft: true.',
          };
        }
        return {
          ok: false,
          code: 'not_found',
          error: `page ${id} or version ${versionId} not found: list the versions with page_history_list`,
        };
      }
      ctx.step?.setOutput({ id, restored: res.restored.seq });
      return {
        ok: true,
        output: {
          id,
          url: nodeUrl(id),
          restored: res.restored,
          draft: true,
          next: 'The version is in the draft. Commit it with page_commit when the user wants it live.',
        },
      };
    } catch (err) {
      return toolError(err, 'page_history_restore');
    }
  },
};

/** A page's history: list, read, restore a version. */
export const PAGE_HISTORY_TOOLS: readonly BuiltinToolDef[] = [
  page_history_list,
  page_history_get,
  page_history_restore,
];
