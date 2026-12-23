/**
 * The Switchboard hub (docs/switchboard.md): one service on the Control
 * Center's box (compose profile `switchboard`; workers/switchboard.ts loads
 * this only there). Every box of the network opens one connection to it; it
 * passes the people lists round, takes a line from one box, holds it in its
 * queue, gives it to the other box, and drops it when that box has it.
 *
 * Two checks decide everything:
 *  1. The connection: a token whose hash the Control Center noted for a box
 *     that is in the network now (switchboardMembers). Every request and
 *     every line acts as that box, never as one the message names.
 *  2. The line: its sender is on that box's people list, and its reader on
 *     the reading box's. The names the reader sees are the lists' own.
 *
 * It keeps no chat: a line lives here until it is delivered, at most 30
 * days. It holds no key of the Control Center and no other box's secret.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import postgres from 'postgres';
import { controlCenterLabel } from '@mantle/config';
import { MESSENGER_ATTACHMENT_MAX_BYTES } from '@mantle/content/messenger';
import { joinSwitchboard } from '@mantle/content/ee/switchboard';
import { systemDatabaseUrl, type SwitchboardPerson } from '@mantle/db';
import {
  SWITCHBOARD_HUB_CHANNEL,
  SWITCHBOARD_SELF,
  saveSwitchboardBox,
  switchboardOn,
} from '@mantle/db/ee/switchboard';
import {
  expireSwitchboardItems,
  markSwitchboardSeen,
  queueSwitchboardItem,
  saveSwitchboardPeople,
  settleSwitchboardItem,
  switchboardFileFolders,
  switchboardMembers,
  waitingSwitchboardItems,
  type SwitchboardMember,
} from '@mantle/db/ee/switchboard-hub';
import { log } from '@mantle/tracing';
import {
  CLOSE_LEFT,
  CLOSE_REPLACED,
  DEAD_MS,
  FRAME_MAX,
  FromBox,
  SWITCHBOARD_LOCAL_URL,
  WINDOW,
  boxToken,
  parseFrame,
  tokenHash,
  type FromHub,
} from './protocol';

const hubLog = log('switchboard');

/** The network is read again this often, and at once on a notice. */
const REFRESH_MS = 15_000;
/** Old lines and files nobody waits for go this often. */
const SWEEP_MS = 60 * 60_000;
/** The most bytes of files one box may have here with no line yet. */
const LOOSE_MAX = 20 * MESSENGER_ATTACHMENT_MAX_BYTES;

// The part of Bun.serve this module uses.
type Socket = {
  data: Conn;
  send(text: string): number;
  close(code?: number, reason?: string): void;
};
type BunServer = {
  port: number;
  upgrade(req: Request, o: { data: Conn }): boolean;
  stop(closeAll?: boolean): Promise<void>;
};
type BunServe = (o: {
  port: number;
  hostname: string;
  maxRequestBodySize: number;
  fetch: (req: Request, server: BunServer) => Response | undefined | Promise<Response | undefined>;
  websocket: {
    maxPayloadLength: number;
    idleTimeout: number;
    open(ws: Socket): void;
    message(ws: Socket, raw: string | Uint8Array): void;
    close(ws: Socket): void;
  };
}) => BunServer;
const bunServe = () => (globalThis as unknown as { Bun: { serve: BunServe } }).Bun.serve;

/** One box's connection. */
type Conn = {
  hash: string;
  boxId: string;
  /** What it was told of each other box, as a print. */
  told: Map<string, string>;
  toldIds: string | null;
  /** The queue items given to it and not answered. */
  open: Set<number>;
  pumping: boolean;
  /** Something came while it was pumping: look once more. */
  again: boolean;
  /** One frame at a time, in order. */
  chain: Promise<void>;
};

const printOf = (m: SwitchboardMember) =>
  createHash('sha1')
    .update(JSON.stringify([m.name, m.people]))
    .digest('hex');

export type Hub = { port: number; refresh(): Promise<void>; stop(): Promise<void> };

