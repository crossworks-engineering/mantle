/**
 * The body sweep (A10 part 2, fold 1: one body reader; docs/request-plumbing.md).
 * Every write route of the manifest (POST, PUT, PATCH, DELETE) driven
 * through the full pipeline (the gate, the row, the caller's answer, the
 * handler), as a representative credential (the owner; a member too where
 * the row admits members; nobody on a public row), with six bodies:
 *
 *  - valid:     a body the route's own zod schema accepts (made from that
 *               schema, a10-body-sweep.samples.ts; kept in
 *               __snapshots__/a10-body-sweep.bodies.json so every run sends
 *               the same bytes); `{}` where none was found;
 *  - malformed: `{"a":` (not JSON);
 *  - empty:     no bytes at all;
 *  - nul:       the valid body with a NUL at the end of every string;
 *  - array:     `[]` (JSON, the wrong shape for an object schema);
 *  - chunked:   the route's ceiling plus 1 MB of spaces, streamed with no
 *               Content-Length (the read the gate cannot refuse up front).
 *
 * Per cell: the status, the content type, a redirect's location and the
 * body (cut at 400 characters). No database: the login rows are stood in,
 * a query finds no row, a statement finds one item the login may edit
 * (the guard sweep's READS, so the gate lets the owner through), and any
 * other database use throws "DATABASE_URL must be set", which the route
 * answers as it does. No network (fetch throws), no child process.
 *
 * Recorded on main (v0.300.41) BEFORE the move, in
 * __snapshots__/a10-body-sweep.txt (A10_BODY_SWEEP_RECORD=1 writes it; a
 * normal run only reads it). After the move every cell must answer as
 * recorded, or be a named change: __snapshots__/a10-body-sweep-changes.txt
 * lists each changed cell with its kind, its answer on main and its answer
 * now, and the test fails on a change no kind names.
 *
 * A route added since has no cell on main. `bun run pins:update`
 * (MANTLE_PINS_UPDATE=1) adds its cells at the end of the recorded file,
 * under one dated line; it never writes one the file holds
 * (../lib/test-support/baseline-add.ts).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { warmWorkspacesMock } from '../lib/test-support/workspaces-mock';
import { addNewCells } from '../lib/test-support/baseline-add';

const ANCHOR_ID = '33333333-3333-4333-8333-333333333333';
const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const SPACE_ID = '66666666-6666-4666-8666-666666666666';

const loginRow = (id: string, role: string, isOwner = false) => ({
  id,
  email: `${role}-${id.slice(0, 4)}@example.invalid`,
  isOwner,
  displayName: `${role} ${id.slice(0, 4)}`,
  role,
  adminMember: role === 'admin',
  contactId: null,
  disabledAt: null,
  sessionEpoch: 0,
});

vi.mock('../lib/brain-identity', () => ({
  brainIdOrNull: async () => '0b7c6a1e-2f4d-4c1a-9e8b-5d3f2a1c0e9f',
  getBrainId: async () => '0b7c6a1e-2f4d-4c1a-9e8b-5d3f2a1c0e9f',
  brainIdField: async () => ({ brainId: '0b7c6a1e-2f4d-4c1a-9e8b-5d3f2a1c0e9f' }),
}));

vi.mock('../lib/auth/login-row', () => ({
  loadLoginRow: async (id: string) =>
    id === ANCHOR_ID
      ? loginRow(ANCHOR_ID, 'admin', true)
      : id === MEMBER_ID
        ? loginRow(MEMBER_ID, 'member')
        : null,
  loadAnchorId: async () => ANCHOR_ID,
  loadPersonalSpaceId: async () => SPACE_ID,
  loadBearerToken: async () => null,
  touchBearerToken: async () => undefined,
}));

// The audit row a write makes (fire and forget): never written.
vi.mock('../lib/audit', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditFireAndForget: () => undefined,
}));

vi.mock('../lib/mcp-auth', () => ({
  mcpTargetLogin: async () => null,
}));

vi.mock('../lib/mcp-oauth', async (importOriginal) => {
  const { SWEEP_OAUTH_CLIENT } = await import('./public-session-routes');
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    isRemoteMcpEnabled: async () => true,
    getClient: async (id: string) =>
      id === SWEEP_OAUTH_CLIENT.id
        ? { id, clientName: 'Sweep client', redirectUris: [SWEEP_OAUTH_CLIENT.redirectUri] }
        : null,
  };
});

vi.mock('../lib/pair-code', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  issuePairCode: async () => ({
    id: '00000000-0000-4000-8000-0000000000c0',
    code: 'sweep-code-sweep-code-sweep',
    expiresAt: new Date('2026-10-01T00:01:30.000Z'),
  }),
  pairCodeStatus: async () => ({ status: 'pending', deviceLabel: null }),
}));

vi.mock('../lib/shares', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveActiveShareByToken: async () => null,
}));
vi.mock('@mantle/content', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isRetiredTeamLinkToken: async () => false,
  isRetiredClientLinkToken: async () => false,
}));

// No child process is started from a sweep.
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const refuse = () => {
    throw new Error('sweep: no child process');
  };
  return { ...real, spawn: refuse, exec: refuse, execFile: refuse, fork: refuse };
});

// The box has no own pipeline: the registry's one read of the own rows is
// a query that finds no row, as the sweep's other reads (no database here).
vi.mock('@mantle/content/pipeline-state', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mantle/content/pipeline-state')>()),
  ownManifests: async () => [],
}));
vi.mock('@mantle/db', async (importOriginal) => {
  const real = await importOriginal<typeof import('@mantle/db')>();
  // The guard sweep's READS (a4-guard-sweep.test.ts): a query (db.select and
  // its chain) finds no row; a statement (db.execute) finds one item the
  // login may edit and manage; withViewer runs its function. Anything else
  // is the real module's, which wants a database and throws.
  const none: unknown = new Proxy(() => undefined, {
    get: (_t, k) =>
      k === 'then'
        ? (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) =>
            Promise.resolve([]).then(ok, ko)
        : () => none,
  });
  const db = new Proxy(real.db, {
    get: (t, k) => {
      if (k === 'select') return () => none;
      if (k === 'execute') {
        return async (stmt: { queryChunks?: unknown[] }) => {
          // The files root's id by its definer (A6b: mantle_kind_root_id)
          // was read on the system pool on main, which wants a database
          // here: it throws as that read did.
          if (JSON.stringify(stmt?.queryChunks ?? []).includes('mantle_kind_root_id')) {
            throw new Error('DATABASE_URL must be set');
          }
          // adminFacts' one statement in the login's scope (asked only for
          // a login whose row holds the Admin pair): the scope holds
          // Admin, as an Admin user's does; no area is stood in.
          if (JSON.stringify(stmt?.queryChunks ?? []).includes('mantle_scope_admin_facts')) {
            return [{ admin: true, areas: [] }];
          }
          return [
            {
              id: '11111111-1111-4111-8111-111111111111',
              type: 'page',
              edit: true,
              manage: true,
              copy: false,
              home: null,
              held: false,
            },
          ];
        };
      }
      // A Telegram chat's block or unpair is its definer's, in a
      // transaction (mantle_tg_chat_set, 0313): it finds no chat here, as
      // the reads above find no row (main read the chat first, on the
      // system pool, and found none). Any other transaction wants a
      // database and throws, as the real one does.
      if (k === 'transaction') {
        return async (fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            execute: async (stmt: { queryChunks?: unknown[] }) => {
              if (JSON.stringify(stmt?.queryChunks ?? []).includes('mantle_tg_chat_set')) {
                return [];
              }
              throw new Error('DATABASE_URL must be set');
            },
          });
      }
      return Reflect.get(t, k);
    },
  });
  return {
    ...real,
    db,
    withViewer: ((_actsFor, fn) => fn()) as typeof real.withViewer,
    loginScopeFor: async (loginId: string) => ({ kind: 'user', loginId, ws: [], modWs: [] }),
    createHomeIntent: async () => ({ createWs: null, privateWs: null }),
    // An Admin act's definer (migration 0308) finds no row here, as the
    // reads above: no such entity to merge.
    loginDefinerCall: (async () => []) as unknown as typeof real.loginDefinerCall,
  };
});
// The library's item check (assertItemRight, @mantle/db item-rights.ts)
// reads the scope's rights through the db package's own handle, which the
// mock above does not reach: answered as the READS answer it (the one item
// the login may edit and manage; pre-check removal Part 3 asks it first in
// updateAppMeta and deleteApp). Any other id asks the real module.
vi.mock('../../../packages/db/src/item-rights', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../packages/db/src/item-rights')>();
  const READ_ID = '11111111-1111-4111-8111-111111111111';
  return {
    ...real,
    assertItemRight: async (id: string, need: 'read' | 'edit' | 'manage') =>
      id === READ_ID ? undefined : real.assertItemRight(id, need),
  };
});
vi.mock('../lib/workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/workspaces')>()),
  requireArea: async () => true,
}));
// The mocked area module resolved alone, before any request (S9 part 3
// round 2: two first imports in flight at once can get the real module).
beforeAll(warmWorkspacesMock);
// The unpinned key picks (model picker fix round 1, L1) read through the
// keys package's own handle, not `db`; as a query here, they find no row,
// which is what the seeder's and the model combos' hand picks over `db`
// found on main.
vi.mock('@mantle/api-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mantle/api-keys')>()),
  findProviderKeyId: async () => null,
  findProviderKeyIds: async () => new Map<string, string>(),
}));

import { SESSION_COOKIE_NAME } from '../lib/auth-constants';
import { bodyCeilingFor, JSON_BODY_CEILING_BYTES } from '../lib/body-limit';
import {
  PROBE_KEY,
  SAMPLE_ID,
  hookSafeParse,
  sampleBody,
  takeMet,
  withNul,
} from './a10-body-sweep.samples';
import { isT15Change, T15_CHANGE, t15Back } from '../lib/test-support/t15-change';
import { isEditionRoute } from '../lib/auth/edition-routes';

const here = dirname(fileURLToPath(import.meta.url));
const hasManifest = existsSync(join(here, 'route-manifest.gen.ts'));
if (!hasManifest && process.env.CI) {
  throw new Error('server/web/server/route-manifest.gen.ts is missing: the sweep cannot run');
}
const RECORD = process.env.A10_BODY_SWEEP_RECORD === '1';
const PINS_UPDATE = process.env.MANTLE_PINS_UPDATE === '1';
const BASELINE = join(here, '__snapshots__/a10-body-sweep.txt');
const BODIES = join(here, '__snapshots__/a10-body-sweep.bodies.json');

/**
 * Rows gone since the record was taken, each with why: their recorded
 * cells are left out of the compare (as a10-flags.test.ts RETIRED).
 */
