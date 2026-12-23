/**
 * Push-notify worker. LISTENs on `conversation_changed` (the trigger from
 * migration 0091, also driving the SSE live stream), `pending_changed`
 * (approvals), `needs_you_changed` (migration 0186: a provider outage or a
 * parked extraction) and `file_read_failed` (a file the brain could not read)
 * and, for every **outbound** turn, seals a teaser
 * to the ADMIN devices and hands it to Mantle Push (push-notifications.md
 * §8/§10). Those three are the owner's side: admin devices only.
 *
 * `login_notice` (migration mobile_roles_push) is the member's and the client's side: a
 * reply in a login's own chat thread, a review result on its item, a new
 * comment. Each goes to the devices of the ONE login it concerns
 * (lib/push/login-notify.ts). Sends only: nothing here starts LLM work. Its own dedicated LISTEN connection — a
 * separate process from the web app, so it doesn't share the web's in-process
 * realtime bridge.
 *
 * It also holds the box's one connection to the Switchboard hub
 * (docs/switchboard.md), on a box with the edition switch `switchboard`: the
 * connection must live in one process, and a line from another box must
 * reach the phone.
 *
 * Runs as `bun run worker:push:dev` locally and the `worker_push` service in prod.
 *
 * The NOTIFY fires twice for a streamed turn: on the 'pending' insert (empty
 * text) and on the finalize update (migration 0156). Only the finished one is
 * pushed — see wantsOutboundPush.
 *
 * NOTE (M2): trigger policy is "push every outbound turn." Foreground
 * suppression (don't notify a device that's actively streaming) is handled
 * client-side in the app (M3/M4) — it drops the local notification when
 * foregrounded. A server-side belt (skip if the device pinged SSE <15s ago) is a
 * later refinement; see §10.
 */
import postgres from 'postgres';
import { PENDING_CHANGED_CHANNEL } from '@mantle/tools';
import { LOGIN_NOTICE_CHANNEL, NEEDS_YOU_CHANGED_CHANNEL } from '@mantle/content';
import {
  pushApproval,
  pushNeedsYou,
  pushOutbound,
  pushReadFailed,
  pushReadPartial,
  wantsOutboundPush,
} from '../lib/push/notify';
import { createLoginNoticeHandler, warnIfSchemaBehind } from '../lib/push/login-notice-handler';
import { runWorker } from './_runner';
import { SWITCHBOARD_SWITCH, editionFeature, env } from '@mantle/config';
import { FILE_READ_FAILED_CHANNEL, FILE_READ_PARTIAL_CHANNEL, systemDatabaseUrl } from '@mantle/db';
import { log } from '@mantle/tracing';
import { errorMessage } from '@mantle/std';

interface ConversationChange {
  ownerId: string;
  agentSlug: string;
  direction: 'inbound' | 'outbound';
  /** Row status (migration 0156); absent from the pre-0156 trigger payload. */
  status?: 'pending' | 'complete' | 'failed';
  /** The login whose thread changed (0269); absent from the older payload. */
  loginId?: string | null;
}

async function handleConversation(payload: string): Promise<void> {
  let c: ConversationChange;
  try {
    c = JSON.parse(payload) as ConversationChange;
  } catch {
    return; // malformed — drop rather than crash the listener
  }
  if (!c?.ownerId || !c?.agentSlug || !wantsOutboundPush(c)) return;

  try {
    const r = await pushOutbound(c.ownerId, c.agentSlug, c.loginId ?? null);
    if (!r.skipped) {
      console.log(
        `[push-notify] ${c.agentSlug}: delivered ${r.delivered}/${r.attempted}` +
          (r.dropped ? ` (dropped ${r.dropped} dead)` : ''),
      );
    }
  } catch (err) {
    if (!warnIfSchemaBehind(err)) {
      console.error('[push-notify] send failed:', (err as Error).message);
    }
  }
}

// pending_changed's payload IS the owner id (not JSON) — see @mantle/tools.
async function handlePending(ownerId: string): Promise<void> {
  if (!ownerId) return;
  try {
    const r = await pushApproval(ownerId);
    if (!r.skipped) {
      console.log(`[push-notify] approvals: delivered ${r.delivered}/${r.attempted}`);
    }
  } catch (err) {
    if (!warnIfSchemaBehind(err)) {
      console.error('[push-notify] approval send failed:', (err as Error).message);
    }
  }
}

// "Needs you" (migration 0186): what was pushed, per process, and one
// handler at a time, so a burst of events can never push one arrival twice.
const needsYouSeen = new Set<string>();
let needsYouChain: Promise<void> = Promise.resolve();

