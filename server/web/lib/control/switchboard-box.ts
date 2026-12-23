/**
 * The subject box's side of the Switchboard's company switch
 * (docs/switchboard.md): the `switchboard` case of the signed route
 * (box.ts). The Control Center says on or off, and which place in the
 * network is this box's. The hub's address is the Control Center's own
 * (the box's .env line), never one the call names.
 *
 * The answer carries no secret: the hash of the token this box shows the
 * hub (lib/ee/switchboard/protocol.ts). A box without the edition switch
 * `switchboard` answers `off` and loads none of its code.
 */
import { z } from 'zod';
import { SWITCHBOARD_SWITCH, editionFeature } from '@mantle/config';

/** The call, as box.ts's switch takes it. */
export const SWITCHBOARD_CALL = z
  .object({
    op: z.literal('switchboard'),
    args: z.union([
      z.object({ on: z.literal(false) }).strict(),
      z
        .object({
          on: z.literal(true),
          boxId: z.string().uuid(),
          name: z.string().trim().min(1).max(200),
        })
        .strict(),
    ]),
  })
  .strict();

/** `in`: joined; `out`: this box's Admin keeps it off; `off`: the company
 *  switch, or this box's edition switch, is off. */
export type SwitchboardAnswer = {
  kind: 'switchboard';
  state: 'in' | 'out' | 'off';
  tokenHash: string | null;
  changed: boolean;
};

export async function joinCase(
  centerUrl: string,
  a: z.infer<typeof SWITCHBOARD_CALL>['args'],
): Promise<SwitchboardAnswer> {
  if (!editionFeature(SWITCHBOARD_SWITCH)) {
    return { kind: 'switchboard', state: 'off', tokenHash: null, changed: false };
  }
  const { joinFromCenter } = await import('../ee/switchboard/join');
  return joinFromCenter(centerUrl, a);
}
