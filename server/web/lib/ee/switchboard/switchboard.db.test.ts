/**
 * The Switchboard end to end (docs/switchboard.md) on a real migrated
 * Postgres: the real hub, and the real connector of the hub's own box. The
 * other box is a bare WebSocket client, so each frame it sends or gets is
 * seen here.
 *
 *  - who may connect: only a box whose place is `in`, on the company switch;
 *  - the people lists reach the other box, and leave with it;
 *  - a line with a file both ways, stored once, its delivery shown;
 *  - an edit and a delete follow it; a refusal says why;
 *  - the hub takes no line from a login that is not the box's, and serves a
 *    box no file but its own;
 *  - lines wait for a box that is away, and fail when it left;
 *  - the opt-out and the company switch close it at once.
 *
 *   MANTLE_TEST_DATABASE_URL=postgres://… bun run test server/web/lib/ee/switchboard
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FromBox, FromHub } from './protocol';

const URL_ = process.env.MANTLE_TEST_DATABASE_URL;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

const store = vi.hoisted(() => new Map<string, Buffer>());
vi.mock('@mantle/files/broker', () => ({
  stageFileObject: vi.fn(async (bytes: Buffer) => {
    const key = `attachments/${sha(bytes)}`;
    store.set(key, bytes);
    return { key };
  }),
  stageSpooledObject: vi.fn(),
}));
vi.mock('@mantle/storage', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getContent: vi.fn(async (key: string) => ({ body: Readable.from([store.get(key)!]) })),
}));

/** Ask until it answers something (the parts talk over sockets). */
async function until<T>(what: string, ask: () => Promise<T | null | undefined | false>) {
  for (let i = 0; i < 100; i++) {
    const got = await ask();
    if (got) return got;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`never: ${what}`);
}

