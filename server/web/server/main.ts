/**
 * server/web entry point — the Hono replacement for `next start`/`next dev`.
 * Runs on Bun (dev: `bun --watch server/main.ts`, prod: image CMD), like
 * server/api and every worker.
 *
 * Order matters: env files load BEFORE any app import, because workspace
 * packages capture env at module init (DATABASE_URL, S3_*, …).
 */
import { readFileSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvFiles } from './env';
import {
  assertEnvShape,
  bootSmokeExit,
  countryListLines,
  env,
  envNum,
  isBootSmoke,
  policySet,
} from '@mantle/config';
import { onShutdown } from '@mantle/std/shutdown';
import { log } from '@mantle/tracing';

const bootLog = log('boot');
const serverLog = log('server');

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
loadEnvFiles(webRoot);
assertEnvShape();

// Build identity. Next used to inline NEXT_PUBLIC_* at compile time; on Bun
// the shared @mantle/client-types/version module reads the same vars at import — so
// resolve them HERE, before anything imports it. Version comes from the ROOT
// package.json (single source of truth); SHA + build time are stamped into the
// image as MANTLE_* (Dockerfile build args).
try {
  const rootPkg = JSON.parse(readFileSync(join(webRoot, '../../package.json'), 'utf8')) as {
    version?: string;
  };
  process.env.NEXT_PUBLIC_APP_VERSION ??= rootPkg.version ?? '0.0.0';
} catch {
  /* keep the module's 0.0.0 fallback */
}
process.env.NEXT_PUBLIC_GIT_SHA ??= process.env.MANTLE_GIT_SHA ?? '';
process.env.NEXT_PUBLIC_BUILD_TIME ??= process.env.MANTLE_BUILD_TIME ?? '';

// Recall's embedder, injected before anything can serve a request.
// @mantle/content is storage and does not depend on the adapter layer, so the
// process that owns the adapters registers one at boot (see
// packages/content/src/embed-bridge.ts). This is the entrypoint that matters
// most for Recall: the maps are authored in the editor, and a commit here is
// what compiles them. Without the registration a map still compiles but its
// prompt rows keep a null embedding, so recall_match silently returns nothing
// — the bridge throws so it lands in the log instead.
//
// AWAITED, not top-level `import`: env files must load before @mantle/embeddings
// initialises, exactly like the two imports below.
// recall-embed-registration.test.ts pins this call in all three entrypoints.
const { registerRecallEmbedder } = await import('@mantle/content');
const { embedBatch } = await import('@mantle/embeddings');
registerRecallEmbedder(embedBatch);

// The canvas renderer (Present): the tools that draw a canvas reach the
// browser sidecar through it (packages/tools canvas-render-bridge.ts).
// server/api (the agent turns) and server/mcp register the same one. The
// app renderer (app_render, app-render-bridge.ts) beside it, the same way.
const { registerAppRenderer, registerCanvasRenderer } = await import('@mantle/tools');
const { renderCanvas } = await import('@mantle/tools/canvas-render');
registerCanvasRenderer(renderCanvas);
const { renderApp } = await import('@mantle/tools/app-render');
registerAppRenderer(renderApp);

// The box status collector (box_status, peer_status's own line): the
// dashboard's vitals, the spend, the extractor's queue, as numbers. It lives
// in server/web, so this process and the maintenance worker (which runs the
// app timers) install it; the runner and the stdio server answer that
// box_status is read over this box's MCP endpoint (packages/tools
// box-status-bridge.ts).
const { installBoxStatusProvider } = await import('../lib/box-status');
installBoxStatusProvider();

// Settings > Services over MCP (service_list, service_set): the view and the
// switch live in server/web (packages/tools services-bridge.ts).
const { installServicesProvider } = await import('../lib/services');
installServicesProvider();

