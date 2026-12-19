/**
 * Shared workspaces, the receiving box's reader (docs/federation.md,
 * "Shared workspaces: a box is a user"). A user of a workspace that holds a
 * linked box (a workspace resource of kind `peer`, migration 0415) reads
 * what that box shares with this brain, live, over the link's MCP endpoint,
 * as the box login the other side bound us to. Nothing is copied here.
 *
 * Two checks, in this order:
 *  1. The caller's scope holds the peer: a `peer` resource row it may read
 *     (row security gives a login the resources of its own workspaces).
 *  2. The tool is a read on the list below. Release 1 reads only; the
 *     source box's own Write switch still decides any write there.
 * Then the peer's row and token are read and the call is made on the
 * system pool by the reason `connector-call`, as a workspace connector's
 * remote call is: the peer's own credentials, no brain content.
 */
import { sql } from 'drizzle-orm';
import { asSystem, db } from '@mantle/db';
import { currentWorkspaceScope } from '@mantle/db/viewer';
import { peerCallTarget } from '@mantle/content';
import { UUID_RE } from '@mantle/std';
import { log } from '@mantle/tracing';
import type { ToolHandlerResult } from './types';
import { CALL_TIMEOUT_MS, openPeerTarget, resultOutput } from './builtins-peer-mcp';
import { toolError } from './errors';

const logger = log('shared-read');

/** What a reader hears when the linked box cannot be reached. */
export const SHARED_UNREACHABLE =
  'The linked box did not answer. Try again later, or ask an Admin user to check the link in Settings > Peers.';

/** The source box's tools a shared read may call: its core reads. */
export const SHARED_READ_TOOLS = [
  'workspaces_list',
  'folder_list',
  'file_list',
  'file_get',
  'file_read',
  'page_list',
  'page_get',
  'note_get',
  'node_read',
  'read_section',
  'search',
  'search_chunks',
] as const;

export type SharedReadTool = (typeof SHARED_READ_TOOLS)[number];

export function isSharedReadTool(tool: string): tool is SharedReadTool {
  return (SHARED_READ_TOOLS as readonly string[]).includes(tool);
}

/** Whether the caller's scope holds the linked box `peerId`. Outside a
 *  workspace scope there is no caller to hold it: no. */
export async function scopeHoldsPeer(peerId: string): Promise<boolean> {
  if (!currentWorkspaceScope() || !UUID_RE.test(peerId)) return false;
  const res = await db.execute(sql`
    select 1 from workspace_resources
     where type = 'peer' and ref_id = ${peerId.toLowerCase()}
     limit 1`);
  return (res as unknown as unknown[]).length > 0;
}

/** Read `tool` on the linked box `peerId` with `args`, for a user of a
 *  workspace that holds it. The result is the other box's content: untrusted. */
export async function sharedRead(
  ownerId: string,
  peerId: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<ToolHandlerResult> {
  const id = peerId.toLowerCase();
  if (!isSharedReadTool(tool)) {
    return { ok: false, error: `${tool || 'tool'}: not a shared read.` };
  }
  if (!(await scopeHoldsPeer(id))) {
    return { ok: false, error: 'No workspace of yours holds this linked box.' };
  }
  // The one exit: the peer's row and token, and the session they open.
  const s = await asSystem(
    async () => openPeerTarget(ownerId, await peerCallTarget(ownerId, id)),
    'connector-call',
  );
  if ('error' in s) {
    // The transport's own words may carry the box's reply: logged, not shown.
    logger.warn('shared read: could not open the linked box', s.error);
    return { ok: false, error: SHARED_UNREACHABLE };
  }
  try {
    const res = await s.client.callTool(
      { name: tool, arguments: args },
      { timeout: CALL_TIMEOUT_MS },
    );
    return resultOutput(res);
  } catch (err) {
    return toolError(err, 'shared_read', `${s.peerName}: `);
  } finally {
    await s.close();
  }
}
