/**
 * The Switchboard hub (docs/switchboard.md): one container on the Control
 * Center's box only (compose profile `switchboard`). It carries chat lines
 * between the boxes of one company; the front door sends it `/switchboard`.
 *
 * Its work is Enterprise Edition code (lib/ee/switchboard/hub.ts). Without
 * the edition switches `control-center` and `switchboard` it idles: it
 * listens on nothing, and none of that code is loaded.
 */
import { CONTROL_CENTER_SWITCH, SWITCHBOARD_SWITCH, editionFeature } from '@mantle/config';
import { log } from '@mantle/tracing';
import { runWorker } from './_runner';

/** The container's own volume (docker-compose.yml switchboard): the files of
 *  lines that wait for their box. */
const FILES_DIR = '/switchboard-files';

runWorker('switchboard', async () => {
  if (!editionFeature(CONTROL_CENTER_SWITCH) || !editionFeature(SWITCHBOARD_SWITCH)) {
    log('switchboard').info('The switches are not on: the hub idles.');
    return;
  }
  const { startHub } = await import('../lib/ee/switchboard/hub');
  const { SWITCHBOARD_PORT } = await import('../lib/ee/switchboard/protocol');
  const hub = await startHub({ port: SWITCHBOARD_PORT, dir: FILES_DIR });
  return () => hub.stop();
});