const RETIRED_ROWS: Readonly<Record<string, string>> = {
  'DELETE /api/contacts/:id/shares': 'contact shares are gone (migration 0378)',
  'POST /api/contacts/:id/sharing': 'contact shares and their codes are gone (migration 0378)',
  'POST /api/shares/contacts': 'contact shares are gone (migration 0378)',
  'POST /s/:token/code': 'contact shares and their codes are gone (migration 0378)',
};
const retiredCell = (cell: string) =>
  Object.keys(RETIRED_ROWS).some((row) => cell.startsWith(`${row} `));
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MB = 1024 * 1024;
/** The clock the sweep starts at (a cookie's age, a timestamp in a body). */
const NOW = new Date('2026-10-01T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
/** Each cell runs a day after the one before (by its place in the sweep),
 *  so every rate limit it meets starts empty, whatever ran before it. The
 *  probes of record mode run a year before the first cell. */
const cellTime = (n: number) => new Date(NOW.getTime() + n * DAY);

const VARIANTS = ['valid', 'malformed', 'empty', 'nul', 'array', 'chunked'] as const;
type Variant = (typeof VARIANTS)[number];

function concretePath(pattern: string): string {
  return pattern.replace(/:[A-Za-z0-9_]+\??/g, SAMPLE_ID).replace(/\*$/, 'a/b');
}

/** A body that declares no length: `bytes` of spaces in 1 MB chunks. */
function chunked(bytes: number): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(MB).fill(0x20);
  let sent = 0;
  return new ReadableStream({
    pull(ctrl) {
      if (sent >= bytes) return ctrl.close();
      ctrl.enqueue(chunk.slice());
      sent += MB;
    },
  });
}

