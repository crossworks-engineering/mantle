/**
 * The control service's slot (docs/control-center.md, docs/editions.md):
 * the compose service `worker_control` (profile `control`) starts this
 * file. The Control Center is an edition's feature, so base ships this file
 * as a stub that idles: no key, no run, no call. An edition that has the
 * Control Center replaces this file, and only it, with its service
 * (scripts/edition-stubs.txt).
 */
import { log } from '@mantle/tracing';
import { runWorker } from './_runner';

runWorker('control', async () => {
  log('control').info('This image has no Control Center: the control service idles.');
});
