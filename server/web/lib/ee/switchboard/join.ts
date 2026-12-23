/** What a box does when its Control Center says the company switch
 *  (lib/control/switchboard-box.ts calls this with the edition switch on). */
import { joinSwitchboard } from '@mantle/content/ee/switchboard';
import type { SwitchboardAnswer } from '../../control/switchboard-box';
import { SWITCHBOARD_PATH, boxToken, tokenHash } from './protocol';

export async function joinFromCenter(
  centerUrl: string,
  a: { on: false } | { on: true; boxId: string; name: string },
): Promise<SwitchboardAnswer> {
  if (!a.on) {
    return { kind: 'switchboard', tokenHash: null, ...(await joinSwitchboard(a)) };
  }
  const hubUrl = `${new URL(centerUrl).origin}${SWITCHBOARD_PATH}`;
  const boxId = a.boxId.toLowerCase();
  const { state, changed } = await joinSwitchboard({ on: true, hubUrl, boxId, name: a.name });
  return {
    kind: 'switchboard',
    state,
    tokenHash: state === 'in' ? tokenHash(boxToken(hubUrl, boxId)) : null,
    changed,
  };
}
