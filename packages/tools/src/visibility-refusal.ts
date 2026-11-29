/**
 * The folder system's visibility confirm, as the agent tools speak it
 * (docs/folder-tree.md, "Confirm first"): a write that would change who can
 * see items is refused with the list, and the model is told to ask the user
 * and repeat with `confirm: true` only once they agree. Shared by the tree
 * tools (builtins-tree.ts) and the Files tools (files/*).
 *
 * Only a MOVE of an existing item asks. A new item (made, uploaded, copied
 * or exported into a folder) takes the folder's sharing, like every other
 * item in it, with no confirm (owner's word, 2026-11-12): its tools keep a
 * `confirm` input (NEW_ITEM_CONFIRM_INPUT) only so older callers still pass.
 */
import { TreeVisibilityError } from '@mantle/content/tree';
import { busyMessage, inAppRunWrite, isBusy } from '@mantle/db';
import { toolError, type ToolFailure } from './errors';

/** The `confirm` input every such tool declares (an undeclared key is
 *  dropped by the MCP bridge's schema, so the tool could never go ahead). */
export const CONFIRM_INPUT = {
  type: 'boolean',
  description:
    'go ahead although it changes who can see items; only after the user agreed to the changes a first call listed',
} as const;

/** The `confirm` input of a tool that makes a NEW item: ignored, kept so an
 *  older agent that still sends it is not refused. */
export const NEW_ITEM_CONFIRM_INPUT = {
  type: 'boolean',
  description:
    "ignored: a new item takes its folder's sharing with no confirm (kept so older callers still work)",
} as const;

/** The refusal text for a TreeVisibilityError (or a busy write: another
 *  change held the rows), or null for anything else. */
export function visibilityRefusal(err: unknown): string | null {
  if (isBusy(err)) return busyMessage(err);
  if (!(err instanceof TreeVisibilityError)) return null;
  // A team app's write (member-app-tools.ts rule 7) never confirms one, and
  // is told no list: the titles and workspace names are the runner's to
  // see, not the app's (whose data every user of the app reads).
  if (inAppRunWrite()) {
    return 'A team app never changes who can see a file: this would make a workspace start or stop reading it. Move it by hand in Files instead, or pick a folder the same workspaces read.';
  }
  const names = (list: Array<{ name: string }>) => list.map((w) => w.name).join(', ');
  const shown = err.diff.changes
    .slice(0, 10)
    .map((c) => {
      const parts = [
        c.alsoVisibleTo.length ? `also visible to ${names(c.alsoVisibleTo)}` : '',
        c.removedFrom.length ? `no longer in ${names(c.removedFrom)}` : '',
      ].filter(Boolean);
      return `'${c.title}' ${parts.join('; ')}`;
    })
    .join(', ');
  return (
    `this changes which workspaces see ${err.diff.total} item(s) (${shown}${err.diff.total > 10 ? ', …' : ''}). ` +
    'Tell the user what changes; call again with confirm: true only once they agree.'
  );
}

/** Said by every agent tool that writes a note's or a page's content
 *  (migration 0208): an embed is shared with the item. */
export const EMBEDS_SHARED =
  " What it embeds (images, files, drawings, child pages, any item by id) is readable by whoever reads it, a shared folder's readers included, whatever kind it is, for as long as it stays shared.";

/** The reply for an error a visibility-checked write caught: the confirm
 *  text (code `confirm`; `busy` for a held write), else toolError. */
export function visibilityOrToolError(err: unknown, where: string): ToolFailure {
  const refused = visibilityRefusal(err);
  if (refused) return { ok: false, code: isBusy(err) ? 'busy' : 'confirm', error: refused };
  return toolError(err, where);
}
