/**
 * This box's status as numbers (schema 1): what the box_status tool returns
 * (@mantle/tools box-status-bridge.ts, collected by server/web
 * lib/box-status.ts) and what GET /api/box-status serves the Status screen,
 * beside the containers docker reports. Numbers, booleans and fixed words
 * only: the boxes belong to clients, so nothing here names an item, a
 * person, a host or anything a user wrote.
 */

/** A probe that did not answer in time names itself in `degraded` (our code's
 *  fixed names, e.g. `host.cpu`, `postgres`). */
export type BoxStatus = {
  schema: 1;
  /** When it was collected (ISO). */
  ts: string;
  build: { version: string; gitSha: string | null; buildTime: string | null };
  process: { uptimeSec: number; heapUsedBytes: number; rssBytes: number };
  host: {
    /** `container`: the web container's own view; `host`: the host's /proc
     *  (MANTLE_HOST_PROC). */
    scope: 'container' | 'host';
    cpuLoadPct: number | null;
    loadAvg: [number, number, number];
    cores: number;
    mem: { usedBytes: number; totalBytes: number; usedPct: number } | null;
    disk: { usedBytes: number; totalBytes: number; freeBytes: number; usedPct: number } | null;
  };
  postgres: {
    up: boolean;
    dbSizeBytes: number | null;
    connections: number | null;
    cacheHitPct: number | null;
  };
  /** Up (true), down (false), or switched off or not known (null). */
  services: {
    objectStore: boolean | null;
    parser: { up: boolean; running: number | null; queued: number | null };
    browser: boolean | null;
    documents: boolean | null;
    embedder: boolean | null;
    sandboxes: boolean | null;
    network: boolean | null;
  };
  /** Model spend in micro-USD over rolling windows, and the traces of the
   *  last 24 hours: all of them, the assistant turns, the failed. */
  spend: {
    last24hMicroUsd: number;
    last7dMicroUsd: number;
    last30dMicroUsd: number;
    traces24h: number;
    turns24h: number;
    errors24h: number;
  } | null;
  /** The corpus against the split policy (@mantle/content corpusCapacity). */
  capacity: {
    docs: number;
    chunkVectors: number;
    zone: 'green' | 'watch' | 'split';
    pctOfSplit: number;
  } | null;
  extraction: {
    running: number;
    waiting: number;
    retrying: number;
    doneLast10Min: number;
    deadLettered: number;
  } | null;
  /** Logins by display role (enabled), and the disabled ones. */
  logins: { admin: number; member: number; disabled: number; total: number } | null;
  /** How much people use the box (server/web lib/box-usage.ts). Null when
   *  it was not collected; absent from a box of an earlier release. Both
   *  read as "no data", never as stale. */
  usage: BoxUsage | null;
  degraded: string[];
  /** The settings pack (docs/editions.md, "The settings pack"). Absent or
   *  null from a box before the field. */
  editionPack?: EditionPackStatus | null;
};

/** The lists a settings pack may add to, in this order. */
export const EDITION_PACK_LISTS = [
  'skills',
  'toolGroups',
  'agents',
  'workers',
  'httpTools',
  'recallMaps',
  'pipelines',
] as const;

/** Why a settings pack was refused: fixed words (the detail is in the log).
 *  pack-json: pack.json missing, of the wrong shape or not JSON; too-new: its
 *  minVersion is above the image; manifest-file: a file in manifest/ that is
 *  not a list or not JSON; shape: an entry of the wrong shape; prompt: a
 *  prompt file missing, empty or too big; brand: a logo of the wrong type,
 *  too big or with active content; duplicate: two pack entries on one name;
 *  clash: a name a base or edition entry holds; unknown-ref: a name no list
 *  knows; read: the folder could not be read. */
export const EDITION_PACK_ERROR_CODES = [
  'pack-json',
  'too-new',
  'manifest-file',
  'shape',
  'prompt',
  'brand',
  'duplicate',
  'clash',
  'unknown-ref',
  'read',
] as const;
export type EditionPackErrorCode = (typeof EDITION_PACK_ERROR_CODES)[number];

/** The settings pack as the box loaded it at boot. `none`: no pack.json;
 *  `loaded`: in use; `refused`: a fault, the box runs without it. A pack
 *  loads whole or not at all, so `counts` are all 0 unless it is loaded. */
export type EditionPackStatus = {
  state: 'none' | 'loaded' | 'refused';
  /** pack.json's id and version, when it read (a refused pack's too). */
  id: string | null;
  version: string | null;
  counts: Record<(typeof EDITION_PACK_LISTS)[number], number>;
  errors: EditionPackErrorCode[];
  /** The first 12 hex of the sha256 of the files the box reads from the
   *  pack: two boxes with one hash run the same pack. Absent from a box
   *  before it. */
  hash?: string | null;
};

/** The one word for a box's use (the rule: usageState, server/web
 *  lib/box-usage-state.ts). */
export type BoxUsageState = 'active' | 'quiet' | 'stale';

/** The areas of the product a person can use, each a fixed key. */
export const BOX_USAGE_AREAS = [
  'chat',
  'files',
  'pages',
  'notes',
  'tables',
  'present',
  'draw',
  'apps',
  'tasks',
  'recall',
  'connector',
] as const;
export type BoxUsageArea = (typeof BOX_USAGE_AREAS)[number];

