/**
 * The control service (docs/control-center.md, plan section 6), in the
 * base stub's place (base docs/editions.md, scripts/edition-stubs.txt): one
 * container on the Control Center only (compose profile `control`). No
 * port, no MCP, no route: it has the CC database and outbound https.
 *
 * The private key lives only here, in the container's own volume
 * (/control-key, kept out of the box backup). It is made on the first
 * start; its public key line goes to the database (control_service) for
 * the Fleet screen, and its fingerprint to the log, so an operator can
 * check the key on the screen is this container's own.
 *
 * Every few seconds it runs the boxes due a run (lib/ee/control/run.ts). Off
 * (the edition switch control-center not on): it idles and calls nothing, and the
 * CC code (the key, the run, the CC store) is never loaded.
 */
import { CONTROL_CENTER_SWITCH, editionFeature } from '@mantle/config';
import { log } from '@mantle/tracing';
import { runWorker } from './_runner';

/** The container's own volume (docker-compose.yml worker_control). */
const KEY_DIR = '/control-key';
const TICK_MS = 5_000;
/** The submissions sweep (lib/ee/control/collect.ts): its own timer and busy
 *  flag, so a ban run never waits for it. */
const SWEEP_MS = 5 * 60_000;

runWorker('control', async () => {
  if (!editionFeature(CONTROL_CENTER_SWITCH)) {
    log('control').info('The control-center switch is not on: the control service idles.');
    return;
  }
  const [
    { keyFingerprint, noteControlTick },
    { runDueBoxes },
    { loadOrMakeKey },
    { runSubmissionsSweep },
  ] = await Promise.all([
    import('@mantle/db/ee/control-center'),
    import('../lib/ee/control/run'),
    import('../lib/ee/control/key'),
    import('../lib/ee/control/collect'),
  ]);
  const { privateKey, line } = loadOrMakeKey(KEY_DIR);
  await noteControlTick(line);
  log('control').info(`control key fingerprint ${keyFingerprint(line)}`);
  let busy = false;
  let stopped = false;
  const timer = setInterval(() => {
    if (busy || stopped) return;
    busy = true;
    void noteControlTick(line)
      .then(() => runDueBoxes(privateKey))
      .catch((err) => log('control').error('tick failed:', err))
      .finally(() => {
        busy = false;
      });
  }, TICK_MS);
  let sweeping = false;
  const sweep = setInterval(() => {
    if (sweeping || stopped) return;
    sweeping = true;
    void runSubmissionsSweep(privateKey)
      .catch((err) => log('control').error('submissions sweep failed:', err))
      .finally(() => {
        sweeping = false;
      });
  }, SWEEP_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
    clearInterval(sweep);
  };
});
