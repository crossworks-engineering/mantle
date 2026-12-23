/**
 * The Switchboard's settings over MCP (docs/switchboard.md). The chats
 * themselves are the messenger's tools: a person on another box is one more
 * participant there.
 *
 *  - `switchboard`, on every box with the edition switch: this box's place
 *    in the network, and its Admin's opt-out.
 *  - `control_switchboard`, on the Control Center: the company switch and
 *    each box's place.
 *
 * The routes GET and PATCH /api/switchboard and GET and PUT
 * /api/fleet/switchboard do the same.
 */
import { closeSwitchboard, switchboardStatus } from '@mantle/content/ee/switchboard';
import { areaSystem } from '../admin-gate';
import { CS } from '../client-sourced-rule';
import { toolError } from '../errors';
import type { BuiltinToolDef } from '../types';

export const switchboard: BuiltinToolDef = {
  slug: 'switchboard',
  mcpOnly: true,
  policy: {
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    idempotent: true,
    matrix: { none: "names no item: this box's one place in the network" },
    clientSourced: CS.always('it opens or closes this box to the people of other boxes'),
  },
  name: 'Switchboard of this box',
  description:
    "This box's place on the Switchboard, the direct chats between people on the boxes of one company: `state` (in; out: this box's Admin keeps it off; off: the company switch is off), when it connected or why it did not, and the other boxes with their number of people. `closed: true` takes this box out: no chat with another box, and its people are on no other box's list. `closed: false` puts it back, a person's act: ask the user to do it in Settings. With no argument it only reads.",
  inputSchema: {
    type: 'object',
    properties: {
      closed: { type: 'boolean', description: "true takes this box out. false is a person's act." },
    },
  },
  handler: async (input) => {
    try {
      return await areaSystem('settings', async () => {
        if (typeof input.closed === 'boolean') await closeSwitchboard(input.closed);
        return { ok: true, output: await switchboardStatus() };
      });
    } catch (err) {
      return toolError(err, 'switchboard');
    }
  },
};
