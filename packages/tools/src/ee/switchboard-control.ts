/** The Switchboard's company switch over MCP, on the Control Center
 *  (docs/switchboard.md; ./switchboard.ts is every box's own tool). */
import { listSwitchboardBoxes, setSwitchboardOn, switchboardOn } from '@mantle/db/ee/switchboard';
import { CS } from '../client-sourced-rule';
import type { BuiltinToolDef } from '../types';
import { onCc } from './builtins-control';

export const control_switchboard: BuiltinToolDef = {
  slug: 'control_switchboard',
  mcpOnly: true,
  policy: {
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    idempotent: true,
    matrix: { none: "names no item: the Control Center's own switch" },
    clientSourced: CS.always('it opens or closes the chats between all boxes of the company'),
  },
  name: 'Switchboard of the fleet',
  description:
    "The Switchboard's company switch, and each box's place: `state` (in; out: the box's own Admin keeps it off; off, with `reason`: switch-off, its .env does not turn the switchboard feature on; bad-call, its release is too old), its number of people, the lines that wait for it, and when it was last connected. `on: false` closes every chat between boxes. `on: true` opens them, a person's act: ask the user to do it on the Fleet screen. With no argument it only reads.",
  inputSchema: {
    type: 'object',
    properties: {
      on: { type: 'boolean', description: "false closes it. true is a person's act." },
    },
  },
  handler: (input) =>
    onCc('control_switchboard', async () => {
      if (typeof input.on === 'boolean' && !(await setSwitchboardOn(input.on))) {
        return { ok: false, error: 'The control service has not started once on this box.' };
      }
      return {
        ok: true,
        output: { on: await switchboardOn(), boxes: await listSwitchboardBoxes() },
      };
    }),
};
