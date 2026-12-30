/**
 * @mantle/config — the ONE place the server tree reads its environment.
 *
 * Why: variables read raw at each site go undocumented, drift from the
 * names in .env.example, and leave nothing that lists what the system
 * actually consumes.
 *
 * What this module gives you:
 *   - `env(name)`: the raw read, but `name` must be a {@link KnownEnvName}.
 *     A typo is a type error, and this union IS the inventory of what the
 *     server tree reads. Semantics are identical to `process.env[name]`: read
 *     at call time (tests that set env in a `beforeAll` keep working), no
 *     caching, `undefined` when unset.
 *   - Canonical names with silent legacy fallbacks ({@link ENV_ALIASES}): a
 *     box that still sets `NEXT_PUBLIC_APP_URL` keeps working, logs one
 *     warning, and the code never mentions the old name again.
 *   - `envInt` / `envFlag` for the two shapes that were re-parsed by hand in
 *     dozens of places; `envDynamic` for the handful of sites that look up a
 *     variable by a name held in data (a manifest's `envModelVar`).
 *   - `assertEnvShape()` at boot: values that are PRESENT must be well-formed
 *     (a UUID that is not a UUID, a DATABASE_URL that is not a postgres URL)
 *     fail at start-up with the variable named, instead of somewhere deep in
 *     the first request. It requires nothing new — DB-less dev stays legal.
 *
 * Rules: an ESLint restriction bans `process.env.X` outside this package
 * (tests, scripts and the two boot bridges excepted). Add a new variable by
 * adding its name to the union below and documenting it in .env.example.
 *
 * NOT covered on purpose: packages/client-types (published to the frontend,
 * where `NEXT_PUBLIC_*` is a build-time inlining contract) and
 * server/sandboxd (a standalone image with no workspace dependencies; it has
 * its own config block).
 */

import { FLAG_OFF_WORDS, FLAG_ON_WORDS, parseFlag, parseNumber, type NumberOptions } from './parse';
import { policyProblems } from './policy';

/** Every environment variable the server tree reads. Keep sorted.
 *
 *  Adding a name here is half the job: `env-coverage.test.ts` also requires it
 *  to be either documented in `.env.example` or listed in {@link INTERNAL_ENV}
 *  below with the reason nobody sets it by hand. The 2026-09 audit found 99
 *  names that were neither, so a dial existed that no operator could find. */
