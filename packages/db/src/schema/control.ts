import { sql } from 'drizzle-orm';
import {
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { BoxStatus, ControlKeyLine, HostCheck } from '@mantle/client-types';

/**
 * Control Center phase 1, the fleet user ban (migration 0364,
 * docs/control-center.md).
 *
 * `control_disables` is on every box: the logins the Control Center (CC)
 * disabled, with the disabled_at it set. The CC enables a login again only
 * while that is still the login's disabled_at.
 *
 * The other four are on the CC only: the linked boxes, the bans, per ban
 * and box what the last run matched, and the control service's row (its
 * public key; the private key never reaches the database).
 *
 * `login_id` FKs into auth.users in the SQL migration (Drizzle only manages
 * public.*; see schema/auth-users.ts).
 */
export const controlDisables = pgTable('control_disables', {
  loginId: uuid('login_id').primaryKey(),
  disabledAt: timestamp('disabled_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

/** A provider key waiting for the control service (0365): the value is
 *  sealed with the master key, AAD controlKeyAad(box id). */
export type ControlKeyJob = { service: string; sealed: string; by: string; at: string };

/** What a box answered to the last key call (0365). Never a value. */
export type ControlKeyResult = {
  service: string;
  ok: boolean;
  reason: string | null;
  by: string;
  at: string;
};

/** A model id as the fleet sends and keeps one (phase 3 facts, phase 4
 *  agentModel): its length is held by the pattern too. It may start with
 *  `~`, a provider's auto-updating alias (OpenRouter's `~vendor/model-latest`,
 *  the shipped default's form), or `@`, an OpenRouter preset
 *  (`@preset/name`); then `:` for a variant or tag, `@` for a dated
 *  version, `/` for a vendor. No space, quote, angle bracket, `$`, `;` or
 *  control character: an id stays one plain word in a log line or HTML. */
export const CONTROL_MODEL_ID = /^(?=.{1,200}$)[~@]?[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/;

/** What the matrix keeps for a box's model id that does not fit
 *  CONTROL_MODEL_ID (never the box's text), so a person can tell it from
 *  an agent with no model (''). It does not fit the pattern itself, so no
 *  fleet write takes it. */
export const CONTROL_MODEL_NOT_SHOWN = '(model id not shown)';

/** A slug as a shipped agent, a worker, a group or a pool has one. */
export const CONTROL_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** A display name (a pool entry's name and vendor, a group's name). */
export const CONTROL_LABEL = /^[\p{L}\p{N}][\p{L}\p{N} ._:/()+&'-]{0,119}$/u;
/** A provider id, as a pool entry's route names one. */
export const CONTROL_PROVIDER = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** A route's endpoint print: 12 hex of its base URL's hash, or '' for the
 *  provider's own endpoint (server/web/lib/control/endpoint.ts). */
export const CONTROL_ENDPOINT = /^(?:[0-9a-f]{12})?$/;

/** The most changes one request queues. */
export const CONTROL_MAX_WRITE_CHANGES = 20;

/** The most changes that wait for one box, and the most results it keeps. */
export const CONTROL_MAX_WAITING_WRITES = 40;

/** One fleet write (phase 4), each a fixed case on the signed route, the
 *  case's name its kind. No secret in any of them. */
export type ControlWriteChange =
  | {
      kind: 'agentModel';
      slug: string;
      model: string;
      /** The source route (both or neither): a box whose agent runs on
       *  another provider or endpoint refuses. */
      provider?: string;
      endpoint?: string;
    }
  | {
      kind: 'poolEntry';
      pool: string;
      name: string;
      vendor?: string;
      routes: { provider: string; model: string }[];
    }
  | { kind: 'updateNotice'; on: boolean }
  | { kind: 'workerGroup'; slug: string; name?: string; members: string[]; enabled?: boolean }
  /** The model of the worker that runs a shipped kind (`worker`, e.g.
   *  summarizer: the runtime's own pick), on that worker's provider and
   *  endpoint only (a model id means something on one route). */
  | { kind: 'workerModel'; worker: string; provider: string; endpoint: string; model: string };

/** Who asked a change, and when (its hour runs from here). */
export type ControlWriteStamp = { by: string; at: string };

/** The changes waiting for the control service (0367, 0368), in the order
 *  asked. The service sends each once and takes the sent ones off the
 *  front; one older than an hour is dropped unsent. */
export type ControlWriteJob = { changes: (ControlWriteChange & ControlWriteStamp)[] };

/** A box's answer to one change: ok and what it had (`was`), or a reason
 *  (the box's, or a call's code, or expired). `done` is when. */
export type ControlWriteAnswer = ControlWriteChange &
  ControlWriteStamp & {
    ok: boolean;
    was: string | null;
    reason: string | null;
    done: string;
    /** workerModel: the id of the worker the box set (the one it runs). */
    workerId?: string;
  };

/** The box's answers (0368): the last CONTROL_MAX_WAITING_WRITES, newest last. */
export type ControlWriteResult = { results: ControlWriteAnswer[] };

/** One call of the admin channel (0370, docs/control-center.md "The admin
 *  channel"): `tool` runs one of the box's tools (its args sealed with the
 *  master key, AAD controlToolAad(box id, call id), until it is sent);
 *  `tools` lists the tools the box's scope allows. The id is the call's
 *  nonce on the box. The answer is kept only until it is read, or
 *  CONTROL_TOOL_KEEP_MS after it came. */
export type ControlToolCall = {
  id: string;
  /** `sso`: a company sign-in case (0371): `name` is sso_status, sso_set,
   *  sso_test or sso_mode (0372), sent as its own fixed case, never a tool.
   *  `invite`: the box makes a member invite (its own fixed case, `name`
   *  invite); its answer's `output` holds the code locked to a one-time key
   *  only the asking web process holds, never the code itself.
   *  `keys`: the box tests the provider keys it holds (its own fixed case,
   *  `name` keyTest, no args); its answer's `output` is the fresh key
   *  lines (prints, never a key). */
  kind: 'tool' | 'tools' | 'sso' | 'invite' | 'keys';
  name: string | null;
  sealed: string | null;
  by: string;
  at: string;
  sentAt?: string;
  done?: string;
  ok?: boolean;
  reason?: string | null;
  output?: unknown;
  error?: string;
  truncated?: boolean;
};

/** The admin channel's calls of one box (0370). */
export type ControlToolJob = { calls: ControlToolCall[] };

/** Where a company sign-in name comes from on a box. */
export type ControlSsoSource = 'env' | 'row' | 'none';

/**
 * A box's company sign-in as its sso_* cases answer it (0371). Never a value
 * of the secret: only where it comes from and when it was set. The counts
 * are numbers only (null with the mode off or no issuer yet).
 */
export type ControlSsoStatus = {
  mode: 'off' | 'setup' | 'optional' | 'required';
  /** Where the mode comes from: the box .env line (the CC cannot raise it),
   *  the setup row (0372), or neither (off). Absent from a box a release
   *  behind. */
  modeFrom?: ControlSsoSource;
  /** The Entra tenant the issuer names, or null. */
  tenant: string | null;
  issuer: string;
  issuerFrom: ControlSsoSource;
  clientId: string;
  clientIdFrom: ControlSsoSource;
  /** The sign-in button's label in use and where it comes from (0399).
   *  Absent from a box a release behind, and sent only to a CC that asks
   *  for it (`withLabel`): an older CC refuses fields it does not know. */
  label?: string;
  labelFrom?: ControlSsoSource;
  secret: ControlSsoSource;
  secretSetAt: string | null;
  /** The redirect URI to register; '' with no usable MANTLE_PUBLIC_URL. */
  redirectUri: string;
  /** The names still missing (MANTLE_OIDC_ISSUER, ...). */
  missing: string[];
  /** Active logins linked to the issuer now, and all active logins. */
  linked: number | null;
  active: number | null;
};

/** What a CC keeps of a box's company sign-in (control_boxes.sso_view,
 *  0371): the box's last status, the last Test and the last save. */
export type ControlSsoView = {
  /** When the box last answered a sign-in case, or when one failed. */
  at: string;
  /** The last call's failure code (unreachable, scope, bad-call, ...). */
  reason: string | null;
  status: ControlSsoStatus | null;
  test: { code: string; at: string; by: string } | null;
  set: {
    fields: string[];
    ok: boolean;
    reason: string | null;
    by: string;
    at: string;
    /** The secret was saved on an `unclear` Test, as the person confirmed. */
    acceptedUnclear?: true;
  } | null;
  /** The last raise of the mode (0372): the mode asked, and the one before
   *  when the box said it. Absent before any. */
  mode?: {
    to: string;
    from: string | null;
    ok: boolean;
    reason: string | null;
    by: string;
    at: string;
  } | null;
};

/** The most agent rows, and worker rows, one facts answer carries (the box
 *  sends at most this many; the CC keeps at most this many). */
export const CONTROL_FACTS_MAX_ROWS = 500;

/**
 * What a box answers to `facts` (0366, phase 3, the fleet matrix): numbers,
 * settings, short ids and model ids only. Never a display name, a prompt, a
 * key or any user data. `status` is box_status's schema 1 (null when the
 * box could not collect it). The CC holds every string to a pattern; a
 * value that does not fit is kept as '' (a model id: as
 * CONTROL_MODEL_NOT_SHOWN, so it reads apart from no model).
 */
export type ControlFacts = {
  schema: 1;
  /** The box's own time of the answer. */
  at: string;
  status: BoxStatus | null;
  /** The company sign-in mode as the box runs it. */
  signIn: 'off' | 'optional' | 'required';
  agents: {
    /** A slug the system ships (the manifest's), else null: any other slug
     *  is made from a name someone gave the agent. */
    slug: string | null;
    role: string;
    provider: string;
    model: string;
    enabled: boolean;
    /** A person's own assistant. */
    assigned: boolean;
    /** Its endpoint print (a box before it sends none). */
    endpoint?: string;
  }[];
  /** By kind alone: a worker's slug may be made from a name. `default`:
   *  the worker that runs its kind, the runtime's own pick (the enabled
   *  default, else the top-priority enabled one); `endpoint` its endpoint
   *  print. A box before them sends neither. */
  workers: {
    kind: string;
    provider: string;
    model: string;
    enabled: boolean;
    default?: boolean;
    endpoint?: string;
  }[];
  counts: { workspaces: number; apps: number };
  backup: { lastRunAt: string; ok: boolean; lastSuccessAt: string | null } | null;
  /** The machine's security checks. Null: the box has none; absent: a box a
   *  release behind. */
  host?: HostCheck | null;
  /** Key status (docs/control-center.md, "Key status on the fleet"): one
   *  line per provider key the box holds, with its print. Null: no lines,
   *  and `keysReason` says why. Absent: a box a release behind. Never a
   *  key. Not in the matrix (listControlMatrix leaves both out): only
   *  listControlKeys reads them. */
  keys?: ControlKeyLine[] | null;
  /** Why `keys` is null: `scope` (the box refuses the CC,
   *  MANTLE_CONTROL_CENTER_SCOPE=none), `error` (the box could not read
   *  them), `bad-reply` (the CC refused the part's shape; the rest of the
   *  facts kept). */
  keysReason?: 'scope' | 'error' | 'bad-reply';
};

/** The most key lines one facts answer carries. */
export const CONTROL_MAX_KEY_LINES = 100;

/** One login of a box, as the box's `logins` answer gives it. */
export type ControlLogin = {
  id: string;
  email: string;
  owner: boolean;
  disabled: boolean;
  archived: boolean;
  /** Disabled by the CC, and still with the disabled_at it set. */
  marked: boolean;
  links: { issuer: string; oid: string }[];
};

/** The alert rules the control service checks for each linked box (0426,
 *  docs/control-center.md "Box alerts"). */
export const CONTROL_ALERT_RULES = ['silent', 'disk', 'dead-letter', 'errors'] as const;
export type ControlAlertRule = (typeof CONTROL_ALERT_RULES)[number];
/** The rules of a box that are red now, each with the time it turned red
 *  (control_boxes.alerts). A rule that is not red has no key. */
export type ControlAlerts = Partial<Record<ControlAlertRule, string>>;

export const controlBoxes = pgTable('control_boxes', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  /** The box's origin, typed by a CC Admin: https, no path. */
  url: text('url').notNull().unique(),
  label: text('label'),
  addedBy: text('added_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  /** Set by the brain to ask the control service for a run now. */
  runRequestedAt: timestamp('run_requested_at', { withTimezone: true }),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }),
  lastOkAt: timestamp('last_ok_at', { withTimezone: true }),
  /** Null after a good run; else a short reason code (off, time, sig,
   *  unreachable, http-NNN, bad-reply). */
  lastReason: text('last_reason'),
  lastResult: jsonb('last_result').$type<Record<string, unknown>>(),
  /** The box's last login list (for the fleet preview of a new ban). */
  logins: jsonb('logins').$type<ControlLogin[]>(),
  /** A provider key waiting for the box's next run (0365), sealed; cleared
   *  when it is sent, or unsent after an hour (expireControlKeyJobs). */
  keyJob: jsonb('key_job').$type<ControlKeyJob>(),
  /** The box's answer to the last key call (0365). */
  keyResult: jsonb('key_result').$type<ControlKeyResult>(),
  /** The box's last good `facts` answer (0366, the fleet matrix). */
  facts: jsonb('facts').$type<ControlFacts>(),
  /** Null after a good facts read; else its reason code. The last good
   *  facts stay, with their own time. */
  factsReason: text('facts_reason'),
  /** Fleet writes waiting for the box's next run (0367, 0368): taken off
   *  when sent, or unsent after an hour. */
  writeJob: jsonb('write_job').$type<ControlWriteJob>(),
  /** The box's last answers to fleet writes (0368). */
  writeResult: jsonb('write_result').$type<ControlWriteResult>(),
  /** The admin channel's calls and their answers (0370): never in a box
   *  list (BOX_COLUMNS leaves it out); the args sealed until sent. */
  toolJob: jsonb('tool_job').$type<ControlToolJob>(),
  /** The box's company sign-in as it last answered (0371): never in a box
   *  list (BOX_COLUMNS leaves it out). */
  ssoView: jsonb('sso_view').$type<ControlSsoView>(),
  /** The alert rules that are red now (0426): the control service tells
   *  the CC's Admin users once when a rule turns red and once when it
   *  clears. */
  alerts: jsonb('alerts').$type<ControlAlerts>(),
});

export const controlBans = pgTable('control_bans', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  kind: text('kind').$type<'disable' | 'archive'>().notNull().default('disable'),
  /** Lowercase. */
  emails: text('emails')
    .array()
    .notNull()
    .default(sql`'{}'`),
  issuer: text('issuer'),
  oid: text('oid'),
  reason: text('reason'),
  madeBy: text('made_by'),
  madeAt: timestamp('made_at', { withTimezone: true }).defaultNow().notNull(),
  liftedBy: text('lifted_by'),
  liftedAt: timestamp('lifted_at', { withTimezone: true }),
});

export const controlResults = pgTable(
  'control_results',
  {
    banId: uuid('ban_id').notNull(),
    boxId: uuid('box_id').notNull(),
    /** Logins on the box the ban matches. */
    matched: integer('matched').notNull().default(0),
    /** The box owner, when it matched: it is never disabled. */
    ownerIds: uuid('owner_ids')
      .array()
      .notNull()
      .default(sql`'{}'`),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.banId, t.boxId] })],
);

