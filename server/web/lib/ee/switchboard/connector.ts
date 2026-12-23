/**
 * A box's connection to the Switchboard hub (docs/switchboard.md). It runs in
 * the push worker (workers/push-notify.ts), which every box has, and loads
 * only while the edition switch `switchboard` is on. The box calls the hub
 * and stays connected: the hub never calls a box, so a box behind a firewall
 * needs no way in.
 *
 * Out: the outbox, in order. The hub answers each item; only then is it
 * taken off, so a cut line goes again (the other box stores it once).
 * In: one item at a time, in order. It is answered after it is stored.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import postgres from 'postgres';
import {
  SwitchboardRefusal,
  clearSwitchboard,
  keepSites,
  lineStored,
  localPeople,
  markLink,
  outFiles,
  outboxNext,
  receiveChange,
  receiveLine,
  savePeople,
  setDelivery,
  settleOut,
  type SwitchboardOut,
} from '@mantle/content/ee/switchboard-connector';
import {
  SWITCHBOARD_CHANNEL,
  linkIn,
  readLink,
  type SwitchboardLinkRow,
} from '@mantle/content/ee/switchboard';
import { MESSENGER_ATTACHMENT_MAX_BYTES } from '@mantle/content/messenger';
import { systemDatabaseUrl, type SwitchboardFile } from '@mantle/db';
import { NET_TIMEOUTS, errorMessage } from '@mantle/std';
import { EgressTooLargeError, egressFetch } from '@mantle/std/egress';
import { getContent } from '@mantle/storage';
import { log } from '@mantle/tracing';
import { loadAnchorId } from '../../auth/login-row';
import {
  CLOSE_LEFT,
  DEAD_MS,
  FromHub,
  PING_MS,
  WINDOW,
  boxToken,
  parseFrame,
  type FromBox,
} from './protocol';

const boxLog = log('switchboard');

/** The link and the people list are looked at again this often. */
const LOOK_MS = 30_000;
const RETRY_MAX_MS = 30_000;
/** An item this box fails to store this often goes back as failed, so one
 *  bad line never holds up the rest. */
const TRIES = 5;

/** The hub said no to a file: the line does not go. */
class Refused extends Error {}

type Live = {
  ws: WebSocket;
  link: SwitchboardLinkRow;
  auth: { authorization: string };
  ready: boolean;
  /** When it opened, and when the hub last said something. */
  since: number;
  heard: number;
  /** Given to the hub and not answered, by outbox id. */
  open: Map<number, SwitchboardOut>;
  pumping: boolean;
  /** Something came while it was pumping: look once more. */
  again: boolean;
  people: { print: string; ids: Set<string> };
  chain: Promise<void>;
};