export type KnownEnvName =
  | 'AGENT_SLUG'
  | 'ALLOWED_USER_ID'
  | 'APP_DB_DIR'
  | 'APP_RUNTIME_OUT'
  | 'APP_SQL_MAX_DB_MB'
  | 'APP_SQL_TIMEOUT_MS'
  | 'APP_SNAPSHOT_MAX_MB'
  | 'APP_SNAPSHOT_AUTO_MAX_MB'
  | 'APP_SNAPSHOT_MCP_MAX_MB'
  | 'APP_CODE_EDIT_MAX_MB'
  | 'ATTACH_AGENT'
  | 'BROWSER_WS_ENDPOINT'
  | 'CRASH_MARKER'
  | 'CRASH_POINT'
  | 'CRASH_TEST_SHAPE'
  | 'DATABASE_URL'
  | 'DBOS_LOG_LEVEL'
  | 'DBOS_SYSTEM_DATABASE_URL'
  | 'DOCKER_SOCK'
  | 'DOCS_MODEL'
  | 'DWF_RENDER_DPI'
  | 'DWG_RENDER_DPI'
  | 'EXTRACT_BOOK_CONCURRENCY'
  | 'EXTRACT_CONCURRENCY'
  | 'GATEWAY_BRAIN_URL'
  | 'GATEWAY_HOST'
  | 'GATEWAY_MAX_BODY_BYTES'
  | 'GATEWAY_PORT'
  | 'GATEWAY_TOKEN'
  | 'GATEWAY_UPSTREAM_CIDRS'
  | 'GATEWAY_UPSTREAM_IDLE_MS'
  | 'GATEWAY_URL'
  | 'GOTENBERG_PASSWORD'
  | 'GOTENBERG_URL'
  | 'HOST'
  | 'MANTLE_ACTOR_CHECK'
  | 'MANTLE_API_CORS_ORIGINS'
  | 'MANTLE_API_TOKEN'
  | 'MANTLE_APP_RUNTIME_MANIFEST'
  | 'MANTLE_APP_TIMERS'
  | 'MANTLE_BACKUP_DIR'
  | 'MANTLE_BOOT_SMOKE'
  | 'MANTLE_BUILD_TIME'
  | 'MANTLE_CALLS_AGENT'
  | 'MANTLE_CALLS_HOST'
  | 'MANTLE_CALLS_MAX_MINUTES'
  | 'MANTLE_CALLS_MAX_PARTICIPANTS'
  | 'MANTLE_CHECK_FLOOR'
  | 'MANTLE_CHECK_FLOOR_REASON'
  | 'MANTLE_CLIENT_ORIGIN'
  | 'MANTLE_COMPOSE_FILE'
  | 'MANTLE_COMPOSE_PROFILES'
  | 'MANTLE_CORRECTED_SALIENCE'
  | 'MANTLE_CRASH_TEST'
  | 'MANTLE_DB_RUNTIME_ROLE'
  | 'MANTLE_DETACHED_DEV'
  | 'MANTLE_DEV_EMAIL'
  | 'MANTLE_DISABLE_BOOT_RECONCILE'
  | 'MANTLE_DOCS_ROOT'
  | 'MANTLE_EMBEDDING_MODEL'
  | 'MANTLE_EXTRACT_DRAIN_LIMIT'
  | 'MANTLE_EXTRACT_DRAIN_WINDOW_HOURS'
  | 'MANTLE_EXTRACT_EXPIRE_MIN'
  | 'MANTLE_PIPELINE_ASKS_PER_DAY'
  | 'MANTLE_EXTRACT_SWEEP_LIMIT'
  | 'MANTLE_EXTRACT_SWEEP_MS'
  | 'MANTLE_FILES_ROOT'
  | 'MANTLE_FOUNDRY_API_KEY'
  | 'MANTLE_FOUNDRY_API_VERSION'
  | 'MANTLE_FOUNDRY_ENDPOINT'
  | 'MANTLE_SPACES_ROOT'
  | 'MANTLE_MAX_UPLOAD_MB'
  | 'MANTLE_GIT_SHA'
  | 'MANTLE_HEARTBEAT_FILE'
  | 'MANTLE_HOST_PROC'
  | 'MANTLE_LOCAL_CHAT_URL'
  | 'MANTLE_LIVEKIT_API_KEY'
  | 'MANTLE_LIVEKIT_API_SECRET'
  | 'MANTLE_LIVEKIT_PUBLIC_URL'
  | 'MANTLE_LIVEKIT_URL'
  | 'MANTLE_LOCAL_EMBEDDING_URL'
  | 'MANTLE_LOCAL_EMBED_BATCH'
  | 'MANTLE_LOCAL_EMBED_TIMEOUT_MS'
  | 'MANTLE_MASTER_KEY'
  | 'MANTLE_MASTER_KEY_NEXT'
  | 'MANTLE_MAX_AUTO_TABLE_TABLES'
  | 'MANTLE_NO_AUTO_TABLES'
  | 'MANTLE_PIPELINES'
  | 'MANTLE_PIPELINES_DIR'
  | 'MANTLE_EDITION_PACK_DIR'
  | 'MANTLE_EDITION_FEATURES'
  | 'MANTLE_FILE_DB_CSV_MAX_MB'
  | 'MANTLE_MCP_DIR'
  | 'MANTLE_MCP_TERMINAL'
  | 'MANTLE_MCP_TOOL_MAP'
  | 'MANTLE_MCP_TOOLSMITH_WRITE'
  | 'MANTLE_OIDC_CLIENT_ID'
  | 'MANTLE_OIDC_CLIENT_SECRET'
  | 'MANTLE_OIDC_ISSUER'
  | 'MANTLE_OIDC_LABEL'
  | 'MANTLE_OIDC_MODE'
  | 'MANTLE_OIDC_OUTSIDE'
  | 'MANTLE_OIDC_SESSION_HOURS'
  | 'MANTLE_PG_DUMP'
  | 'MANTLE_PRINT_ORIGIN'
  | 'MANTLE_POLICY_EMAIL_SEND'
  | 'MANTLE_POLICY_ENDPOINT_ALLOW'
  | 'MANTLE_POLICY_MODEL_DENY'
  | 'MANTLE_POLICY_PASSWORD_MIN'
  | 'MANTLE_POLICY_PROVIDER_ALLOW'
  | 'MANTLE_POLICY_SIGNIN_COUNTRIES'
  | 'MANTLE_POLICY_SIGNIN_COUNTRIES_WATCH'
  | 'MANTLE_POLICY_SIGNIN_COUNTRIES_URL'
  | 'MANTLE_POLICY_SIGNIN_COUNTRIES_KEY'
  | 'MANTLE_POLICY_TELEGRAM'
  | 'MANTLE_PUBLIC_URL'
  | 'MANTLE_PUSH_RELAY_URL'
  | 'MANTLE_QUERY_ENRICH'
  | 'MANTLE_RATE_LIMIT_SCALE'
  | 'MANTLE_RECENCY_CONTENT'
  | 'MANTLE_RECENCY_EPISODIC'
  | 'MANTLE_RECENCY_TAU_DAYS'
  | 'MANTLE_RELEASE_CLIENT_COMPOSE_PATH'
  | 'MANTLE_RELEASE_CLIENT_TAG_PATH'
  | 'MANTLE_RELEASE_COMPOSE_PATH'
  | 'MANTLE_RELEASE_UPDATER_PATH'
  | 'MANTLE_RELEASE_CADDYFILE_PATH'
  | 'MANTLE_RELEASE_SCRIPTS_DIR'
  | 'MANTLE_RUNNER_CONCURRENCY'
  | 'MANTLE_RUNNER_VERSION'
  | 'MANTLE_CONTROL_CENTER'
  | 'MANTLE_CONTROL_CENTER_KEY'
  | 'MANTLE_CONTROL_CENTER_LABEL'
  | 'MANTLE_CONTROL_CENTER_SCOPE'
  | 'MANTLE_SCIM_AUTO_LINK'
  | 'MANTLE_SCIM_TOKEN_HASH'
  | 'MANTLE_RUNS'
  | 'MANTLE_RUNS_TURN_CONCURRENCY'
  | 'MANTLE_MEMBER_DAILY_TOKENS'
  | 'MANTLE_MEMBER_TURN_CONCURRENCY'
  | 'MANTLE_RUNS_WORKER_CONCURRENCY'
  | 'MANTLE_SALIENCE_LAMBDA'
  | 'MANTLE_SCOPE_EXACT_MAX_ITEMS'
  | 'MANTLE_SCOPE_EXACT_MAX_ROWS'
  | 'MANTLE_SETUP_CODE'
  | 'MANTLE_SHEET_PROFILE_ROWS'
  | 'MANTLE_SUPERSEDED_SALIENCE'
  | 'MANTLE_TABLE_MIGRATE_SWEEP_MS'
  | 'MANTLE_TAILNET_PROXY_URL'
  | 'MANTLE_TAILSCALE_SOCK'
  | 'MANTLE_TERMINAL_CWD'
  | 'MANTLE_TOOL_VALIDATION'
  | 'MANTLE_TRUSTED_PROXIES'
  | 'MANTLE_TURN_NARRATION'
  | 'MANTLE_TURN_STALE_MIN'
  | 'MANTLE_TURN_STREAMING'
  | 'MANTLE_TURN_SUGGESTIONS'
  | 'MANTLE_TURN_TOKENS'
  | 'MANTLE_UPDATE_SIGNAL_DIR'
  | 'MANTLE_VIEWER_ROLES_PER_DATABASE'
  | 'MANTLE_WEB_SEARCH_MODEL'
  | 'MS_CLIENT_ID'
  | 'MS_CLIENT_SECRET'
  | 'MS_REDIRECT_URI'
  | 'MS_TENANT'
  | 'NODE_ENV'
  | 'OIDC_CHECK_PASSWORD'
  | 'OIDC_CHECK_REMOTE'
  | 'OIDC_CHECK_USER'
  | 'OTLP_LOGS_ENDPOINT'
  | 'OTLP_TRACES_ENDPOINT'
  | 'PARSER_CAD_DIR'
  | 'PARSER_CLIENT_CONCURRENCY'
  | 'PARSER_EXTRA_COPIES'
  | 'PARSER_HOST'
  | 'PARSER_MAX_UPLOAD_MB'
  | 'PARSER_PORT'
  | 'PARSER_PYTHON'
  | 'PARSER_QUEUE_MAX'
  | 'PARSER_SLOT_HOLD_MAX_MS'
  | 'PARSER_TEST_PIPELINES'
  | 'PARSER_TOKEN'
  | 'PARSER_URL'
  | 'PARSER_WORKDIR'
  | 'PORT'
  | 'S3_ACCESS_KEY'
  | 'S3_BUCKET'
  | 'S3_ENDPOINT'
  | 'S3_FORCE_PATH_STYLE'
  | 'S3_REGION'
  | 'S3_SECRET_KEY'
  | 'SANDBOXD_PORT'
  | 'SANDBOXD_TOKEN'
  | 'SANDBOXD_URL'
  | 'SANDBOXES_DIR'
  | 'SANDBOX_DEFAULT_IMAGE'
  | 'SANDBOX_DISK_BUDGET_BYTES'
  | 'SANDBOX_EGRESS_ALLOW'
  | 'SANDBOX_EGRESS_PROXY_HOST'
  | 'SANDBOX_EGRESS_PROXY_PORT'
  | 'SANDBOX_EXPORT_MAX_BYTES'
  | 'SANDBOX_IDLE_STOP_MINUTES'
  | 'SANDBOX_IMPORT_MAX_BYTES'
  | 'SANDBOX_INBOX_ROOT'
  | 'SANDBOX_MAX_COUNT'
  | 'SANDBOX_MEM_BYTES'
  | 'SANDBOX_NANO_CPUS'
  | 'SANDBOX_NETWORK'
  | 'SANDBOX_NETWORK_RESTRICTED'
  | 'SANDBOX_PIDS_LIMIT'
  | 'SESSION_SECRET'
  | 'SYNC_BRAIN_URL'
  | 'SYNC_PLAINTEXT_MAIL'
  | 'SYNC_PORT'
  | 'SYNC_TOKEN'
  | 'SYNC_URL'
  | 'TABLE_DB_DIR'
  | 'TABLE_HISTORY_MAX_MB'
  | 'FILE_HISTORY_KEEP'
  | 'FILE_HISTORY_MAX_MB'
  | 'TABLE_IMPORT_MAX_ROWS'
  | 'TABLE_SQL_TIMEOUT_MS'
  | 'FILE_DB_READERS'
  | 'FILE_SQL_MANY_MS'
  | 'TEAM_CHAT_DAILY_TURNS'
  | 'TG_CHAT_ID'
  | 'TOOL_RESULT_EMBED_MIN'
  | 'TOOL_RESULT_INLINE_MAX'
  | 'TOOL_RESULT_MAX_CHUNKS'
  | 'TOOL_RESULT_PAGE_BYTES'
  | 'TOOL_RESULT_SPILL_MAX'
  | 'TOOL_RESULT_TTL_DAYS'
  | 'VERIFY_AGENT_SLUG'
  | 'VIDEO_INGEST_MAX_AUDIO_BYTES'
  | 'VIDEO_INGEST_MAX_FILE_BYTES'
  | 'VIDEO_INGEST_MAX_STT_DURATION_S'
  | 'VERIFY_OWNER_ID';