describe.skipIf(!URL_)('the Switchboard', () => {
  type Ts = typeof import('@mantle/db/test-support');
  let ts: Ts;
  let scratch: Awaited<ReturnType<Ts['createMigratedScratchDatabase']>> | undefined;
  let m: typeof import('@mantle/db');
  let ms: typeof import('@mantle/content/messenger');
  let ma: typeof import('@mantle/content/messenger-attachments');
  let box: typeof import('@mantle/content/ee/switchboard');
  let hubStore: typeof import('@mantle/db/ee/switchboard');
  let hubQueue: typeof import('@mantle/db/ee/switchboard-hub');
  let hub: import('./hub').Hub;
  let base = '';
  let dir = '';
  let stopConnector: (() => Promise<void>) | undefined;
  let sql: ReturnType<Ts['superuserClient']>;

  let chat = '';
  const owner = randomUUID();
  const ann = randomUUID(); // a member on the hub's own box
  const FAR = randomUUID();
  const eve = randomUUID(); // a person on the far box
  const TOKEN = 'the-far-box-token';
  // Room for the largest files this test sends, with none of it spent.
  const BURST = 8000;
  const actor = (loginId: string) => ({ ownerId: owner, loginId, via: null });
  const as = <T>(loginId: string, fn: () => Promise<T>) => m.withViewer({ login: loginId }, fn);
  const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');

  /** The far box: everything the hub said to it, and what it says. */
  async function far(token = TOKEN) {
    const heard: FromHub[] = [];
    const Ws = WebSocket as unknown as new (u: string, o: object) => WebSocket;
    const ws = new Ws(`${base.replace('http', 'ws')}/ws`, {
      headers: { authorization: `Bearer ${token}` },
    });
    let closed: number | null = null;
    ws.onmessage = (e) => heard.push(JSON.parse(String(e.data)) as FromHub);
    ws.onclose = (e) => (closed = e.code);
    ws.onerror = () => {};
    await until('open or refused', async () => ws.readyState === 1 || closed !== null);
    let n = 0;
    return {
      heard,
      open: () => ws.readyState === 1,
      closed: () => closed,
      close: () => ws.close(),
      say: (x: FromBox) => ws.send(JSON.stringify(x)),
      send(
        x: { id: string; kind?: 'line' | 'edit' | 'delete'; body?: string } & Partial<{
          from: string;
          to: string;
          files: { name: string; mime: string; bytes: number; sha256: string }[];
          replyTo: string;
          via: string;
        }>,
      ) {
        this.say({
          t: 'send',
          n: ++n,
          to: hubStore.SWITCHBOARD_SELF,
          kind: x.kind ?? 'line',
          id: x.id,
          payload: {
            to: x.to ?? ann,
            from: { login: x.from ?? eve, name: 'A name the hub does not believe' },
            body: x.body,
            files: x.files,
            replyTo: x.replyTo,
            via: x.via,
          },
        });
        return until(`took ${n}`, async () => heard.find((h) => h.t === 'took' && h.n === n));
      },
      next: <K extends FromHub['t']>(
        t: K,
        ok: (h: Extract<FromHub, { t: K }>) => boolean = () => true,
      ) =>
        until(t, async () => {
          const i = heard.findIndex((h) => h.t === t && ok(h as Extract<FromHub, { t: K }>));
          return i < 0 ? null : (heard.splice(i, 1)[0] as Extract<FromHub, { t: K }>);
        }),
    };
  }
  const file = (path: string, init: RequestInit = {}, token = TOKEN) =>
    fetch(`${base}/files/${path}`, { ...init, headers: { authorization: `Bearer ${token}` } });
  /** As the Control Center's own worker. */
  const cc = <T>(fn: () => Promise<T>) => m.runAsSystem('worker:control', fn);
  const people = () => as(ann, () => box.remotePeople(''));
  const send = (line: Parameters<typeof ms.sendMessengerMessage>[2]) =>
    as(ann, () => ms.sendMessengerMessage(actor(ann), chat, line));
  const linesOf = async (c: string) =>
    (await as(ann, () => ms.listMessengerMessages(actor(ann), c, { limit: 100 }))).messages;
  const placeFar = (state: 'in' | 'out' | 'off') =>
    cc(() =>
      hubStore.saveSwitchboardBox({
        boxId: FAR,
        name: 'Far',
        state,
        tokenHash: state === 'in' ? sha(Buffer.from(TOKEN)) : null,
        reason: null,
      }),
    );

  beforeAll(async () => {
    ts = await import('@mantle/db/test-support');
    scratch = await ts.createMigratedScratchDatabase(URL_!);
    process.env.DATABASE_URL = scratch.url;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    process.env.SESSION_SECRET ??= 'switchboard-db-test-secret-at-least-32-chars';
    process.env.MANTLE_EDITION_FEATURES = 'control-center=on,switchboard=on';
    m = await import('@mantle/db');
    sql = ts.superuserClient(scratch.url);
    await sql`insert into auth.users (id, email, password_hash, role, is_owner, display_name)
      values (${owner}, 'owner@example.invalid', 'x', 'admin', true, 'Olive Owner')`;
    await ts.runWorkspacesSwitch(scratch.url);
    await sql`insert into auth.users (id, email, password_hash, role, display_name)
      values (${ann}, 'ann@example.invalid', 'x', 'member', 'Ann')`;
    await sql`insert into control_boxes (id, url, label) values (${FAR}, 'https://far.example', 'Far')`;
    await sql`insert into control_service (public_key) values ('ed25519:x')`;
    ms = await import('@mantle/content/messenger');
    ma = await import('@mantle/content/messenger-attachments');
    box = await import('@mantle/content/ee/switchboard');
    hubStore = await import('@mantle/db/ee/switchboard');
    hubQueue = await import('@mantle/db/ee/switchboard-hub');
    dir = await mkdtemp(join(tmpdir(), 'mantle-switchboard-'));
    // The hub's own box joins at the port the hub got: a free one, found first.
    const free = (await import('node:net')).createServer().listen(0);
    const port = (free.address() as { port: number }).port;
    await new Promise((r) => free.close(r));
    base = `http://127.0.0.1:${port}`;
    // Each part as its own worker, as in the containers.
    const { startHub } = await import('./hub');
    const { startConnector } = await import('./connector');
    hub = await m.runAsSystem('worker:switchboard', () =>
      startHub({ port, dir, selfUrl: base, burst: BURST }),
    );
    stopConnector = await m.runAsSystem('worker:push-notify', () => startConnector());
  });

  afterAll(async () => {
    await stopConnector?.();
    await hub?.stop();
    await sql?.end();
    await scratch?.drop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('is closed while the company switch is off, whatever the token', async () => {
    await placeFar('in');
    await hub.refresh();
    expect((await far()).closed()).not.toBeNull();
    expect((await box.switchboardStatus()).state).toBe('off');
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it('lets in the boxes of the network, and passes the people round', async () => {
    expect(await cc(() => hubStore.setSwitchboardOn(true))).toBe(true);
    await until('the own box connects', async () => (await box.switchboardStatus()).connectedAt);
    expect((await far('another-token')).open()).toBe(false);
    const f = await far();
    const own = await f.next('site', (s) => s.people.length > 0);
    expect(own.people.map((p) => p.name).sort()).toEqual(['Ann', 'Olive Owner']);
    expect(JSON.stringify(own)).not.toContain('example.invalid');
    f.say({
      t: 'people',
      // A list that names a person twice cuts nobody off.
      people: [0, 1].map(() => ({ id: eve, name: 'Eve', e: sha(Buffer.from('eve@far.example')) })),
    });
    const [p] = await until('Eve is listed', async () => {
      const list = await people();
      return list.length > 0 && list;
    });
    expect(p).toMatchObject({ kind: 'remote', id: `${FAR}/${eve}`, name: 'Eve', site: 'Far' });
    expect(await box.remotePeople('EVE@far.example')).toHaveLength(1);
    expect(await box.remotePeople('nobody')).toHaveLength(0);
    f.close();
  });

  it('carries a line with a file there, and says when it arrived', async () => {
    // As a request does: in Ann's own scope.
    chat = (
      await as(ann, () =>
        ms.createMessengerConversation(actor(ann), {
          kind: 'direct',
          participants: [`${FAR}/${eve}`],
        }),
      )
    ).conversationId;
    const up = await ma.uploadMessengerAttachment(actor(ann), chat, {
      filename: 'shot.png',
      bytes: PNG,
    });
    // The far box is away: the line waits at the hub.
    const { message: line } = await send({
      body: 'Is the pump back?',
      attachments: [up.id],
    });
    expect(line.delivery).toBe('sending');
    await until('sent', async () => (await linesOf(chat))[0]!.delivery === 'sent');
    const f = await far();
    const item = await f.next('item');
    expect(item).toMatchObject({
      from: hubStore.SWITCHBOARD_SELF,
      kind: 'line',
      payload: { to: eve, from: { login: ann, name: 'Ann' }, body: 'Is the pump back?' },
    });
    const got = await file(`${item.from}/${item.id}/0`);
    expect(Buffer.from(await got.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await file(`${item.from}/${item.id}/1`)).status).toBe(404);
    f.say({ t: 'got', q: item.q });
    await until('delivered', async () => (await linesOf(chat))[0]!.delivery === 'delivered');
    // Nothing of it stays at the hub.
    await until(
      'the file is gone',
      async () => (await file(`${item.from}/${item.id}/0`)).status === 404,
    );
    expect(await sql`select 1 from switchboard_queue`).toHaveLength(0);
    f.close();
  });

  it('stores a line from there once, with its file, then its edit and its delete', async () => {
    const f = await far();
    const id = randomUUID();
    const files = [{ name: 'plan.png', mime: 'image/png', bytes: PNG.length, sha256: sha(PNG) }];
    const [mine] = await linesOf(chat);
    // The file must be there first.
    expect(await f.send({ id, files })).toMatchObject({ refused: expect.stringMatching(/file/) });
    await file(`${hubStore.SWITCHBOARD_SELF}/${id}/0`, { method: 'PUT', body: PNG });
    for (let twice = 0; twice < 2; twice++) {
      expect(
        await f.send({ id, body: 'It is.', files, replyTo: mine!.id, via: 'Claude Code' }),
      ).not.toHaveProperty('refused');
      expect((await f.next('item', (i) => i.kind === 'status')).payload.status).toBe('delivered');
      await file(`${hubStore.SWITCHBOARD_SELF}/${id}/0`, { method: 'PUT', body: PNG });
    }
    const lines = await linesOf(chat);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({
      authorKind: 'remote',
      // The hub's own name for them, never the sender's.
      authorName: 'Eve',
      body: 'It is.',
      // An agent wrote it on Eve's account: it does not read as Eve's own.
      via: 'Claude Code',
      replyToSeq: 1,
      delivery: null,
    });
    expect(lines[1]!.files).toMatchObject([{ name: 'plan.png', bytes: PNG.length }]);
    // The phone names the box beside the person.
    expect(await ms.messengerPushText(ann, chat)).toMatchObject({
      title: 'Eve (Far)',
      body: 'It is.',
      forMe: true,
    });

    await f.send({ id, kind: 'edit', body: 'It is not.' });
    await until('the edit', async () => (await linesOf(chat))[1]!.body === 'It is not.');
    // An edit names a line of its own chat only.
    await f.send({ id: mine!.id, kind: 'edit', body: 'Mine now.' });
    await f.send({ id, kind: 'delete' });
    await until('the delete', async () => (await linesOf(chat))[1]!.deletedAt);
    expect((await linesOf(chat))[0]!.body).toBe('Is the pump back?');
    f.close();
  });

  it('gives a line that was written at the same moment as a later one', async () => {
    const f = await far();
    const early = { outbox: randomUUID(), queue: randomUUID() };
    let commit = () => {};
    const hold = new Promise<void>((r) => (commit = r));
    let held = () => {};
    const taken = new Promise<void>((r) => (held = r));
    const payload = (body: string) => ({
      to: eve,
      from: { login: ann, name: 'Ann', siteName: 'x' },
      body,
    });
    // Two writes take the lower ids and commit last.
    const slow = sql.begin(async (tx) => {
      await tx`insert into switchboard_outbox (to_site, kind, message_id, payload)
        values (${FAR}, 'line', ${early.outbox}, ${tx.json(payload('early out'))})`;
      await tx`insert into switchboard_queue (to_box, from_box, kind, message_id, payload)
        values (${FAR}, ${hubStore.SWITCHBOARD_SELF}, 'line', ${early.queue},
                ${tx.json(payload('early in'))})`;
      held();
      await hold;
      await tx`select pg_notify('switchboard', '')`;
    });
    await taken;
    const { message: later } = await send({ body: 'Later' });
    f.say({ t: 'got', q: (await f.next('item', (i) => i.id === later.id)).q });
    commit();
    await slow;
    for (const id of [early.outbox, early.queue]) {
      f.say({ t: 'got', q: (await f.next('item', (i) => i.id === id)).q });
    }
    f.close();
  });

  it('holds the room for one box to its own lines', async () => {
    const other = randomUUID();
    await sql`insert into switchboard_queue (to_box, from_box, kind, message_id, payload)
      select ${FAR}::uuid, ${other}::uuid, 'line', gen_random_uuid(), '{}'::jsonb
        from generate_series(1, ${hubQueue.SWITCHBOARD_WAITING_MAX})`;
    const put = (fromBox: string, kind: 'line' | 'edit') =>
      cc(() =>
        hubQueue.queueSwitchboardItem({
          toBox: FAR,
          fromBox,
          kind,
          messageId: randomUUID(),
          payload: { to: eve, from: { login: ann } },
          bytes: 0,
        }),
      );
    expect(await put(other, 'line')).toBe(false);
    expect(await put(other, 'edit')).toBe(true);
    expect(await put(hubStore.SWITCHBOARD_SELF, 'line')).toBe(true);
    await sql`delete from switchboard_queue`;
  });

  it('refuses a sender, a reader or a file that is not theirs, and says why', async () => {
    const f = await far();
    const id = randomUUID();
    expect(await f.send({ id, body: 'x', from: ann })).toMatchObject({
      refused: expect.stringMatching(/people list/),
    });
    expect(await f.send({ id, body: 'x', to: randomUUID() })).toMatchObject({
      refused: expect.stringMatching(/not on the Switchboard/),
    });
    // A path out of the folder is no file of anyone.
    expect((await file(`${FAR}/..%2F..%2F${id}/0`)).status).toBe(404);
    expect((await file(`${FAR}/${id}/0`, {}, 'another-token')).status).toBe(401);
    f.close();
  });

  it('shows the failure of a line the other box cannot store', async () => {
    const f = await far();
    const { message: line } = await send({ body: 'Hello?' });
    const item = await f.next('item', (i) => i.id === line.id);
    f.say({ t: 'got', q: item.q, failed: 'This person has no active login there.' });
    const failed = await until('failed', async () =>
      (await linesOf(chat)).find((l) => l.id === line.id && l.delivery === 'failed'),
    );
    expect(failed.deliveryError).toBe('This person has no active login there.');
    f.close();
  });

  it('gives a line again when the connection was cut before the answer', async () => {
    const f = await far();
    const { message: line } = await send({ body: 'Again' });
    await f.next('item', (i) => i.id === line.id);
    f.close();
    const g = await far();
    const item = await g.next('item', (i) => i.id === line.id);
    g.say({ t: 'got', q: item.q });
    await until('delivered', async () => (await linesOf(chat)).at(-1)!.delivery === 'delivered');
    // A newer connection of the same box takes the place of the older.
    const h = await far();
    await until('replaced', async () => g.closed() === 4002);
    h.close();
  });

  it("closes this box at once on its Admin's word, and opens it again", async () => {
    const other = await far();
    await other.next('site', (x) => x.people.length > 0);
    await box.closeSwitchboard(true);
    expect((await other.next('site')).people).toEqual([]);
    other.close();
    await until('nobody is listed', async () => (await people()).length === 0);
    expect((await box.switchboardStatus()).state).toBe('out');
    await expect(send({ body: 'Anyone?' })).rejects.toThrow(/not on the Switchboard/);
    await hub.refresh();
    const f = await far();
    expect(await f.next('sites')).toEqual({ t: 'sites', ids: [] });
    await box.closeSwitchboard(false);
    await hub.refresh();
    await until('Eve is back', async () => (await people()).length === 1);
    f.close();
  });

  it('takes a box out: its people go, and what waited for it fails', async () => {
    const { message: line } = await send({ body: 'Too late' });
    await until('sent', async () => (await linesOf(chat)).at(-1)!.delivery === 'sent');
    const f = await far();
    await placeFar('out');
    await until('hung up', async () => f.closed() === 4001);
    await until('nobody is listed', async () => (await people()).length === 0);
    expect(await cc(() => hubQueue.expireSwitchboardItems())).toBe(0);
    expect(await cc(() => hubQueue.failGoneSwitchboardItems())).toBe(1);
    expect(
      await sql`select payload->>'status' as s from switchboard_queue where message_id = ${line.id}`,
    ).toEqual([{ s: 'failed' }]);
  });

  it('keeps with a line the files it names, and nothing else', async () => {
    await placeFar('in');
    await hub.refresh();
    const f = await far();
    const to = hubStore.SWITCHBOARD_SELF;
    const id = randomUUID();
    // The reader's box is away, so the line waits.
    await stopConnector!();
    const put = (n: number, body: Buffer) =>
      file(`${to}/${id}/${n}`, { method: 'PUT', body: new Uint8Array(body) });
    const files = [{ name: 'plan.png', mime: 'image/png', bytes: PNG.length, sha256: sha(PNG) }];
    const at = join(dir, 'held', to, FAR, id);
    await put(0, PNG);
    await put(1, PNG);
    expect(await f.send({ id, files })).not.toHaveProperty('refused');
    expect(await readdir(at)).toEqual(['0']);
    // A later upload changes nothing of it, and saying the line again drops it.
    const big = Buffer.alloc(1000, 1);
    for (const n of [0, 1, 4]) expect((await put(n, big)).status).toBe(204);
    expect(await f.send({ id, files })).not.toHaveProperty('refused');
    expect(await readdir(at)).toEqual(['0']);
    expect((await stat(join(at, '0'))).size).toBe(PNG.length);
    expect(await readdir(join(dir, 'in', to, FAR))).not.toContain(id);
    expect(await sql`select 1 from switchboard_queue where message_id = ${id}`).toHaveLength(1);
    // A file of another size than the line says goes, and the line with it.
    const bad = randomUUID();
    await file(`${to}/${bad}/0`, { method: 'PUT', body: new Uint8Array(big) });
    expect(await f.send({ id: bad, files })).toMatchObject({
      refused: expect.stringMatching(/file/),
    });
    expect(await readdir(join(dir, 'held', to, FAR))).toEqual([id]);
    const { startConnector } = await import('./connector');
    stopConnector = await m.runAsSystem('worker:push-notify', () => startConnector());
    await until('delivered', async () =>
      f.heard.some((h) => h.t === 'item' && h.kind === 'status' && h.id === id),
    );
    f.close();
  });

  it('takes no more files than it can hold for lines that never come', async () => {
    const body = Buffer.alloc(ms.MESSENGER_ATTACHMENT_MAX_BYTES, 1);
    const put = async () =>
      (await file(`${hubStore.SWITCHBOARD_SELF}/${randomUUID()}/0`, { method: 'PUT', body }))
        .status;
    // Room for 20 of the largest, less the few bytes left by the test above.
    for (let i = 0; i < 19; i++) expect(await put()).toBe(204);
    await put();
    expect(await put()).toBe(429);
  });

  it('slows down a box that asks too much, and cuts off one that floods', async () => {
    // A box that has spent nothing yet.
    const id = randomUUID();
    await sql`insert into control_boxes (id, url, label) values (${id}, 'https://loud.example', 'Loud')`;
    await cc(() =>
      hubStore.saveSwitchboardBox({
        boxId: id,
        name: 'Loud',
        state: 'in',
        tokenHash: sha(Buffer.from('loud')),
        reason: null,
      }),
    );
    await hub.refresh();
    const f = await far('loud');
    const pings = (n: number) => {
      for (let i = 0; i < n; i++) f.say({ t: 'ping' });
    };
    // Three seconds over its budget: the line waits, and the hub still answers.
    pings(BURST + 14);
    const at = Date.now();
    const took = f.send({ id: randomUUID(), body: 'x', from: eve });
    await until('every pong', async () => f.heard.filter((h) => h.t === 'pong').length > BURST);
    expect(f.heard.some((h) => h.t === 'took')).toBe(false);
    expect(await took).toHaveProperty('refused');
    expect(Date.now() - at).toBeGreaterThan(1500);
    pings(300);
    await until('cut off', async () => f.closed() === 1013);
    // The next connection does not start with a new budget.
    const g = await far('loud');
    for (let i = 0; i < 300; i++) g.say({ t: 'ping' });
    await until('cut off again', async () => g.closed() === 1013);
    expect((await box.switchboardStatus()).connectedAt).not.toBeNull();
  });

  it('ends an old line while the company switch is off', async () => {
    await cc(() => hubStore.setSwitchboardOn(false));
    const id = randomUUID();
    await sql`insert into switchboard_queue (to_box, from_box, kind, message_id, payload, created_at)
      values (${FAR}, ${hubStore.SWITCHBOARD_SELF}, 'line', ${id},
              ${sql.json({ to: eve, from: { login: ann } })}, now() - interval '31 days')`;
    expect(await cc(() => hubQueue.expireSwitchboardItems())).toBe(1);
    expect(
      await sql`select payload->>'status' as s from switchboard_queue where message_id = ${id}`,
    ).toEqual([{ s: 'failed' }]);
    await cc(() => hubStore.setSwitchboardOn(true));
  });

  it('closes everything with the company switch', async () => {
    await hub.refresh();
    const f = await far();
    expect(f.open()).toBe(true);
    await cc(() => hubStore.setSwitchboardOn(false));
    await until('hung up', async () => f.closed() !== null);
    await until('off here', async () => (await box.switchboardStatus()).state === 'off');
    expect(await readdir(dir)).toBeDefined();
  });
});