// Settings > Users over MCP (user_email_set, user_sso_list, user_sso_set):
// the email change and the company sign-in link live in server/web
// (packages/tools login-admin-bridge.ts).
const { installLoginAdminProvider } = await import('../lib/login-admin');
installLoginAdminProvider();

// Linking boxes over MCP (peer_link, peer_update): the box login and the
// owner rule live in server/web (packages/tools peer-admin-bridge.ts).
const { installPeerAdminProvider } = await import('../lib/peer-admin');
installPeerAdminProvider();

// The model check over MCP (config_models_check): it reads the system
// manifest, which lives in server/web (packages/tools model-check-bridge.ts).
const { installModelCheckProvider } = await import('../lib/system-manifest/model-check-db');
installModelCheckProvider();

// The one gate: every narrower registered, or the process stops here at
// boot, not at its first request (every routed request runs through the
// gate). AWAITED like the imports above (env first). gate-boot.test.ts pins this call in every
// process entry.
const { ensureGateReady } = await import('@mantle/tools/gate-narrowers');
ensureGateReady();

// One audit row for every tool write (@mantle/db call-audit.ts): an
// assistant turn's, an app broker's, the dev console's, a login's own MCP
// writes, with the request's ip and user agent. Off in detached dev (no local
// database), as the route audit is.
const { startCallAudit } = await import('@mantle/db');
const { getRequestContext } = await import('./request-context');
const { requestMetaFrom } = await import('../lib/audit');
const { isDetachedDev } = await import('../lib/auth-constants');
startCallAudit({
  enabled: !isDetachedDev(),
  meta: () => {
    const ctx = getRequestContext();
    return ctx ? requestMetaFrom(ctx.req) : null;
  },
});

const { serve } = await import('@hono/node-server');
const { createApp } = await import('./app');
const { applyListenerTimeouts } = await import('./listener-timeouts');
const { maxStreamedUploadBytes } = await import('@mantle/files');

// Boot smoke (scripts/boot-smoke.mjs): the import graph above is linked; load
// what this process would load later (the app's pages, every route module the
// manifest loads on its first hit, the boot tasks below) and exit 0 before a
// pool, a task or a listener starts. Every literal import() below this block
// is listed in it (boot-smoke.test.ts).
if (isBootSmoke()) {
  await bootSmokeExit('web', [
    () => createApp(),
    async () => {
      // Each module's policy export is the one its manifest entry read.
      const { routeManifest } = await import('./route-manifest.gen');
      const { checkLoadedPolicy } = await import('./route-loader');
      for (const route of routeManifest) {
        checkLoadedPolicy(route, await route.load());
      }
    },
    () => import('../lib/system-manifest/reconcile'),
    () => import('../lib/workspaces-migrate'),
    () => import('../lib/snapshot-copies'),
    () => import('@mantle/content/app-table-exports'),
    () => import('../lib/policy-check'),
    () => import('../lib/auth/country-list'),
    () => import('../lib/oidc/boot'),
    () => import('../lib/scim/settings'),
    () => import('../lib/control/env'),
  ]);
}

// Each boot task runs as system(boot:<task>).
const { runAsSystem, openLoginWritePool, systemWork, bootOidcRow, watchOidcRow } =
  await import('@mantle/db');
// This process sends scoped login writes to the write role (docs/actors.md,
// "The three routes to Postgres"; the connection ceiling counts its pool
// for each process that opens it).
openLoginWritePool();

// Company sign-in's setup row (docs/oidc-sign-in.md): its names, and its mode
// while the .env has no mode line, read before the listener, so the settings
// read stays synchronous. A box that may be required and cannot read it, or
// is required and cannot work, stops here. Detached dev has no database:
// skipped.
if (!isDetachedDev()) await bootOidcRow((text) => bootLog.warn(text));

// The country list that a server hands out (docs/policy.md, "One list for many
// boxes"): the one kept from before, read before the listener. Not set: no
// read.
if (countryListLines()) {
  await (await import('../lib/auth/country-list')).startCountryList();
}