/**
 * Canonical name → legacy name still honoured on old boxes. Reading the
 * canonical name falls back to the legacy one and warns once per process.
 * Remove an entry once `bun run status` shows no box sets the legacy name.
 */
export const ENV_ALIASES: Partial<Record<KnownEnvName, string>> = {
  // video_ingest's caps were MEDIA_MAX_* while the media sidecar existed
  // (removed with the parser service, docs/update-prod.md).
  VIDEO_INGEST_MAX_STT_DURATION_S: 'MEDIA_MAX_STT_DURATION_S',
  VIDEO_INGEST_MAX_AUDIO_BYTES: 'MEDIA_MAX_AUDIO_BYTES',
  VIDEO_INGEST_MAX_FILE_BYTES: 'MEDIA_MAX_VIDEO_BYTES',
  MANTLE_PUBLIC_URL: 'NEXT_PUBLIC_APP_URL',
  MANTLE_API_TOKEN: 'NEXT_PUBLIC_MANTLE_API_TOKEN',
  MANTLE_TURN_STREAMING: 'NEXT_PUBLIC_MANTLE_TURN_STREAMING',
};

/**
 * Names deliberately absent from `.env.example`, and why.
 *
 * Two kinds, and the distinction is the point: a PLATFORM name is supplied by
 * compose, Docker or the release image, so writing it into a hand-edited .env
 * would be at best redundant and at worst a way to fight the platform; a SCRIPT
 * name is an argument to a one-off CLI or test harness, meaningful only on the
 * command line that runs it.
 *
 * Anything that an operator might reasonably want to change on a running box
 * belongs in `.env.example` instead — that is the line this list must not blur.
 */