export const controlService = pgTable('control_service', {
  id: boolean('id').primaryKey().default(true),
  /** `ed25519:` + base64 of the 32 raw bytes: the line a subject box sets
   *  as MANTLE_CONTROL_CENTER_KEY. */
  publicKey: text('public_key').notNull(),
  lastTickAt: timestamp('last_tick_at', { withTimezone: true }),
  /** The company switch of the Switchboard (0422, docs/switchboard.md). */
  switchboard: boolean('switchboard').default(false).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/** One box's mark on a broadcast (0395): `at` once the box took it (its
 *  `was`: new, or already when it held the line before); else the last
 *  failure's code and when. */
export type ControlBroadcastMark =
  { at: string; was: 'new' | 'already' } | { reason: string; tried: string };

/** The longest broadcast text (the messenger's line cap) and title. */
export const CONTROL_BROADCAST_BODY_MAX = 8000;
export const CONTROL_BROADCAST_TITLE_MAX = 200;

/**
 * A broadcast (0395, docs/control-center.md "Broadcast"): one message from a
 * CC Admin to every person on the boxes it names, stored once. `marks` holds
 * one mark per box id; a box with no `at` gets it on the next run. Never
 * deleted.
 */
export const controlBroadcasts = pgTable('control_broadcasts', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  title: text('title'),
  body: text('body').notNull(),
  madeBy: text('made_by').notNull(),
  madeAt: timestamp('made_at', { withTimezone: true }).defaultNow().notNull(),
  boxIds: uuid('box_ids').array().notNull(),
  marks: jsonb('marks').$type<Record<string, ControlBroadcastMark>>().default({}).notNull(),
});