function handleNeedsYou(ownerId: string): void {
  if (!ownerId) return;
  needsYouChain = needsYouChain.then(async () => {
    try {
      const r = await pushNeedsYou(ownerId, needsYouSeen);
      if (!r.skipped) {
        console.log(`[push-notify] needs-you: delivered ${r.delivered}/${r.attempted}`);
      }
    } catch (err) {
      if (!warnIfSchemaBehind(err)) {
        console.error('[push-notify] needs-you send failed:', (err as Error).message);
      }
    }
  });
}

// A file the brain could not read (FILE_READ_FAILED_CHANNEL): one push to the
// admins, at most one in READ_FAILED_PUSH_EVERY_MS; one handler at a time.
const readFailedLast = new Map<string, number>();
let readFailedChain: Promise<void> = Promise.resolve();

function handleReadFailed(ownerId: string): void {
  if (!ownerId) return;
  readFailedChain = readFailedChain.then(async () => {
    try {
      const r = await pushReadFailed(ownerId, readFailedLast);
      if (!r.skipped) {
        log('push-notify').info(`read-failed: delivered ${r.delivered}/${r.attempted}`);
      }
    } catch (err) {
      if (!warnIfSchemaBehind(err)) {
        log('push-notify').error(`read-failed send failed: ${errorMessage(err)}`);
      }
    }
  });
}

// A file read only in part (FILE_READ_PARTIAL_CHANNEL): the same terms, its
// own memory, on the same one-at-a-time chain.
const readPartialLast = new Map<string, number>();

function handleReadPartial(ownerId: string): void {
  if (!ownerId) return;
  readFailedChain = readFailedChain.then(async () => {
    try {
      const r = await pushReadPartial(ownerId, readPartialLast);
      if (!r.skipped) {
        log('push-notify').info(`read-partial: delivered ${r.delivered}/${r.attempted}`);
      }
    } catch (err) {
      if (!warnIfSchemaBehind(err)) {
        log('push-notify').error(`read-partial send failed: ${errorMessage(err)}`);
      }
    }
  });
}

// Member and client notices: lib/push/login-notice-handler.ts.
const loginNotices = createLoginNoticeHandler();

/** Before listening: is the schema this code needs there? A skipped
 *  migration would make every send fail; say so at boot, loudly, instead of
 *  one quiet line per event. The worker keeps running (a later migrate and
 *  restart fixes it; the supervisor would only loop on a crash). */
async function checkSchema(sql: postgres.Sql): Promise<void> {
  try {
    await sql`select token_id from push_subscriptions limit 0`;
    await sql`select login_id from push_login_prefs limit 0`;
  } catch (err) {
    if (!warnIfSchemaBehind(err)) throw err;
  }
}

// This worker is a pure LISTEN loop with no business tick, so the runner's
// heartbeat measures event-loop liveness — exactly the health signal we want.
runWorker('push-notify', async () => {
  // The app's own login (the runtime role with MANTLE_DB_RUNTIME_ROLE on).
  const url = systemDatabaseUrl();
  // Needed to decrypt the instance token at rest (@mantle/crypto).
  if (!env('MANTLE_MASTER_KEY')) throw new Error('MANTLE_MASTER_KEY must be set');

  console.log(
    '[push-notify] listening on conversation_changed + pending_changed + needs_you_changed + file_read_failed + file_read_partial + login_notice',
  );
  const sql = postgres(url, { max: 1, prepare: false });
  await checkSchema(sql);
  const subConversation = await sql.listen('conversation_changed', (payload) => {
    void handleConversation(payload);
  });
  const subPending = await sql.listen(PENDING_CHANGED_CHANNEL, (ownerId) => {
    void handlePending(ownerId);
  });

  const subNeedsYou = await sql.listen(NEEDS_YOU_CHANGED_CHANNEL, handleNeedsYou);
  const subReadFailed = await sql.listen(FILE_READ_FAILED_CHANNEL, handleReadFailed);
  const subReadPartial = await sql.listen(FILE_READ_PARTIAL_CHANNEL, handleReadPartial);
  const subLogin = await sql.listen(LOGIN_NOTICE_CHANNEL, (payload) =>
    loginNotices.handle(payload),
  );

  // Enterprise Edition code: off, none of it is loaded.
  const leaveSwitchboard = editionFeature(SWITCHBOARD_SWITCH)
    ? await (await import('../lib/ee/switchboard/connector')).startConnector()
    : null;

  return async () => {
    try {
      await leaveSwitchboard?.();
      await subConversation.unlisten();
      await subPending.unlisten();
      await subNeedsYou.unlisten();
      await subReadFailed.unlisten();
      await subReadPartial.unlisten();
      await subLogin.unlisten();
      await sql.end({ timeout: 5 });
    } catch {
      /* ignore */
    }
  };
});