/** The jackdaw tag this build is paired with (client-pair.tag at the repo
 *  root, read by lib/updates.ts) moves with every pair bump; POST
 *  /api/updates/check names it. The sweep holds the answer's shape, not the
 *  pair of the day, so the tag is stood in by a fixed placeholder (a null tag
 *  stays null, and still differs from the record). */
const PAIRED_TAG = /"pairedTag":"v\d+\.\d+\.\d+[^"]*"/g;
const pairedTagStandIn = (answer: string) =>
  answer
    .replace(PAIRED_TAG, '"pairedTag":"<client-pair.tag>"')
    .replace(CHECKED_AT, '"checkedAt":"<cell clock>"');
/** POST /api/updates/check stamps the cell's clock (cellTime), which moves
 *  by a day for every cell swept before it: a new write route earlier in
 *  the sweep shifts it. The sweep holds the answer's shape, so the stamp is
 *  stood in too. */
const CHECKED_AT = /"checkedAt":"\d{4}-\d{2}-\d{2}T[\d:.]+Z"/g;

/** The one 400 a body that is not JSON answers (lib/read-body.ts). */
const BAD_JSON = '400 application/json {"error":"invalid JSON"}';

/**
 * The named changes of fold 1, by cell and its answer now (null: none
 * names it, and the test fails):
 *
 *  - chunked-413: a chunked body over the route's ceiling is refused at
 *    the ceiling (the loader's capRequestBody), where the route read it in
 *    full and answered whatever `{}` gave it;
 *  - bad-json-400 (malformed): a body that is not JSON answers the one 400
 *    (readJson), where the route read it as `{}` or null and failed later
 *    with another answer, or refused it with a text of its own;
 *    `accepted as {} on main`: where `{}` passed and the route went on as
 *    if no field was sent;
 *  - opaque-500 (fold 2): a plain error (the database stand-in's, or a
 *    setting the sweep leaves unset, such as the vault's master key), whose
 *    text a route's hand catch put in its reply, answers the one opaque 500
 *    (docs/request-plumbing.md, fold 2), on a route fold 2 moves;
 *  - input-400 (fold 2): a refusal the caller fixes (an InputError now),
 *    which a hand catch said as a 500, answers 400 with the same body, on a
 *    route fold 2 moves;
 *  - bad-json-400 (empty): an empty body on a route that refuses one
 *    (readJson `refuseEmpty`) answers the one 400, where the route refused
 *    it with a text of its own;
 *  - ceiling-in-kb (A10 lows, part 2 #6): the 413 of a ceiling under 1 MB
 *    says it in KB ("at most 64 KB"), where it said "at most 0 MB";
 *  - password-rule (2026-11): a new password of the sweep (8 small
 *    letters, or 5) is the rule's 400, before the database stand-in, and a
 *    schema that said "at least 8" now says what is missing;
 *  - item-check-first (F4 fix round 2): the bulk delete's item check of
 *    its ids asks the database by @mantle/db's own client, which the
 *    stand-in does not reach (the real answers: f4-owner-flows.db.test.ts).
 *    An app restore's manage check is restoreAppSnapshot's since round 3,
 *    after the entry is found: its cell answers as main again;
 *  - mcp-own-any-login (2026-12-18): DELETE /api/member/mcp/clients/:id is
 *    an any-login row, so the owner cell is let in where main refused an
 *    Admin user (403 admin-login); here it meets the database stand-in, as
 *    the member cell does (the real answers: member-mcp.db.test.ts).
 */