export const INTERNAL_ENV: Partial<Record<KnownEnvName, string>> = {
  // Platform: the runtime, the image build, or compose sets these.
  NODE_ENV: 'platform: set by the runtime',
  PORT: 'platform: the port the server binds, set by compose',
  HOST: 'platform: the interface the server binds, set by compose',
  MANTLE_GIT_SHA: 'platform: baked into the image at build time',
  MANTLE_BUILD_TIME: 'platform: baked into the image at build time',
  MANTLE_RUNNER_VERSION: 'platform: bumped by a release to force a clean DBOS version',
  DOCKER_SOCK: 'platform: the Docker socket path sandboxd is given',
  MANTLE_HEARTBEAT_FILE: 'platform: per-container heartbeat path for the healthcheck',
  MANTLE_PIPELINES_DIR:
    'platform: the folder of own pipeline packages, set by compose (/data/pipelines in web, /pipelines in the parser); unset on a dev host, the repo root data/pipelines',
  MANTLE_EDITION_PACK_DIR:
    'platform: the read-only settings pack folder (docs/editions.md), set by compose to /edition-pack; unset, no pack',
  MANTLE_UPDATE_SIGNAL_DIR: 'platform: the /signal mount the updater watches',
  MANTLE_PRINT_ORIGIN: 'platform: how the print sidecar reaches the web tier, set by compose',
  MANTLE_COMPOSE_FILE: "platform: compose passes the box's COMPOSE_FILE to web",
  MANTLE_COMPOSE_PROFILES:
    "platform: compose passes the box's COMPOSE_PROFILES to the app services",
  DBOS_SYSTEM_DATABASE_URL: 'platform: defaults to DATABASE_URL; split only by the runner image',
  APP_RUNTIME_OUT: 'platform: output path for the app-runtime build script',
  MANTLE_APP_RUNTIME_MANIFEST: 'platform: override for the generated app-runtime manifest',
  SANDBOXD_PORT: 'platform: the port sandboxd binds inside its container',
  PARSER_PORT: 'platform: the port the parser binds inside its container (8095)',
  PARSER_HOST: "platform: the parser's bind address; the dev script sets 127.0.0.1",
  PARSER_PYTHON: "platform: the parser image's CAD venv python, set by the Dockerfile",
  PARSER_CAD_DIR: "platform: where the parser's Python CAD scripts live (server/parser/cad)",
  PARSER_WORKDIR: "platform: the parser's scratch directory for a job's files",
  PARSER_TEST_PIPELINES:
    "platform: tests only; 1 adds the test-only package to the parser's package index",
  SANDBOX_NETWORK: 'platform: the Docker network name compose creates',
  SANDBOX_NETWORK_RESTRICTED: 'platform: the restricted Docker network name compose creates',
  SANDBOX_EGRESS_PROXY_HOST: 'platform: where the egress proxy listens, set by compose',
  SANDBOX_EGRESS_PROXY_PORT: 'platform: where the egress proxy listens, set by compose',
  SANDBOX_INBOX_ROOT: 'platform: derived from MANTLE_FILES_HOST_DIR by compose',
  MANTLE_RELEASE_COMPOSE_PATH: 'platform: path inside the release image',
  MANTLE_RELEASE_CLIENT_COMPOSE_PATH: 'platform: path inside the release image',
  MANTLE_RELEASE_CLIENT_TAG_PATH: 'platform: path inside the release image',
  MANTLE_RELEASE_UPDATER_PATH: 'platform: path inside the release image',
  MANTLE_RELEASE_CADDYFILE_PATH: 'platform: path inside the release image',
  MANTLE_RELEASE_SCRIPTS_DIR: 'platform: path inside the release image',

  // Script: an argument to a one-off CLI or test harness, not box config.
  AGENT_SLUG: 'script: target agent for the seed-* scripts',
  ATTACH_AGENT: 'script: agent to attach a seeded skill to',
  TG_CHAT_ID: 'script: chat id for seed-get-to-know-user',
  VERIFY_OWNER_ID: 'script: owner for verify-push-m2',
  VERIFY_AGENT_SLUG: 'script: agent for verify-push-m2',
  DOCS_MODEL: 'script: model for seed-docs',
  OIDC_CHECK_USER: "script: the test provider's user for oidc:flow-check",
  OIDC_CHECK_PASSWORD: "script: the test provider's password for oidc:flow-check",
  OIDC_CHECK_REMOTE: 'script: on lets oidc:flow-check sign in at a non-loopback test provider',
  MANTLE_MCP_DIR: 'script: where the dev MCP bridge finds server/mcp',
  MANTLE_DEV_EMAIL: 'script: display email for the detached dev session',
  MANTLE_CRASH_TEST: 'script: the crash-test harness in server/api',
  MANTLE_BOOT_SMOKE:
    'script: the import-only boot of scripts/boot-smoke.mjs (only the value import-only counts)',
  CRASH_MARKER: 'script: the crash-test harness in server/api',
  CRASH_POINT: 'script: the crash-test harness in server/api',
  CRASH_TEST_SHAPE: 'script: the crash-test harness in server/api',
};