export async function startConnector(): Promise<() => Promise<void>> {
  // The socket's and the listener's callbacks come from outside: each runs as
  // the worker that started the connector.
  const asWorker = AsyncLocalStorage.snapshot();
  let live: Live | null = null;
  let stopped = false;
  let cleared = false;
  let failures = 0;
  let retryAt = 0;
  const tries = new Map<number, number>();

  const say = (l: Live, m: FromBox) => l.ws.send(JSON.stringify(m));

  function drop(l: Live, why: string): void {
    boxLog.warn(`hanging up: ${why}`);
    l.ws.close(1000);
    closed(l, why);
  }

  /** The connection is gone, whoever ended it. The wait grows until one has
   *  held for a while: a connection that opens and breaks is a failure too. */
  function closed(l: Live, why: string): void {
    if (live !== l) return;
    live = null;
    failures = l.ready && Date.now() - l.since > RETRY_MAX_MS ? 1 : failures + 1;
    const wait = Math.min(RETRY_MAX_MS, 1000 * 2 ** Math.min(failures - 1, 6));
    retryAt = Date.now() + wait;
    setTimeout(look, wait + 10).unref?.();
    void markLink({ connectedAt: null, error: why.slice(0, 200) }).catch(() => {});
  }

  function open(link: SwitchboardLinkRow): void {
    const auth = { authorization: `Bearer ${boxToken(link.hubUrl!, link.boxId!)}` };
    // Bun's WebSocket takes headers; the DOM type does not know them.
    const Ws = WebSocket as unknown as new (url: string, o: { headers: object }) => WebSocket;
    const ws = new Ws(`${link.hubUrl!.replace(/^http/, 'ws')}/ws`, { headers: auth });
    const l: Live = {
      ws,
      link,
      auth,
      ready: false,
      since: 0,
      heard: Date.now(),
      open: new Map(),
      pumping: false,
      again: false,
      people: { print: '', ids: new Set() },
      chain: Promise.resolve(),
    };
    live = l;
    const opened = () => {
      l.ready = true;
      l.since = l.heard = Date.now();
      boxLog.info('connected to the Switchboard');
      void markLink({ connectedAt: new Date(), error: null }).catch(() => {});
      void look();
    };
    ws.onopen = () => asWorker(opened);
    ws.onmessage = (e) => asWorker(heardFrame, e);
    const heardFrame = (e: MessageEvent) => {
      l.heard = Date.now();
      const m = parseFrame(FromHub, e.data);
      if (!m) return drop(l, 'the hub said something this box does not know');
      l.chain = l.chain
        .then(() => (live === l ? hear(l, m) : undefined))
        .catch((err) => drop(l, errorMessage(err)));
    };
    ws.onclose = (e) => asWorker(hungUp, e.code);
    const hungUp = (code: number) => {
      if (code !== CLOSE_LEFT) return closed(l, `closed (${code})`);
      if (live === l) void clearSwitchboard().catch(() => {});
      closed(l, 'this box is not in the network');
    };
    ws.onerror = () => {};
  }

  // ── Out ────────────────────────────────────────────────────────────────────

  async function tellPeople(l: Live): Promise<void> {
    const people = await localPeople();
    const print = createHash('sha1').update(JSON.stringify(people)).digest('hex');
    if (print === l.people.print) return;
    l.people = { print, ids: new Set(people.map((p) => p.id)) };
    say(l, { t: 'people', people });
  }

  /** One file of a line, up (a PUT with its bytes) or down. */
  const fileAt = (l: Live, path: string, put?: Buffer) =>
    egressFetch(
      `${l.link.hubUrl}/files/${path}`,
      put ? { method: 'PUT', headers: l.auth, body: new Uint8Array(put) } : { headers: l.auth },
      {
        timeoutMs: NET_TIMEOUTS.switchboardFile,
        maxBytes: MESSENGER_ATTACHMENT_MAX_BYTES,
        redirect: 'error',
        // The hub is the Control Center's box, on the company's own network.
        allowLan: true,
      },
    );

  async function putFiles(l: Live, out: SwitchboardOut): Promise<void> {
    if (!out.payload.files?.length) return;
    for (const [n, f] of (await outFiles(out.messageId)).entries()) {
      const chunks: Uint8Array[] = [];
      for await (const c of (await getContent(f.path)).body) chunks.push(c as Uint8Array);
      const res = await fileAt(l, `${out.toSite}/${out.messageId}/${n}`, Buffer.concat(chunks));
      if (res.status === 404) throw new Refused('That box is not on the Switchboard now.');
      if (!res.ok) throw new Error(`a file got ${res.status} from the hub`);
    }
  }

  /** Give the hub what waits here, WINDOW at a time, oldest first. */
  async function pump(l: Live): Promise<void> {
    l.again = true;
    if (l.pumping) return;
    l.pumping = true;
    try {
      while (l.again && live === l && l.open.size < WINDOW) {
        l.again = false;
        for (const out of await outboxNext([...l.open.keys()], WINDOW - l.open.size)) {
          // A login made a moment ago: the hub must know it first.
          if (!l.people.ids.has(out.payload.from.login)) await tellPeople(l);
          try {
            if (out.kind === 'line') await putFiles(l, out);
          } catch (err) {
            if (!(err instanceof Refused)) throw err;
            await settleOut(out, err.message);
            l.again = true;
            continue;
          }
          l.open.set(out.id, out);
          say(l, {
            t: 'send',
            n: out.id,
            to: out.toSite,
            kind: out.kind,
            id: out.messageId,
            payload: out.payload,
          });
        }
      }
    } finally {
      l.pumping = false;
    }
  }

  // ── In ─────────────────────────────────────────────────────────────────────

  async function getFile(l: Live, from: string, message: string, n: number, f: SwitchboardFile) {
    const res = await fileAt(l, `${from}/${message}/${n}`);
    if (res.status === 404) throw new SwitchboardRefusal('A file of this line is gone.');
    if (!res.ok) throw new Error(`a file got ${res.status} from the hub`);
    const bytes = Buffer.from(
      await res.arrayBuffer().catch((err) => {
        throw err instanceof EgressTooLargeError
          ? new SwitchboardRefusal('A file of this line is too large.')
          : err;
      }),
    );
    if (createHash('sha256').update(bytes).digest('hex') !== f.sha256) {
      throw new SwitchboardRefusal('A file came with other bytes than its line says.');
    }
    return { file: f, bytes };
  }

  async function store(l: Live, m: Extract<FromHub, { t: 'item' }>): Promise<void> {
    const item = { fromSite: m.from, messageId: m.id, payload: m.payload };
    if (m.kind === 'status') {
      return setDelivery([m.id], m.payload.status ?? 'delivered', m.payload.reason ?? null);
    }
    if (m.kind !== 'line') return receiveChange(item, m.kind);
    if (await lineStored(item)) return;
    const owner = await loadAnchorId();
    if (!owner) throw new SwitchboardRefusal('That box is not set up yet.');
    const files = [];
    for (const [n, f] of (m.payload.files ?? []).entries()) {
      files.push(await getFile(l, m.from, m.id, n, f));
    }
    await receiveLine(owner, item, files);
  }

  async function hear(l: Live, m: FromHub): Promise<void> {
    switch (m.t) {
      case 'pong':
        return;
      case 'sites':
        return keepSites(m.ids);
      case 'site':
        return savePeople({ id: m.id, name: m.name }, m.people);
      case 'took': {
        const out = l.open.get(m.n);
        if (out) await settleOut(out, m.refused ?? null);
        l.open.delete(m.n);
        // Beside the chain: a file on its way out never holds up what comes in.
        void pump(l).catch((err) => drop(l, errorMessage(err)));
        return;
      }
      case 'item': {
        let failed: string | undefined;
        try {
          await store(l, m);
        } catch (err) {
          const n = (tries.get(m.q) ?? 0) + 1;
          tries.set(m.q, n);
          if (err instanceof SwitchboardRefusal) failed = err.message;
          else if (n < TRIES) throw err;
          else {
            boxLog.error(`item ${m.q} is not stored after ${n} tries:`, err);
            failed = 'The other box could not store this line.';
          }
        }
        tries.delete(m.q);
        say(l, { t: 'got', q: m.q, ...(failed ? { failed } : {}) });
      }
    }
  }

  // ── The look ───────────────────────────────────────────────────────────────

  async function step(): Promise<void> {
    if (stopped) return;
    const link = await readLink();
    if (!linkIn(link)) {
      if (live) {
        const l = live;
        live = null;
        // The hub hears of the opt-out on the Control Center's next run; until
        // then nobody is here to write to.
        if (l.ready) say(l, { t: 'people', people: [] });
        l.ws.close(1000);
        await markLink({ connectedAt: null, error: null });
      }
      if (!cleared) await clearSwitchboard();
      cleared = true;
      return;
    }
    cleared = false;
    if (live && (live.link.hubUrl !== link!.hubUrl || live.link.boxId !== link!.boxId)) {
      drop(live, 'the hub moved');
      retryAt = 0;
    }
    if (!live) {
      if (Date.now() >= retryAt) open(link!);
      return;
    }
    const l = live;
    if (!l.ready) return;
    await tellPeople(l);
    void pump(l).catch((err) => drop(l, errorMessage(err)));
  }
  let steps: Promise<void> = Promise.resolve();
  function look(): Promise<void> {
    steps = steps.then(step).catch((err) => boxLog.error('the connector failed:', err));
    return steps;
  }

  const sql = postgres(systemDatabaseUrl(), { max: 1, prepare: false });
  await sql.listen(SWITCHBOARD_CHANNEL, () => void asWorker(look));
  const timers = [
    setInterval(() => void look(), LOOK_MS),
    setInterval(() => {
      const l = live;
      if (!l) return;
      if (Date.now() - l.heard > DEAD_MS) return drop(l, 'the hub went quiet');
      if (l.ready) say(l, { t: 'ping' });
    }, PING_MS),
  ];
  await look();

  return async () => {
    stopped = true;
    for (const t of timers) clearInterval(t);
    const l = live;
    live = null;
    l?.ws.close(1000);
    await steps;
    await sql.end({ timeout: 5 });
  };
}
