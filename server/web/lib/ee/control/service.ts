/**
 * The control service's work (docs/control-center-ee.md): its container
 * runs it on the Control Center only (workers/control.ts imports this module
 * only while the control-center switch is on).
 *
 * The private key lives only in the container's own volume (/control-key,
 * kept out of the box backup). It is made on the first start; its public key
 * line goes to the database (control_service) for the Fleet screen, and its
 * fingerprint to the log, so an operator can check the key on the screen is
 * this container's own.
 *
 * Every few seconds it runs the boxes due a run (./run.ts), and every few
 * minutes the submissions sweep (./collect.ts), each with its own timer and
 * busy flag, so a ban run never waits for the sweep.
 */
import { keyFingerprint, noteControlTick } from '@mantle/db/ee/control-center';
import { log } from '@mantle/tracing';
import { runSubmissionsSweep } from './collect';
import { loadOrMakeKey } from './key';
import { runDueBoxes } from './run';

/** The container's own volume (docker-compose.yml worker_control). */
const KEY_DIR = '/control-key';
const TICK_MS = 5_000;
const SWEEP_MS = 5 * 60_000;

/** Start the service; the stop function clears its timers. */
export async function startControlService(): Promise<() => void> {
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
}