// A brain with no workspaces yet (an owner who signed up with no
// workspaces made): migrate it once. Skips a migrated brain and one with
// clients without a lock; no LLM work. Awaited before the listener: there
// is no rule for a brain off workspaces, so the boot refuses one (a box
// that reports "clients present", or a switch that failed) and exits; a
// fresh install with no owner yet serves its signup. A database the boot
// cannot read is not a refusal: logged. Detached dev has no database of
// its own: the step runs, never awaited.
// Then the authors' copies of their accepted items: only the missing ones,
// no LLM work, no extractor notify.
// The boot's assistant attach is workspace system work (the SQL
// allowlist's system:boot:migrate-workspaces): systemWork.
const workspacesStep = () =>
  systemWork(
    () =>
      import('../lib/workspaces-migrate').then(async (wm) => {
        await wm.migrateWorkspacesQuietly('boot');
        const why = await wm.unmigratedBrainReason();
        return why === null ? null : wm.unmigratedBrainRefusal(why);
      }),
    'boot:migrate-workspaces',
  ).catch((err) => {
    bootLog.error('workspaces migration failed:', err);
    return null;
  });
const snapshotCopies = () =>
  runAsSystem('boot:snapshot-copies', () =>
    import('../lib/snapshot-copies')
      .then(({ makeSnapshotCopies }) => makeSnapshotCopies())
      .then((r) => {
        if (r.made > 0 || r.acceptedRowsCleared > 0) {
          bootLog.info(
            `snapshot copies: made ${r.made}, accepted rows cleared ${r.acceptedRowsCleared}`,
          );
        }
      })
      .catch((err) => bootLog.error('workspaces migration failed:', err)),
  );
if (isDetachedDev()) {
  void workspacesStep().then(snapshotCopies);
} else {
  const unmigrated = await workspacesStep();
  if (unmigrated) {
    bootLog.error(unmigrated);
    process.exit(1);
  }
  void snapshotCopies();
}

// Boot hook: bring an existing brain in line with the system manifest on
// every image update, once the brain is known to be on workspaces (the
// reconcile has no rule for one that is not).
// Fire-and-forget: never delays or blocks request serving; the reconcile
// self-guards (production-only, provisioned-only, once per version,
// best-effort).
// (MANTLE_PUBLIC_URL / NEXT_PUBLIC_APP_URL fallback: @mantle/config warns once.)
void runAsSystem('boot:manifest-reconcile', () =>
  import('../lib/system-manifest/reconcile')
    .then(({ reconcileManifestOnBoot }) => reconcileManifestOnBoot())
    .catch((err) => bootLog.error('manifest reconcile failed:', err)),
);

// The box policy's boot check (docs/policy.md): only when the operator set
// a policy. Logs the rules and every assistant, worker or embedder on a
// model the model block refuses, and opens or closes the model_policy
// alert. With no policy set nothing runs.
if (policySet()) {
  void runAsSystem('boot:policy-check', () =>
    import('../lib/policy-check')
      .then(({ runPolicyBootCheck }) =>
        runPolicyBootCheck({ info: (m) => bootLog.info(m), warn: (m) => bootLog.warn(m) }),
      )
      .catch((err) => bootLog.error('policy check failed:', err)),
  );
}
// Company sign-in: a line when it is on, and a warning when it is required
// while some active logins are not linked yet. Off: no read.
void runAsSystem('boot:oidc-check', () =>
  import('../lib/oidc/boot')
    .then(({ oidcBootCheck }) => oidcBootCheck())
    .catch((err) => bootLog.error('company sign-in boot check failed:', err)),
);
// The setup row again every 60 seconds while the .env has no mode line: a
// Control Center's raise takes effect without a restart, and a new mode word
// runs the boot step above for it (lib/oidc/boot.ts oidcApplyRow). A raise
// into required that cannot work here stops the process, as at boot.
if (!isDetachedDev()) {
  void import('../lib/oidc/boot').then(({ oidcApplyRow }) =>
    watchOidcRow(
      () => oidcApplyRow(),
      (err) => {
        bootLog.error('company sign-in: stopping:', err);
        process.exit(1);
      },
    ),
  );
}