const warnedAliases = new Set<string>();

/** Tests only: forget which legacy aliases already warned. */
export function resetEnvAliasWarningsForTests(): void {
  warnedAliases.clear();
}

/** Read one known variable. Identical to `process.env[name]` (call-time, no
 *  cache) plus the legacy-alias fallback. */
export function env(name: KnownEnvName): string | undefined {
  const direct = process.env[name];
  if (direct !== undefined) return direct;
  const legacy = ENV_ALIASES[name];
  if (!legacy) return undefined;
  const value = process.env[legacy];
  if (value !== undefined && !warnedAliases.has(name)) {
    warnedAliases.add(name);
    console.warn(`[config] ${legacy} is deprecated — set ${name} instead (same value).`);
  }
  return value;
}

/** Read a variable whose NAME is data (a manifest's `envModelVar`, a task's
 *  `requiresEnv`). Prefer {@link env} whenever the name is a literal. */
export function envDynamic(name: string): string | undefined {
  return process.env[name];
}

/** A whole number with a default, in the one number dialect (parse.ts):
 *  blank or not a number means `fallback`, then floored and held to `opts`
 *  (a bare number is the old `min` clamp). Prefer a registered number,
 *  {@link envNum}, so the default lives in one table. */
export function envInt(
  name: KnownEnvName,
  fallback: number,
  opts: number | NumberOptions = 0,
): number {
  const o = typeof opts === 'number' ? { min: opts } : opts;
  return parseNumber(env(name), fallback, { int: 'floor', ...o });
}