/**
 * The use of a box by its people, as counts (server/web lib/box-usage.ts).
 * A person is an enabled login. A person is active by a strong sign only:
 * a sign-in, a chat turn, a call from their own connector, an opened item
 * or an opened app. An open client is no sign (an app left open is not
 * use). Work the system does (extraction, heartbeats, summaries, scheduled
 * runs, app timers) never counts, whatever login it is done for; nor does
 * a call by an API key or a linked brain. Counts and three fixed words
 * only: never who, and no time of day.
 */
export type BoxUsage = {
  state: BoxUsageState;
  /** Whole days since the newest sign of a counted person; null: no sign
   *  at all. The counted people are the logins that are not Admin users
   *  when the box has any, else every login. */
  daysSinceActive: number | null;
  /** Every enabled login, and how many were active in 1, 7 and 30 days. */
  people: { total: number; active1d: number; active7d: number; active30d: number };
  /** The same for the logins that are not Admin users. */
  members: { total: number; active7d: number; active30d: number };
  /** The last 7 days against the 7 days before: [this week, the week
   *  before]. */
  week: {
    /** Chat turns people sent, on any channel. */
    turns: [number, number];
    /** Work sessions over people's own connectors (a desktop assistant on
     *  the box's MCP endpoint): a login's calls less than 30 minutes apart
     *  are one session. Not a key's or a linked brain's. */
    connectorSessions: [number, number];
    /** Items made or sent in through the interface or the HTTP API (a
     *  create or an upload; an API key's too). What an agent's tool makes
     *  is not in it, but for an app it imports from a package. */
    itemsAdded: [number, number];
    /** Apps opened by the logins that are not Admin users (an Admin
     *  user's open is in the items opened). */
    appsOpened: [number, number];
  };
  /** Items opened in the last 7 days (a person and an item count once).
   *  No week before: the box keeps only the last open of each. */
  itemsOpened7d: number;
  /** People who used each area in the last 30 days. */
  areas30d: Record<BoxUsageArea, number>;
};

/** One long-running container as the updater sidecar saw it (`docker
 *  inspect`, every ~5 minutes and after a roll or a switch). */
export type BoxContainerState = {
  /** docker's State.Status: 'running', 'restarting', 'exited', 'created',
   *  'paused', 'removing', 'dead'; 'absent' when the box does not run it;
   *  'unknown' when the updater's file said anything else. */
  container: string;
  /** The healthcheck: 'healthy', 'unhealthy', 'starting', 'none', or
   *  'unknown'. */
  health: string;
  /** docker's restart count: restarts by its own restart policy only. It
   *  does NOT count autoheal's (`docker restart`), so a worker autoheal
   *  keeps restarting can read 0 here; `startedAt` is the signal for those
   *  (a long-running container that started recently, well after the rest
   *  of the stack). */
  restarts: number;
  /** When it last started (ISO, to the second), or null. */
  startedAt: string | null;
};

/**
 * The basic security checks of the machine the box runs on, once an hour
 * (infra/host-check/README.md says what each means). Null is "not known",
 * never "fine".
 */
export type HostCheck = {
  schema: 1;
  /** When the check ran (ISO, to the second). */
  at: string;
  /** /etc/os-release: `ubuntu`, `24.04.5 LTS`, the day free support ends. */
  os: { id: string | null; version: string | null; supportEnds: string | null };
  /** `on`: incoming traffic is refused by default. `partial`: on IPv4 only,
   *  on a machine with a public IPv6 address. */
  firewall: {
    tool: 'ufw' | 'firewalld' | 'nftables' | 'iptables' | null;
    state: 'on' | 'partial' | 'off' | null;
  };
  /** The guard against password guessing: whether it watches SSH, and how
   *  many addresses it holds out now. */
  bans: {
    tool: 'fail2ban' | 'crowdsec' | 'sshguard' | null;
    state: 'on' | 'off' | null;
    ssh: boolean | null;
    now: number | null;
  };
  /** SSH as the server runs it: a password works; root may log in (`keys`:
   *  with a key only). */
  ssh: { running: boolean | null; password: boolean | null; root: 'no' | 'keys' | 'yes' | null };
  /** `checked`: the day the machine last asked for updates. */
  updates: {
    auto: boolean | null;
    waiting: number | null;
    security: number | null;
    checked: string | null;
    restart: boolean | null;
    restartSince: string | null;
  };
  /** TCP ports that listen on every address; a firewall may still close one. */
  ports: number[] | null;
  /** The disk under the brain is encrypted by the machine itself (a hosting
   *  company's own encryption does not show here). */
  diskEncrypted: boolean | null;
  clockSynced: boolean | null;
  /** The day the certificate of the front door ends. */
  certEnds: string | null;
  /** The edge guard (Secwall) of the running front door. `lists`: it takes
   *  its list of known attackers from a server of the owner. */
  guard: { mode: 'off' | 'watch' | 'on' | null; lists: boolean | null };
};

/**
 * GET /api/box-status (settings area, read-only): the box status, and every
 * long-running container of the stack by its compose service name
 * (`postgres`, `objectstore`, `gotenberg`, `worker_telegram`, `client_web`,
 * ...: @mantle/config BOX_CONTAINERS). `containers` is null where the brain
 * cannot read the updater's services.json (no updater, an updater before the
 * field, a dev process).
 */
export type BoxStatusView = {
  box: BoxStatus;
  containers: Record<string, BoxContainerState> | null;
  /** When the updater last wrote them (ISO), or null. */
  containersCheckedAt: string | null;
  /** The 4 GB core shape (docker-compose.core.yml): some workers and the
   *  browser run only with a profile there. Null when not known. */
  core: boolean | null;
  /** The machine's security checks, or null when the box has none. */
  host: HostCheck | null;
};