/** The manifest pattern of a route file (app/api/x/[id]/route.ts). */
function patternOf(file: string): string {
  return file
    .replace(/^server\/web\/app/, '')
    .replace(/\/route\.ts$/, '')
    .replace(/\[\[?\.\.\.[^\]]+\]\]?/g, '*')
    .replace(/\[([^\]]+)\]/g, ':$1');
}

/** The routes fold 2 moves (the error sweep's list of files). */
const FOLD2_PATTERNS: ReadonlySet<string> = new Set(
  (
    JSON.parse(
      readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), '__snapshots__/a10-error-sweep.files.json'),
        'utf8',
      ),
    ) as string[]
  ).map(patternOf),
);

const OPAQUE = '500 application/json {"error":"internal error"}';

function changeKind(cell: string, main: string, nowAsIs: string): string | null {
  if (isT15Change(main, nowAsIs)) return T15_CHANGE;
  // The older named kinds, on the answer as it is or with the T15 change undone.
  return (
    changeKindBefore(cell, main, nowAsIs) ?? changeKindBefore(cell, main, t15Back(main, nowAsIs))
  );
}

function changeKindBefore(cell: string, main: string, now: string): string | null {
  const variant = cell.slice(cell.lastIndexOf(' ') + 1);
  const moved = FOLD2_PATTERNS.has(cell.split(' ')[1] ?? '');
  // host.db.batch: the db broker takes a third op, and its 400 says so.
  if (
    cell.startsWith('POST /api/apps/:id/db-broker ') &&
    main.includes('expected one of \\"query\\"|\\"exec\\"') &&
    now.includes('expected one of \\"query\\"|\\"exec\\"|\\"batch\\"')
  ) {
    return 'batch-op (host.db.batch: the db broker takes a third op, and its 400 says so)';
  }
  // A linked box as a workspace resource (0415, shared workspaces): a kind
  // more, and the 400 of a body with no valid kind names it.
  if (
    cell.startsWith('POST /api/workspaces/:id/resources ') &&
    now ===
      main.replace('\\"assistant\\"|\\"connector\\"', '\\"assistant\\"|\\"connector\\"|\\"peer\\"')
  ) {
    return 'peer-resource (0415: a linked box is a workspace resource; its 400 names the kind)';
  }
  // Secrets as a workspace kind (0400): a kind for a whole .env file, and
  // the 400 of a body with no valid kind names it.
  if (
    cell.startsWith('POST /api/secrets ') &&
    now === main.replace('\\"card\\"|\\"note\\"', '\\"card\\"|\\"env\\"|\\"note\\"')
  ) {
    return 'secret-kind (0400: a secret kind env, for a whole .env file; its 400 names it)';
  }
  // A login's own MCP screen (owner, 2026-12-18: MCP is for all users): the
  // disconnect is an any-login row, so an Admin user is let in as a member
  // is, and answers as the member cell does here (the database stand-in).
  if (
    cell.startsWith('DELETE /api/member/mcp/clients/:id owner ') &&
    main.includes('"reason":"admin-login"') &&
    now === OPAQUE
  ) {
    return 'mcp-own-any-login (2026-12-18: an Admin user disconnects its own MCP client, as a member does)';
  }
  // The Translator and the Scan reader (2026-11-19), the Reranker
  // (2026-11-30): a worker kind more each, and the 400 of a body with no
  // valid kind names them.
  if (
    cell.startsWith('POST /api/ai-workers ') &&
    main.includes('\\"decider\\""}') &&
    now ===
      main.replace(
        '\\"decider\\""}',
        '\\"decider\\"|\\"translator\\"|\\"scan_reader\\"|\\"reranker\\""}',
      )
  ) {
    return 'worker-kind (the Translator, the Scan reader and the Reranker: a worker kind more each, its 400 names them)';
  }
  // The book lane setting (0393): PATCH /api/embedding/extraction takes
  // book_concurrency beside concurrency, and its 400 names both.
  if (
    cell.startsWith('PATCH /api/embedding/extraction ') &&
    main === '400 application/json {"ok":false,"error":"concurrency must be 1 to 16, or null"}' &&
    now ===
      '400 application/json {"ok":false,"error":"concurrency must be 1 to 16 and book_concurrency 1 to 4, or null; give at least one"}'
  ) {
    return 'book-lane (the book lane setting, 0393: the extraction 400 names book_concurrency too)';
  }
  // The Desk's write check (fix round 2): a desk the read would change is
  // refused whole, so the body with a NUL at the end of its strings (the
  // clock face) is the route's 400, where main stored the default face and
  // answered the stand-in's 500. The real answers: home-desk-route.db.test.ts.
  // Desk saving v2: the save is compare-and-set on a version, so its 400
  // names the version too (the same cells, the same status).
  const DESK_400 =
    '400 application/json {"error":"homeDesk (a v1 desk) and version (a whole number) required"}';
  if (
    cell.startsWith('PUT /api/profile/home-desk ') &&
    variant === 'nul' &&
    main === OPAQUE &&
    now === DESK_400
  ) {
    return 'desk-write-strict (the Desk, fix round 2: a desk the read would change is a 400)';
  }
  if (
    cell.startsWith('PUT /api/profile/home-desk ') &&
    main === '400 application/json {"error":"homeDesk (a v1 desk) required"}' &&
    now === DESK_400
  ) {
    return 'desk-version (Desk saving v2: the 400 names the version the save is checked on)';
  }
  // Desk saving v2 fix round: the body names the login the desk belongs to,
  // and a save for another login is a 403. The kept valid body names the
  // owner's login (its cell still reaches the save), so the member's names
  // another login. The real answers: home-desk-route.db.test.ts.
  if (
    cell === 'PUT /api/profile/home-desk member valid' &&
    main === OPAQUE &&
    now ===
      '403 application/json {"error":"loginId is not the login of this session","code":"login-mismatch"}'
  ) {
    return 'desk-login (Desk saving v2 fix round: a save naming another login is a 403)';
  }
  // The agent UI turn ids: every turn id names the login that sent it
  // (`turn-<loginId>.<key>`, `ws-<loginId>.<key>`, lib/turn-access.ts), and
  // any other id is a turn of nobody's, the one 404 for every login before
  // the body is read. The sample id names no login, so the turn's Stop and
  // its ui answer are that 404 for an Admin user too, where main let an
  // Admin user through to the body. The real answers:
  // turn-member-routes.test.ts.
  if (
    /^POST \/api\/assistant\/turn\/:turnId\/(?:cancel|ui\/:callId) /.test(cell) &&
    now === '404 application/json {"error":"not found"}'
  ) {
    return 'turn-ids (the agent UI: a turn id names its login; the sample names none, a 404 for every login)';
  }
  // The new-password rule (2026-11-02): at least 8 characters and three
  // kinds, said by the rule's coded 400. The sweep's valid password is 8
  // small letters (one kind), or 5 on the invite, so a route that sets one
  // refuses it before the database stand-in; and the schemas that said "at
  // least 8" now only ask for a password at all.
  const PASSWORD_ROUTES = [
    'POST /api/users ',
    'POST /api/users/:id/password ',
    'POST /api/auth/invite/accept ',
  ];
  const PASSWORD_400S = [
    '400 application/json {"error":"Password must be at least 8 characters.","code":"password_too_short","min":8}',
    '400 application/json {"error":"Use at least 3 of: small letters, capitals, digits, symbols. Or use a passphrase of 20 characters or more.","code":"password_weak","min":8}',
    '400 application/json {"error":"Enter a valid email and a password."}',
    '400 application/json {"error":"Enter a new password."}',
  ];
  if (PASSWORD_ROUTES.some((r) => cell.startsWith(r)) && PASSWORD_400S.includes(now)) {
    return 'password-rule (the new-password rule, 2026-11: 8 characters, three kinds)';
  }
  // F4 fix round 2 (item 4): a bulk delete checks every id it names first,
  // by @mantle/db's own client (itemWriteVerdicts), which the database
  // stand-in does not reach: its error answers the one opaque 500, where
  // main read no row through the stand-in and answered on.
  if (now === OPAQUE && cell.startsWith('DELETE /api/files/files ')) {
    return 'item-check-first (F4 fix round 2: asked of the database, the stand-in has none)';
  }
  // An Admin user's share close is a definer (migration 0310): the close
  // with the users area is asked of the database first (loginDefinerCall), which
  // the stand-in does not answer, where main's gate let the close through
  // and its revoke read no row through the stand-in. The real answers:
  // s6-c2-admin-acts.db.test.ts.
  if (
    now === OPAQUE &&
    cell.startsWith('DELETE /api/shares/:id ') &&
    main === '200 application/json {"ok":false}'
  ) {
    return 'close-first (Admin act definer, 0310: the close is asked of the database first)';
  }
  // The deleted-app trash is a definer too (0310): a restore asks it for
  // the check and the snapshot first (loginDefinerCall), where main read the
  // stand-in's snapshot row, which holds no code (its 409).
  if (
    now === OPAQUE &&
    cell.startsWith('POST /api/apps/deleted/:id/restore ') &&
    /^409 application\/json \{"error":"the last snapshot of app [0-9a-f-]+ holds no code"\}$/.test(
      main,
    )
  ) {
    return 'trash-first (Admin act definer, 0310: the trash check is asked of the database first)';
  }
  // Pre-check removal part 2: Recall's owner acts (a prompt confirm, a
  // reorder, a revision restore) read the map or the revision in the
  // caller's scope before their owner check, so a hidden one is the 404 of
  // none. With no database the read is the opaque 500 (the stand-in), or
  // the restore's revision_not_found (its read through the stand-in finds
  // no row); the real answers: precheck-removal-http.db.test.ts.
  if (
    /^POST \/api\/recall\/(maps\/:id\/cards\/(:card\/prompt|reorder)|revisions\/:id\/restore) /.test(
      cell,
    ) &&
    /_is_owners/.test(main) &&
    (now === OPAQUE || /"code":"revision_not_found"/.test(now))
  ) {
    return 'map-read-first (pre-check removal part 2: the owner act reads the map in the scope first)';
  }
  // Pre-check removal part 2 (round 4) asked an app's edit, build, draft,
  // publish, format and history writes' edit first (assertItemRight); its
  // cells answered the opaque 500 here until the R0 integration took Part
  // 3's stand-in of the check above (the READS item may), so they answer as
  // main again, or as their body's kind. The real answers:
  // precheck-removal-http.db.test.ts.
  // Pre-check removal part 2 (round 3): a file or Files folder write, a
  // table history delete and the v1 table row routes read the item in the
  // caller's scope before the body (fileById, folderById, the table's
  // scoped read, tableTitle), so the stand-in's no row is the handler's 404
  // of none, before a body refusal or the opaque 500 main answered; the
  // real answers: precheck-removal-http.db.test.ts.
  if (
    /^(POST|PATCH) \/api\/files\/files\/:id |^(POST|PATCH|DELETE) \/api\/files\/folders\/:id |^DELETE \/api\/tables\/:id\/history\/:sid |^POST \/api\/v1\/tables\/:id\/rows |^PATCH \/api\/v1\/tables\/:id\/rows\/:rowId /.test(
      cell,
    ) &&
    /^(4\d\d|500) /.test(main) &&
    now === '404 application/json {"error":"not found"}'
  ) {
    return 'item-read-first (pre-check removal part 2: the write reads the item in the scope before its body)';
  }
  // Fold 2 (one error answer): a plain error (the sweep's database stand-in
  // throws "DATABASE_URL must be set"; the vault has no master key) whose
  // text a route's catch put in the reply answers the one opaque 500 now.
  if (
    now === OPAQUE &&
    (/^\d{3} application\/json \{"error":"DATABASE_URL must be set"\}$/.test(main) ||
      (moved && /^[45]\d\d application\/json \{"error":"[^"]*"\}$/.test(main)))
  ) {
    return 'opaque-500 (fold 2: a plain error, its text was the reply)';
  }
  // Fix round 1 (L5): a failed item of a batch (the formula seed's `failed`
  // list) says a fixed text for a fault where it said the error's own (the
  // database stand-in's), the answer before the list as on main. (The longer
  // text runs past the 400 characters a cell keeps, so the list itself is
  // matched by its first item.)
  const failedAt = (x: string) => x.indexOf('"failed":[{');
  if (
    main.startsWith('200 ') &&
    failedAt(main) > 0 &&
    failedAt(now) === failedAt(main) &&
    now.slice(0, failedAt(now)) === main.slice(0, failedAt(main)) &&
    /"failed":\[\{"[a-z]+":"[^"]*","error":"DATABASE_URL must be set"\}/.test(main) &&
    /"failed":\[\{"[a-z]+":"[^"]*","error":"Could not [^"]*\. The details are in the server log\."\}/.test(
      now,
    )
  ) {
    return 'item-fault (fix round 1: a failed item says a fixed text for a fault)';
  }
  // A refusal the caller fixes, said as a 500 by a hand catch: 400 now.
  if (moved && main.startsWith('500 ') && now === `400${main.slice(3)}`) {
    return 'input-400 (fold 2: a refusal the caller fixes, said as a 500 on main)';
  }
  // A10 lows (part 2 #6): a ceiling under 1 MB is said in KB, where the
  // 413 said "at most 0 MB" (the 64 KB of the sign-in routes).
  if (
    main.includes('(at most 0 MB).') &&
    now === main.replace('(at most 0 MB).', '(at most 64 KB).')
  ) {
    return 'ceiling-in-kb (A10 lows: a ceiling under 1 MB is said in KB)';
  }
  if (
    variant === 'chunked' &&
    now.startsWith('413 application/json {"error":"This request is too large')
  ) {
    return 'chunked-413';
  }
  if ((variant === 'malformed' || variant === 'empty') && now === BAD_JSON) {
    return Number(main.slice(0, 3)) >= 400
      ? `bad-json-400 (${variant})`
      : `bad-json-400 (${variant}, accepted as {} on main)`;
  }
  // Credential vault v2 part 1: the keys routes go through the vault's
  // write gateway. Their bodies take more fields (a name or service and
  // label; PATCH: target, tags and the switches too), so a refused body
  // says what to send; a test's key id is a uuid (the stand-in's is not);
  // a delete reads the key first, and the stand-in has none: 404. The real
  // answers: packages/api-keys/src/vault.db.test.ts and the keys route
  // tests.
  if (
    /^(POST|PATCH|DELETE) \/api\/keys(\/:id|\/test)? /.test(cell) &&
    /^(400|404) application\/json \{"error":"[^"]+"\}$/.test(now)
  ) {
    return 'vault-gateway (vault v2 part 1: the keys routes read through the vault write gateway)';
  }
  return null;
}

type Cell = { row: string; method: string; pattern: string; cred: string };

describe.skipIf(!hasManifest)('A10 part 2 fold 1: every write route reads its body', () => {
  const realFetch = globalThis.fetch;
  let app: import('hono').Hono;
  const cells: Cell[] = [];
  const creds: Record<string, Record<string, string>> = {};

  beforeAll(async () => {
    // vi.stubEnv records each value it replaces; afterAll's vi.unstubAllEnvs
    // puts every one back (or unsets it, if it was unset).
    vi.stubEnv('SESSION_SECRET', 'a10-body-sweep-secret-that-is-at-least-32-chars');
    vi.stubEnv('DATABASE_URL', undefined);
    vi.stubEnv('MANTLE_API_CORS_ORIGINS', undefined);
    vi.stubEnv('MANTLE_DETACHED_DEV', undefined);
    // The answers were recorded on a host with neither: no master key (the
    // pdf-passwords cells answer "MANTLE_MASTER_KEY is not set"; seal() takes
    // MANTLE_MASTER_KEY_NEXT first, so that is cleared too) and no
    // tailscaled (network/deactivate answers "no tailscaled socket"). A host
    // with either (the workstation runs tailscaled) answered otherwise.
    vi.stubEnv('MANTLE_MASTER_KEY', undefined);
    vi.stubEnv('MANTLE_MASTER_KEY_NEXT', undefined);
    vi.stubEnv('MANTLE_TAILSCALE_SOCK', '/nonexistent/a10-sweep/tailscaled.sock');
    globalThis.fetch = (async () => {
      throw new Error('sweep: no network');
    }) as typeof fetch;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW.getTime() - 2 * 365 * DAY));
    hookSafeParse();
    const tokens = await import('../lib/auth/tokens');
    const cookie = (id: string) => ({
      cookie: `${SESSION_COOKIE_NAME}=${tokens.buildSessionCookie(id, { ttlSeconds: 20 * 365 * 86_400 }).value}`,
    });
    creds.owner = cookie(ANCHOR_ID);
    creds.member = cookie(MEMBER_ID);
    creds.none = {};
    const { createApp } = await import('./app');
    app = await createApp();
    const { routeManifest } = await import('./route-manifest.gen');
    const { buildRoutePolicy } = await import('../lib/auth/route-policy');
    const policy = buildRoutePolicy(routeManifest);
    const entries = [...routeManifest].sort((a, b) =>
      a.pattern < b.pattern ? -1 : a.pattern > b.pattern ? 1 : 0,
    );
    for (const e of entries) {
      for (const method of e.methods) {
        if (!WRITE_METHODS.has(method)) continue;
        const row = policy.get(`${method} ${e.pattern}`);
        // Base's write routes: an edition's own are its own tests'
        // (docs/editions.md, "Base tests count base").
        if (!row || row.gone || isEditionRoute(row.key)) continue;
        const who = row.public
          ? ['none']
          : row.logins && row.logins !== 'owner'
            ? ['owner', 'member']
            : ['owner'];
        for (const cred of who) {
          cells.push({ row: `${method} ${e.pattern}`, method, pattern: e.pattern, cred });
        }
      }
    }
  }, 120_000);

  afterAll(() => {
    globalThis.fetch = realFetch;
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  async function send(
    method: string,
    pattern: string,
    cred: string,
    body: BodyInit | undefined,
  ): Promise<string> {
    const res = await app.request(concretePath(pattern), {
      method,
      headers: { ...creds[cred], 'content-type': 'application/json' },
      body,
      ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
    } as RequestInit);
    const type = res.headers.get('content-type') ?? '';
    const parts = [String(res.status), type.split(';')[0] || '-'];
    const location = res.headers.get('location');
    if (location) parts.push(`location=${location}`);
    if (type.includes('text/event-stream')) {
      await res.body?.cancel().catch(() => undefined);
      parts.push('stream');
    } else {
      const text = await res.text();
      parts.push(text.length > 400 ? `${text.slice(0, 400)}…(${text.length})` : text);
    }
    return pairedTagStandIn(parts.join(' '));
  }

  /** The valid bodies: found at the read (record mode), else as kept. */
  async function validBodies(): Promise<Record<string, unknown>> {
    if (existsSync(BODIES))
      return JSON.parse(readFileSync(BODIES, 'utf8')) as Record<string, unknown>;
    expect(RECORD, `${BODIES} is missing: run with A10_BODY_SWEEP_RECORD=1 on main`).toBe(true);
    const out: Record<string, unknown> = {};
    let n = 0;
    for (const c of cells) {
      if (c.row in out) continue;
      vi.setSystemTime(new Date(NOW.getTime() - 365 * DAY + n++ * 60_000));
      takeMet();
      await send(c.method, c.pattern, c.cred, JSON.stringify({ [PROBE_KEY]: 1 }));
      const [schema] = takeMet();
      out[c.row] = schema ? sampleBody(schema) : null;
    }
    writeFileSync(BODIES, `${JSON.stringify(out, null, 2)}\n`);
    return out;
  }

  function bodyOf(variant: Variant, valid: unknown, pattern: string): BodyInit | undefined {
    switch (variant) {
      case 'valid':
        return JSON.stringify(valid ?? {});
      case 'malformed':
        return '{"a":';
      case 'empty':
        return undefined;
      case 'nul':
        return JSON.stringify(withNul((valid ?? { text: 'sweep' }) as never));
      case 'array':
        return '[]';
      case 'chunked':
        return chunked((bodyCeilingFor(pattern) ?? JSON_BODY_CEILING_BYTES) + MB);
    }
  }

  /** Every cell's answer, `METHOD pattern cred variant` to its answer. */
  async function driveAll(): Promise<Map<string, string>> {
    const bodies = await validBodies();
    const out = new Map<string, string>();
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let n = 0;
    try {
      for (const c of cells) {
        for (const variant of VARIANTS) {
          vi.setSystemTime(cellTime(n++));
          const body = bodyOf(variant, bodies[c.row], c.pattern);
          out.set(`${c.row} ${c.cred} ${variant}`, await send(c.method, c.pattern, c.cred, body));
        }
      }
    } finally {
      quiet.mockRestore();
      warn.mockRestore();
      log.mockRestore();
    }
    return out;
  }

  function readBaseline(): Map<string, string> {
    const out = new Map<string, string>();
    for (const line of readFileSync(BASELINE, 'utf8').split('\n')) {
      if (!line || line.startsWith('#')) continue;
      const at = line.indexOf(' => ');
      if (retiredCell(line.slice(0, at))) continue;
      out.set(line.slice(0, at), line.slice(at + 4));
    }
    return out;
  }

  it('answers every write route and body as recorded on main', async () => {
    const now = await driveAll();
    expect(now.size).toBeGreaterThan(1000);
    const lines = [...now].map(([cell, answer]) => `${cell} => ${answer}`);
    if (RECORD) {
      writeFileSync(
        BASELINE,
        [
          '# A10 part 2 fold 1: every write route and body, recorded on main (v0.300.41)',
          '# BEFORE the move. Written once (A10_BODY_SWEEP_RECORD=1); a10-body-sweep.test.ts',
          '# reads it back and holds every cell to it, or to a named change.',
          `# cells: ${now.size}`,
          ...lines,
          '',
        ].join('\n'),
      );
      return;
    }
    const before = readBaseline();
    // `bun run pins:update`: a cell main never recorded goes to the end of the
    // file. One it holds stays as recorded.
    if (PINS_UPDATE) addNewCells(BASELINE, before, now);
    expect([...now.keys()].sort()).toEqual([...before.keys()].sort());
    const changed = [...now].filter(([cell, answer]) => before.get(cell) !== answer);
    const unnamed = changed
      .filter(([cell, answer]) => changeKind(cell, before.get(cell)!, answer) === null)
      .map(([cell, answer]) => `${cell}: main ${before.get(cell)}; now ${answer}`);
    expect(unnamed).toEqual([]);
    const kinds = new Map<string, number>();
    for (const [cell, answer] of changed) {
      const k = changeKind(cell, before.get(cell)!, answer)!;
      kinds.set(k, (kinds.get(k) ?? 0) + 1);
    }
    await expect(
      [
        '# A10 part 2 fold 1: the cells that answer otherwise than on main, each with its',
        '# named kind (changeKind, a10-body-sweep.test.ts), its answer on main and now.',
        '# Every other cell of a10-body-sweep.txt answers byte for byte as recorded.',
        ...[...kinds].map(([k, n]) => `# ${k}: ${n} cells`),
        ...changed.flatMap(([cell, answer]) => [
          `${cell} [${changeKind(cell, before.get(cell)!, answer)}]`,
          `  main ${before.get(cell)}`,
          `  now  ${answer}`,
        ]),
        '',
      ].join('\n'),
    ).toMatchFileSnapshot('./__snapshots__/a10-body-sweep-changes.txt');
  }, 1_800_000);
});