/** A number with a default, in the one number dialect (parse.ts). */
export function envNumber(name: KnownEnvName, fallback: number, opts: NumberOptions = {}): number {
  return parseNumber(env(name), fallback, opts);
}

/** A boolean flag in the one flag dialect (parse.ts): `1 true yes on` are
 *  on, `0 false no off` are off (any case), anything else, unset and blank
 *  included, is `fallback`. Prefer a registered feature, `feature(name)`, so
 *  the default lives in one table. */
export function envFlag(name: KnownEnvName, fallback = false): boolean {
  return parseFlag(env(name), fallback, name);
}

export function isProduction(): boolean {
  return env('NODE_ENV') === 'production';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Validate the SHAPE of the core variables that are set. Call once at process
 * start (server/web and server/api do). Throws with every problem listed so
 * an operator fixes them in one go. Requires nothing: an unset value is fine
 * here — presence rules stay where they always were (the auth gate insists on
 * SESSION_SECRET, the db client on DATABASE_URL, …).
 */
export function assertEnvShape(): void {
  const problems: string[] = [];
  const dbUrl = env('DATABASE_URL');
  if (dbUrl !== undefined && dbUrl !== '' && !/^postgres(ql)?:\/\//.test(dbUrl)) {
    problems.push('DATABASE_URL must be a postgres:// URL');
  }
  const owner = env('ALLOWED_USER_ID');
  if (owner !== undefined && owner !== '' && !UUID_RE.test(owner.trim())) {
    problems.push('ALLOWED_USER_ID must be a UUID (or empty on a fresh install)');
  }
  const secret = env('SESSION_SECRET');
  if (secret !== undefined && secret !== '' && secret.length < 32) {
    problems.push('SESSION_SECRET must be at least 32 characters');
  }
  const publicUrl = env('MANTLE_PUBLIC_URL');
  if (publicUrl !== undefined && publicUrl !== '' && !/^https?:\/\//.test(publicUrl)) {
    problems.push('MANTLE_PUBLIC_URL must start with http:// or https://');
  }
  problems.push(...policyProblems());
  // Company sign-in: the .env line alone. The setup row's mode is read after
  // this check, and the boot read (@mantle/db bootOidcRow) holds a required
  // mode from the row to the same rule (oidcShapeProblems).
  if (parseOidcMode(env('MANTLE_OIDC_MODE')) === null) {
    problems.push(
      'MANTLE_OIDC_MODE must be off, setup, optional or required (empty: the mode a Control Center raised, else off; an on word is optional)',
    );
  } else {
    problems.push(...oidcShapeProblems(envOidcModeWord()));
  }
  if (problems.length > 0) {
    throw new Error(`[config] environment is malformed:\n  - ${problems.join('\n  - ')}`);
  }
}

/** The sign-in modes of MANTLE_OIDC_MODE (docs/oidc-sign-in.md). */
export type OidcMode = 'off' | 'optional' | 'required';

/**
 * MANTLE_OIDC_MODE from its raw string: blank or an off word is off; an on
 * word (an operator who turns it on and says no more) is optional, never
 * required; `optional` and `required` are themselves. `setup` is off: the
 * setup screen is open, and no gate may read it as on (oidcModeWord tells it
 * apart). Anything else is null: assertEnvShape refuses it at boot, so a typo
 * never picks a mode.
 */
export function parseOidcMode(raw: string | null | undefined): OidcMode | null {
  const v = raw?.trim().toLowerCase();
  if (!v || v === 'setup') return 'off';
  if (v === 'optional' || v === 'required') return v;
  if ((FLAG_OFF_WORDS as readonly string[]).includes(v)) return 'off';
  if ((FLAG_ON_WORDS as readonly string[]).includes(v)) return 'optional';
  return null;
}

/** The mode word: off, setup, optional or required. */
export type OidcModeWord = OidcMode | 'setup';

/** The mode word the box .env says, from its MANTLE_OIDC_MODE line alone
 *  (what assertEnvShape checks). A word assertEnvShape refuses is off. */
export function envOidcModeWord(): OidcModeWord {
  const raw = env('MANTLE_OIDC_MODE');
  if (raw?.trim().toLowerCase() === 'setup') return 'setup';
  return parseOidcMode(raw) ?? 'off';
}

/** Whether the box .env holds a MANTLE_OIDC_MODE line with a value (`off`
 *  included). It then rules the mode, and the setup row's mode is never
 *  read: a person at the box can always turn sign-in down or off there. */
export function oidcModeInEnv(): boolean {
  return (env('MANTLE_OIDC_MODE') ?? '').trim() !== '';
}

/** The setup row's mode (sso_setup.mode, 0372: raised by a Control Center,
 *  one step at a time), as this process last read it. Off until read. */
let rowModeWord: OidcModeWord = 'off';

/** Set the row's mode this process uses: at boot, and at each re-read
 *  (@mantle/db sso-row.ts). Anything but the three row words is off. */
export function setOidcRowMode(mode: string | null | undefined): void {
  rowModeWord = mode === 'setup' || mode === 'optional' || mode === 'required' ? mode : 'off';
}

/**
 * The mode word, with `setup` told apart from off: what the setup screen,
 * SCIM's row token and the boot step ask (docs/oidc-sign-in.md). A gate asks
 * readOidcSettings, where `setup` is off. The box .env line when it has one
 * (it always wins), else the setup row's mode as this process read it, else
 * off.
 */
export function oidcModeWord(): OidcModeWord {
  return oidcModeInEnv() ? envOidcModeWord() : rowModeWord;
}

/**
 * What company sign-in asks of the .env in `mode` (docs/oidc-sign-in.md):
 * nothing while the mode is off (corporate plan 2.1). Required with a setting
 * missing stops the boot: the operator's policy would not apply (optional
 * falls back to passwords, logged, server/web lib/oidc/settings.ts). Setup
 * (the setup screen is open, sign-in is off) asks the shape of what is set,
 * so a bad line stops the boot at the start of the window, not at the lock; a
 * missing line is named on the screen. assertEnvShape asks it of the .env
 * line, and the boot read of a required mode from the setup row asks it too.
 */
export function oidcShapeProblems(oidcMode: OidcModeWord): string[] {
  const problems: string[] = [];
  if (oidcMode === 'off') return problems;
  const outside = (env('MANTLE_OIDC_OUTSIDE') ?? '').trim().toLowerCase();
  if (
    outside !== '' &&
    !(FLAG_ON_WORDS as readonly string[]).includes(outside) &&
    !(FLAG_OFF_WORDS as readonly string[]).includes(outside)
  ) {
    problems.push('MANTLE_OIDC_OUTSIDE must be on or off');
  }
  const oidcIssuer = (env('MANTLE_OIDC_ISSUER') ?? '').trim();
  if (oidcIssuer !== '' && !/^https?:\/\//.test(oidcIssuer)) {
    problems.push('MANTLE_OIDC_ISSUER must start with https:// (http:// on a loopback test only)');
  }
  // The issuer and the client id may come from the setup row (0371): a
  // required box with neither stops at the row's boot read instead
  // (@mantle/db bootOidcRow), the same strictness one step later.
  if (oidcMode === 'required' && (env('MANTLE_PUBLIC_URL') ?? '').trim() === '') {
    problems.push('MANTLE_PUBLIC_URL must be set when MANTLE_OIDC_MODE is required');
  }
  if (oidcMode === 'required' || oidcMode === 'setup') {
    // A value the sign-in cannot use would turn the policy off (settings
    // read it as off) or lock linked logins out (plain http refused):
    // required stops the boot instead.
    for (const name of ['MANTLE_OIDC_ISSUER', 'MANTLE_PUBLIC_URL'] as const) {
      const raw = (env(name) ?? '').trim();
      if (raw === '') continue;
      let url: URL | null = null;
      try {
        url = new URL(raw);
      } catch {
        problems.push(`${name} must be a URL when MANTLE_OIDC_MODE is ${oidcMode}`);
      }
      if (
        url &&
        url.protocol === 'http:' &&
        !/^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i.test(url.hostname)
      ) {
        problems.push(
          `${name} must use https when MANTLE_OIDC_MODE is ${oidcMode} (http only on a loopback test)`,
        );
      }
    }
  }
  return problems;
}

export * from './services';
export * from './host-check';
export * from './policy';
export * from './oidc';
export * from './parse';
export * from './numbers';
export * from './features';
export * from './edition-switches';
export {
  PackJson,
  readPackJson,
  compareSemver,
  imageVersion,
  type PackInfo,
  type PackJsonRead,
} from './pack-json';
export * from './boot-smoke';
export {
  CONTROL_CENTER_SWITCH,
  SWITCHBOARD_SWITCH,
  controlCenterLabel,
  controlSubjectLines,
  type ControlLines,
} from './control-lines';