// SCIM: one line when it is on (docs/scim.md). Off: nothing. Off a Control
// Center with a token still set: one warning (SCIM runs on a CC only).
void runAsSystem('boot:scim-check', () =>
  import('../lib/oidc/boot')
    .then(({ scimBootCheck }) => scimBootCheck())
    .catch((err) => bootLog.error('SCIM boot check failed:', err)),
);

// Control Center: one line when a control line is set (docs/control-center.md).
void import('../lib/control/env')
  .then(({ controlBootLine }) => {
    const line = controlBootLine();
    if (line) bootLog.info(line);
  })
  .catch((err) => bootLog.error('Control Center boot check failed:', err));

// App table exports a restart left unsynced: their debounce
// timers died with the old process. The usual hash-gated sync, once.
void runAsSystem('boot:app-table-exports', () =>
  import('@mantle/content/app-table-exports')
    .then(({ resumeDirtyAppTableExports }) => resumeDirtyAppTableExports())
    .then((n) => {
      if (n > 0) bootLog.info(`resumed the table export sync of ${n} app(s)`);
    })
    .catch((err) => bootLog.error('app table export resume failed:', err)),
);

const app = await createApp();
const port = envNum('PORT');
const hostname = env('HOST') || '0.0.0.0';

// overrideGlobalObjects: false is a SECURITY setting, not a tuning knob. By
// default @hono/node-server swaps `global.Response` for its own class when
// serve() runs, AFTER our modules loaded: NextResponse (server/http-compat)
// still extends the original, so every route's `if (user instanceof Response)
// return user` would be false for the 401/403 that getOwnerOr401 returns, and
// the handler would run on with the refusal object as its "user": a member
// login (or a revoked bearer) inside admin handlers. Pinned by
// server-globals.test.ts.
const server = serve({ fetch: app.fetch, port, hostname, overrideGlobalObjects: false }, (info) => {
  serverLog.info(`mantle server/web (hono) listening on http://${hostname}:${info.port}`);
});
// A slow upload up to the streamed cap must finish: Node's 300 s
// whole-request default cut a 451 MB upload at 309 s (listener-timeouts.ts).
// An idle keep-alive socket also outlives Caddy's 2 min upstream pool, so
// Caddy never reuses a socket this server is closing. Pinned by
// listener-timeouts.test.ts.
applyListenerTimeouts(server as HttpServer, maxStreamedUploadBytes());

// Compose sends SIGTERM on stop/update: close the listener, let in-flight
// requests finish, and bail hard if something (an SSE stream) pins the process.
// NOTE: the image starts the runtime itself (scripts/run-service.sh, under
// tini), so the signal comes straight here; a `bun run` script form
// interposes an sh layer that swallows it.
// The one shutdown helper (@mantle/std/shutdown): the listener closes, and
// the deadline exits 0 after 5 s.
onShutdown({
  name: 'server',
  deadlineMs: 5000,
  deadlineExitCode: 0,
  stop: () => new Promise<void>((done) => server.close(() => done())),
});

// Next's server logged process-level failures and stayed up; bare node's
// default is to CRASH on an unhandled rejection, and this app deliberately
// fire-and-forgets promises (view counters, audit rows, boot reconcile), so a
// detached rejection must never take the web tier down. Mirrors server/api's
// runtime guard. Uncaught exceptions log-and-continue too: with request errors
// already contained by app.onError, anything reaching here is a background
// task, and killing live SSE streams over it is the worse failure.
process.on('unhandledRejection', (reason) => {
  serverLog.error('unhandled rejection (continuing):', reason);
});
process.on('uncaughtException', (err) => {
  serverLog.error('uncaught exception (continuing):', err);
});