export async function startHub(o: { port: number; dir: string; selfUrl?: string }): Promise<Hub> {
  // The server's and the listener's callbacks come from outside: each runs as
  // the worker that started the hub.
  const asWorker = AsyncLocalStorage.snapshot();
  const selfUrl = o.selfUrl ?? SWITCHBOARD_LOCAL_URL;
  let members = new Map<string, SwitchboardMember>();
  const prints = new Map<string, string>();
  const sockets = new Map<string, Socket>();

  const say = (ws: Socket, m: FromHub) => ws.send(JSON.stringify(m));
  const memberById = (id: string) => [...members.values()].find((m) => m.boxId === id) ?? null;

  /** Tell one box what changed in the network since it was last told. */
  function tell(ws: Socket): void {
    const others = [...members.values()].filter((m) => m.boxId !== ws.data.boxId);
    const ids = others.map((m) => m.boxId).sort();
    if (ws.data.toldIds !== ids.join()) {
      ws.data.toldIds = ids.join();
      say(ws, { t: 'sites', ids });
    }
    for (const id of ws.data.told.keys()) if (!ids.includes(id)) ws.data.told.delete(id);
    for (const m of others) {
      const print = prints.get(m.boxId)!;
      if (ws.data.told.get(m.boxId) === print) continue;
      ws.data.told.set(m.boxId, print);
      say(ws, { t: 'site', id: m.boxId, name: m.name, people: m.people });
    }
  }

  /** The hub's own box joins without a call: its link is in this database. */
  async function joinSelf(on: boolean): Promise<void> {
    const name = controlCenterLabel();
    const { state } = await joinSwitchboard(
      on ? { on, hubUrl: selfUrl, boxId: SWITCHBOARD_SELF, name } : { on },
    );
    await saveSwitchboardBox({
      boxId: SWITCHBOARD_SELF,
      name,
      state,
      tokenHash: state === 'in' ? tokenHash(boxToken(selfUrl, SWITCHBOARD_SELF)) : null,
      reason: null,
    });
  }

  /** Read the network again: who is out hangs up, the rest hear of it. */
  async function readMembers(): Promise<void> {
    await joinSelf(await switchboardOn());
    members = await switchboardMembers();
    prints.clear();
    for (const m of members.values()) prints.set(m.boxId, printOf(m));
    for (const ws of sockets.values()) {
      if (!members.has(ws.data.hash)) ws.close(CLOSE_LEFT, 'not in the network');
      else tell(ws);
    }
  }
  let refreshing: Promise<void> = Promise.resolve();
  const refresh = () => {
    refreshing = refreshing
      .then(readMembers)
      .catch((err) => hubLog.error('reading the network failed:', err));
    return refreshing;
  };

  /** Give a box what waits for it, WINDOW at a time, oldest first. */
  async function pump(boxId: string): Promise<void> {
    const ws = sockets.get(boxId);
    if (!ws) return;
    const c = ws.data;
    c.again = true;
    if (c.pumping) return;
    c.pumping = true;
    try {
      while (c.again && c.open.size < WINDOW && sockets.get(boxId) === ws) {
        c.again = false;
        for (const i of await waitingSwitchboardItems(boxId, [...c.open], WINDOW - c.open.size)) {
          c.open.add(i.id);
          say(ws, {
            t: 'item',
            q: i.id,
            from: i.fromBox,
            kind: i.kind,
            id: i.messageId,
            payload: i.payload,
          });
        }
      }
    } finally {
      c.pumping = false;
    }
  }

  // ── Files: <dir>/<to>/<from>/<message>/<n> ─────────────────────────────────

  const folder = (to: string, from: string, message: string) => join(o.dir, to, from, message);

  /** The uploads of each box whose line has not come yet, by path: held to
   *  LOOSE_MAX, so no box fills this one's disk or memory. */
  const loose = new Map<string, Map<string, number>>();

  async function putFile(me: SwitchboardMember, req: Request, path: string[]): Promise<Response> {
    const [to = '', message = '', n = ''] = path;
    if (!memberById(to)) return new Response('no such box', { status: 404 });
    const dir = folder(to, me.boxId, message);
    const mine = loose.get(me.boxId) ?? new Map<string, number>();
    loose.set(me.boxId, mine);
    // Counted before the body is read; one with no length counts as the largest.
    mine.set(
      join(dir, n),
      Number(req.headers.get('content-length')) || MESSENGER_ATTACHMENT_MAX_BYTES,
    );
    if ([...mine.values()].reduce((a, b) => a + b, 0) > LOOSE_MAX) {
      mine.delete(join(dir, n));
      return new Response('too many files with no line', { status: 429 });
    }
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length === 0) return new Response('empty', { status: 400 });
    await mkdir(dir, { recursive: true });
    // Whole or not at all: a cut upload never reads as the file.
    await writeFile(join(dir, `${n}.part`), bytes);
    await rename(join(dir, `${n}.part`), join(dir, n));
    return new Response(null, { status: 204 });
  }

  async function getFile(me: SwitchboardMember, path: string[]): Promise<Response> {
    const [from = '', message = '', n = ''] = path;
    // Only what waits for the box that asks: its own id is the first folder.
    const bun = (globalThis as unknown as { Bun: { file(p: string): Blob } }).Bun;
    const at = join(folder(me.boxId, from, message), n);
    if (!(await stat(at).catch(() => null))) return new Response('not found', { status: 404 });
    return new Response(bun.file(at));
  }

  /** The bytes that came for a line; null when one is missing or cut. */
  async function filesThere(
    dir: string,
    files: readonly { bytes: number }[],
  ): Promise<number | null> {
    let sum = 0;
    for (const [n, f] of files.entries()) {
      const s = await stat(join(dir, String(n))).catch(() => null);
      if (!s || s.size !== f.bytes) return null;
      sum += s.size;
    }
    return sum;
  }

  // ── What a box says ────────────────────────────────────────────────────────

  async function send(
    me: SwitchboardMember,
    m: Extract<FromBox, { t: 'send' }>,
  ): Promise<string | null> {
    const to = memberById(m.to);
    if (!to || to.boxId === me.boxId) return 'That box is not on the Switchboard now.';
    const from = me.people.find((p) => p.id === m.payload.from.login);
    if (!from) return 'The sender is not on this box’s people list.';
    if (!to.people.some((p) => p.id === m.payload.to)) {
      return 'That person is not on the Switchboard now.';
    }
    const files = m.kind === 'line' ? (m.payload.files ?? []) : [];
    const bytes = await filesThere(folder(to.boxId, me.boxId, m.id), files);
    if (bytes === null) return 'A file did not arrive at the Switchboard.';
    const queued = await queueSwitchboardItem({
      toBox: to.boxId,
      fromBox: me.boxId,
      kind: m.kind,
      messageId: m.id,
      payload: {
        to: m.payload.to,
        from: { login: from.id, name: from.name, siteName: me.name },
        ...(m.kind === 'delete' ? {} : { body: m.payload.body ?? '' }),
        ...(m.kind === 'line' ? { replyTo: m.payload.replyTo ?? null, files } : {}),
      },
      bytes,
    });
    if (!queued) return `Too much waits for ${to.name} already. Try again later.`;
    for (const n of files.keys()) {
      loose.get(me.boxId)?.delete(join(folder(to.boxId, me.boxId, m.id), String(n)));
    }
    void pump(to.boxId).catch((err) => hubLog.error('giving a line failed:', err));
    return null;
  }

  async function hear(ws: Socket, m: FromBox): Promise<void> {
    const me = members.get(ws.data.hash);
    if (!me) return ws.close(CLOSE_LEFT, 'not in the network');
    switch (m.t) {
      case 'ping':
        say(ws, { t: 'pong' });
        return;
      case 'people': {
        await saveSwitchboardPeople(me.boxId, m.people as SwitchboardPerson[]);
        me.people = m.people;
        prints.set(me.boxId, printOf(me));
        for (const other of sockets.values()) if (other !== ws) tell(other);
        return;
      }
      case 'send': {
        const refused = await send(me, m);
        say(ws, { t: 'took', n: m.n, ...(refused ? { refused } : {}) });
        return;
      }
      case 'got': {
        const item = await settleSwitchboardItem(me.boxId, m.q, m.failed);
        ws.data.open.delete(m.q);
        if (item?.kind === 'line') {
          if (item.bytes > 0) {
            await rm(folder(me.boxId, item.fromBox, item.messageId), {
              recursive: true,
              force: true,
            });
          }
          void pump(item.fromBox).catch((err) => hubLog.error('giving a status failed:', err));
        }
        await pump(me.boxId);
        return;
      }
    }
  }

  // ── The sweep ──────────────────────────────────────────────────────────────

  /** Lines nobody will take, and files no line waits with (an upload whose
   *  line never came), an hour old. */
  async function sweep(): Promise<void> {
    loose.clear();
    if (await switchboardOn()) {
      const n = await expireSwitchboardItems();
      if (n > 0) hubLog.info(`${n} lines not delivered: too old, or their box left`);
      for (const boxId of sockets.keys()) await pump(boxId);
    }
    const keep = await switchboardFileFolders();
    const ls = (p: string) => readdir(p).catch(() => []);
    for (const to of await ls(o.dir)) {
      for (const from of await ls(join(o.dir, to))) {
        for (const message of await ls(join(o.dir, to, from))) {
          if (keep.has(`${to}/${from}/${message}`)) continue;
          const at = folder(to, from, message);
          const s = await stat(at).catch(() => null);
          if (s && Date.now() - s.mtimeMs > SWEEP_MS)
            await rm(at, { recursive: true, force: true });
        }
      }
    }
  }

  // ── The server ─────────────────────────────────────────────────────────────

  const FILE = /^\/files\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/([0-4])$/;

  await mkdir(o.dir, { recursive: true });
  const sql = postgres(systemDatabaseUrl(), { max: 1, prepare: false });
  await sql.listen(SWITCHBOARD_HUB_CHANNEL, () => void asWorker(refresh));
  await refresh();

  const server = bunServe()({
    port: o.port,
    hostname: '0.0.0.0',
    maxRequestBodySize: MESSENGER_ATTACHMENT_MAX_BYTES,
    fetch: async (req, srv) => {
      const { pathname } = new URL(req.url);
      if (pathname === '/health') return new Response('ok');
      const hash = tokenHash((req.headers.get('authorization') ?? '').replace(/^Bearer /, ''));
      const me = members.get(hash);
      if (!me) return new Response('not in the network', { status: 401 });
      if (pathname === '/ws') {
        const data: Conn = {
          hash,
          boxId: me.boxId,
          told: new Map(),
          toldIds: null,
          open: new Set(),
          pumping: false,
          again: false,
          chain: Promise.resolve(),
        };
        if (srv.upgrade(req, { data })) return undefined;
        return new Response('a WebSocket only', { status: 426 });
      }
      const file = FILE.exec(pathname)?.slice(1);
      if (file && req.method === 'PUT') return putFile(me, req, file);
      if (file && req.method === 'GET') return getFile(me, file);
      return new Response('not found', { status: 404 });
    },
    websocket: {
      maxPayloadLength: FRAME_MAX,
      idleTimeout: DEAD_MS / 1000,
      open(ws) {
        // One connection for each box: the newer one is the live one.
        sockets.get(ws.data.boxId)?.close(CLOSE_REPLACED, 'a newer connection');
        sockets.set(ws.data.boxId, ws);
        hubLog.info(`box ${ws.data.boxId} connected (${sockets.size} connected)`);
        tell(ws);
        ws.data.chain = asWorker(() =>
          markSwitchboardSeen(ws.data.boxId)
            .then(() => pump(ws.data.boxId))
            .catch((err) => hubLog.error('opening a connection failed:', err)),
        );
      },
      message(ws, raw) {
        const m = parseFrame(FromBox, raw);
        if (!m) return ws.close(1008, 'a frame this hub does not know');
        ws.data.chain = asWorker(() =>
          ws.data.chain
            .then(() => hear(ws, m))
            .catch((err) => {
              // The box sends again what got no answer.
              hubLog.error(`box ${ws.data.boxId}: ${m.t} failed:`, err);
              ws.close(1011, 'try again');
            }),
        );
      },
      close(ws) {
        if (sockets.get(ws.data.boxId) !== ws) return;
        sockets.delete(ws.data.boxId);
        hubLog.info(`box ${ws.data.boxId} left (${sockets.size} connected)`);
        void asWorker(() => markSwitchboardSeen(ws.data.boxId)).catch(() => {});
      },
    },
  });
  const swept = () => void sweep().catch((err) => hubLog.error('the sweep failed:', err));
  const timers = [setInterval(() => void refresh(), REFRESH_MS), setInterval(swept, SWEEP_MS)];
  swept();
  hubLog.info(`listening on ${server.port}, ${members.size} boxes in the network`);

  return {
    port: server.port,
    refresh,
    async stop() {
      for (const t of timers) clearInterval(t);
      await server.stop(true);
      await sql.end({ timeout: 5 });
    },
  };
}
