/**
 * actor-binders: where code names who it runs as. Each
 * product file that binds an actor is listed with its number of binder
 * calls: runAsActor, runAsSystem, runReadPathWrite, runInActorSlot,
 * setSlotActor, setRequestActor, runWithoutActor, runSystemExit (viewer.ts's
 * private exit helper: each exit through it binds a system actor of its
 * own, so a new one moves the pin), actorStore.run and actorStore.enterWith.
 * A call with type arguments counts too, nested ones
 * included (`runAsSystem<Array<Row>>(`). Comments and the helpers' own
 * definitions do not count. eslint-rules/process-entries.test.ts fails on
 * any other count, so a binder only appears, moves or goes with a reviewed
 * pin change here (docs/actors.md says who each entry runs as).
 */
import { stripComments } from './arch-counts.mjs';

/** Type arguments, up to three levels deep: `<T>`, `<Array<T>>`, `<Map<K, Array<T>>>`. */
const TYPE_ARGS = '<(?:[^<>()]|<(?:[^<>()]|<[^<>()]*>)*>)*>';

const BINDER_CALL = new RegExp(
  '(?<!function\\s+)\\b(?:runAsActor|runAsSystem|runReadPathWrite|runInActorSlot|' +
    `setSlotActor|setRequestActor|runWithoutActor|runSystemExit)(?:${TYPE_ARGS})?\\(|` +
    '\\bactorStore\\.(?:run|enterWith)\\(',
  'g',
);

/** The binder calls in a file's text. */
export function binderSites(text) {
  return (stripComments(text).match(BINDER_CALL) ?? []).length;
}

/** @type {Record<string, number>} file -> binder calls */
export const ACTOR_BINDER_PINS = {
  // The export bookkeeping: the dirty stamp and the debounced sync's timer
  // run as system(app-export), never the writer's actor. One binder: both go through
  // exportSyncStep (the named system step).
  'packages/content/src/app-table-exports.ts': 1,
  'packages/content/src/kind-root.ts': 1,
  'packages/content/src/pages/read.ts': 1,
  'packages/content/src/recall.ts': 1,
  'packages/content/src/shares.ts': 1,
  'packages/content/src/tree/apps-nav.ts': 2,
  'packages/db/src/actor.ts': 4,
  // A tool write's audit row: written as system(audit:tool-call)
  // whatever actor the call ran as, once per row.
  'packages/db/src/call-audit.ts': 1,
  // An MCP call's log row: written as
  // system(audit:mcp-call) whatever actor the call ran as, once per row.
  'packages/db/src/mcp-call-log.ts': 1,
  // The service gateway's call log row and its reap: written as
  // system(audit:gateway-call) and system(maintenance:gateway-calls-reap)
  // by the gateway process, outside every scope.
  'packages/db/src/service-gateway-calls.ts': 2,
  'packages/db/src/service-state.ts': 2,
  // The Sync service's file map (0382): written by the sidecar's routes,
  // outside every scope.
  'packages/db/src/sync-items.ts': 3,
  // The read of company sign-in's setup row (0371, 0372), at boot before any
  // scope and every 60 seconds.
  'packages/db/src/sso-row.ts': 1,
  // The service gateway's registry read for the gateway (its token route):
  // system(gateway:route), a request with no login.
  'server/web/app/api/gateway/registry/route.ts': 1,
  // The one ordered gate: its step 3 binds the actor the policy
  // implies, once per call.
  'packages/db/src/gate.ts': 1,
  // The system pool's start: its first mode read outside the caller's
  // actor (runWithoutActor), and a miss row as system(actor-check).
  'packages/db/src/gateway/pools.ts': 2,
  // loginActorNow: the login's own row read as system(entry).
  'packages/db/src/gateway/scope-answers.ts': 1,
  // systemWork, system work that refuses a workspace scope, binds
  // system(reason) as asSystem does. asSystem, systemWork and the first
  // owner's exit bind through one private helper (runSystemExit), whose
  // calls count too (3), so a fourth exit through it moves this pin as a
  // fourth runAsActor call would.
  'packages/db/src/viewer.ts': 9,
  'packages/files/src/docs.ts': 1,
  'packages/files/src/ops/shared.ts': 1,
  // An MCP connection's private workspace, made as the connection's login
  // (createHomeFallback makes only the bound
  // login's own).
  'packages/mcp-core/src/login-surface.ts': 1,
  // The Scan reader's shared page reads (`data.ocr.scan`, a key only the
  // brain writes): system(scan:share), also from a chat turn, only on the
  // turn's own saved file and its bytes.
  'packages/runtime/src/agent/scan-share.ts': 1,
  'packages/runtime/src/heartbeats/fire.ts': 2,
  // An app timer's run, as the login that set the timer, read only
  // (loginActor mode 'ro'): its manage check, then its tool call
  // (docs/app-timers.md).
  'packages/tools/src/app-timers/run.ts': 2,
  // The app data reads' provisioning, a named read-path write
  // (repair:app-db): one wrapper (provisionAppDb) that app_data_schema and
  // app_data_query hand the app broker.
  'packages/tools/src/builtins-app-data.ts': 1,
  'packages/tools/src/pending.ts': 1,
  // The approval re-check: the approved call's actor, bound
  // inside the scope it was asked in for the queue-time check again.
  'packages/tools/src/pending-approval.ts': 1,
  'server/api/src/agent/extract-queue.ts': 2,
  'server/api/src/agent/runtime.ts': 4,
  'server/api/src/agent/ticker.ts': 1,
  'server/api/src/workflows/actor-workflow.ts': 1,
  'server/api/src/workflows/runs-resume-turn.ts': 2,
  'server/api/src/workflows/runs-worker-turn.ts': 1,
  'server/mcp/src/server.ts': 2,
  'server/mcp/src/stdio-actor.ts': 2,
  // The signed sign-in country list (docs/policy.md): each round's read and
  // write of the kept list and its audit row, as system(boot:country-list).
  'server/web/lib/auth/country-list.ts': 1,
  'server/web/lib/auth/session.ts': 2,
  'server/web/lib/share-gate.ts': 1,
  'server/web/lib/sidecar.ts': 1,
  // The Control Center's admin channel (docs/control-center.md): a signed
  // `tool` call runs its tool as system(control:tool), once per call.
  'server/web/lib/control/tool-channel.ts': 1,
  'server/web/lib/journey.ts': 1,
  // A new sign-in mode from the setup row (0372) runs the boot step as
  // system(boot:oidc-check), as at boot, whoever re-read the row.
  'server/web/lib/oidc/boot.ts': 1,
  // + the messenger_changed fan-out: its participant lookup.
  'server/web/lib/realtime.ts': 3,
  'server/web/lib/runs/execute-item.ts': 1,
  // The snapshot copies, the manifest reconcile, the app table exports and
  // the box policy check (only with a policy set, docs/policy.md), the
  // company sign-in boot check and the SCIM boot check run as binder calls;
  // the workspaces step runs through systemWork (its assistant attach is
  // workspace system work, 0307).
  'server/web/server/main.ts': 6,
  // The gate's own slot, and a render page's (the /s page): bound here, not
  // in server/pages/share.tsx or print.ts.
  'server/web/server/middleware/gate.ts': 2,
  'server/web/workers/_runner.ts': 1,
};
