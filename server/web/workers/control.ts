/**
 * The control service (docs/control-center.md): one container on the
 * Control Center only (compose profile `control`). No port, no MCP, no
 * route: it has the CC database and outbound https.
 *
 * Its work is Enterprise Edition code (lib/ee/control/service.ts). Off (the
 * edition switch control-center not on), it idles and calls nothing, and
 * none of that code is loaded.
 */
import { CONTROL_CENTER_SWITCH, editionFeature } from '@mantle/config';
import { log } from '@mantle/tracing';
import { runWorker } from './_runner';

runWorker('control', async () => {
  if (!editionFeature(CONTROL_CENTER_SWITCH)) {
    log('control').info('The control-center switch is not on: the control service idles.');
    return;
  }
  const { startControlService } = await import('../lib/ee/control/service');
  return startControlService();
});
