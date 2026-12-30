import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRegister } from './register';

/** The secwall register. smoke.sh runs it with a real engine. */
const T = Date.UTC(2026, 0, 15, 12) / 1000;
const hash = (key: string) => createHash('sha512').update(key).digest('hex');
let dir: string;
let engine: Database;
let clock: number;
let handle: (req: Request) => Promise<Response>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'secwall-'));
  engine = new Database(join(dir, 'crowdsec.db'), { create: true });
  engine.run('create table bouncers (name text, api_key text, revoked bool, auto_created bool)');
  engine.run('create table decisions (value text, origin text, scenario text, until datetime)');
  const box = engine.query('insert into bouncers values (?, ?, ?, ?)');
  box.run('caddy', hash('own'), 0, 0);
  box.run('box-a', hash('key-a'), 0, 0);
  box.run('box-b', hash('key-b'), 0, 0);
  box.run('box-c', hash('key-c'), 1, 0);
  const listed = engine.query('insert into decisions values (?, ?, ?, ?)');
  const until = (hours: number) =>
    new Date((T + hours * 3600) * 1000).toISOString().replace('T', ' ').replace('Z', '+00:00');
  listed.run('203.0.113.5', 'CAPI', 'http:scan', until(24));
  listed.run('203.0.113.5', 'lists', 'scanners', until(-1));
  listed.run('203.0.113.5', 'lists', 'unsubscribed', until(-7));
  listed.run('203.0.113.5', 'cscli', 'by hand', until(24));
  clock = T;
  handle = createRegister({
    file: join(dir, 'register.db'),
    engineFile: join(dir, 'crowdsec.db'),
    readKey: 'read',
    scopedKeys: 'only-a=box-a both=box-a,box-b  none= bare =box-b',
    page: '<p>page</p>',
    now: () => clock,
  });
});
afterEach(() => {
  engine.close();
  rmSync(dir, { recursive: true, force: true });
});

const send = (key: string | null, body: string) =>
  handle(
    new Request('http://x/guard-report', {
      method: 'POST',
      body,
      headers: key === null ? {} : { Authorization: key },
    }),
  );
const read = async (path: string, key = 'read') => {
  const r = await handle(
    new Request(`http://x/register/${path}`, { headers: { Authorization: `Bearer ${key}` } }),
  );
  return { status: r.status, body: (await r.json()) as any };
};
const row = (at: number, ip: string, why = 'list', n: number | string = 1, path = '/x') =>
  `${at}\t${ip}\t${why}\t${n}\t${path}\n`;

describe('secwall register', () => {
  it('writes a block under the name of the key, with the lists the address is on', async () => {
    expect(
      (await send('key-a', `box\ton\t9\n${row(T - 5, '203.0.113.5', 'list', 3)}`)).status,
    ).toBe(204);
    const { body } = await read('blocks');
    expect(body).toEqual([
      {
        box: 'box-a',
        at: new Date((T - 5) * 1000).toISOString(),
        address: '203.0.113.5',
        reason: 'list',
        lists: 'community (http:scan), scanners',
        path: '/x',
        count: 3,
      },
    ]);
  });

  it('refuses a wrong, missing or revoked key, and what is no report', async () => {
    for (const key of [null, '', 'x', 'key-c', hash('key-a')]) {
      expect((await send(key, 'box\ton\t1\n')).status).toBe(403);
    }
    for (const body of ['', 'x', 'box\toff\t1', 'box\ton\t-1', row(T, '203.0.113.5')]) {
      expect((await send('key-a', body)).status).toBe(400);
    }
    expect((await read('blocks')).body).toEqual([]);
  });

  it('leaves out rows that are wrong, and does not trust a wrong clock', async () => {
    const bad = [
      row(T, 'nobody'),
      row(T, '192.0.2.1', 'other'),
      row(T, '192.0.2.1', 'list', 0),
      row(T, '192.0.2.1', 'list', 'x'),
      row(T, '192.0.2.1', 'list', 1.5),
      '\t\t\n',
    ].join('');
    await send(
      'key-a',
      `box\ton\t1\n${bad}${row(5, '192.0.2.2', 'attack')}${row(T, '2001:db8::1', 'ban', 1, `/${'y'.repeat(500)}`)}`,
    );
    const { body } = await read('blocks');
    expect(body.map((b: any) => b.address).sort()).toEqual(['192.0.2.2', '2001:db8::1']);
    expect(body.every((b: any) => b.at === new Date(T * 1000).toISOString())).toBe(true);
    expect(Math.max(...body.map((b: any) => b.path.length))).toBe(200);
  });

  it('counts per box and time, and names a box that never reported', async () => {
    await send('key-a', `box\ton\t9\n${row(T, '203.0.113.5', 'list', 4)}`);
    clock = T + 3 * 86_400;
    await send('key-a', `box\twatch\t10\n${row(clock, '192.0.2.4', 'attack', 2)}`);
    const { body } = await read('boxes');
    expect(body.map((b: any) => b.box)).toEqual(['box-a', 'box-b']);
    expect(body[0]).toMatchObject({
      hasKey: true,
      mode: 'watch',
      listSize: 10,
      reporting: true,
      requestsRefused: {
        today: { list: 0, attack: 2, ban: 0 },
        last7Days: { list: 4, attack: 2, ban: 0 },
      },
    });
    expect(body[1]).toMatchObject({ mode: null, lastReport: null, reporting: false });
    clock += 901;
    engine.run("delete from bouncers where name = 'box-a'");
    expect((await read('boxes')).body[0]).toMatchObject({
      box: 'box-a',
      hasKey: false,
      reporting: false,
    });
  });

  it('forgets an address after 30 days and keeps its count for a year', async () => {
    const counted = () =>
      new Database(join(dir, 'register.db'), { readonly: true })
        .query('select count(*) n from days')
        .get();
    await send('key-a', `box\ton\t9\n${row(T, '203.0.113.5')}`);
    clock = T + 31 * 86_400;
    await send('key-b', 'box\ton\t9\n');
    expect((await read('blocks?hours=9999')).body).toEqual([]);
    expect(counted()).toEqual({ n: 1 });
    clock = T + 367 * 86_400;
    await send('key-b', 'box\ton\t9\n');
    expect(counted()).toEqual({ n: 0 });
  });

  it('reads no body without a key, and no count breaks the totals', async () => {
    let asked = false;
    const body = new ReadableStream(
      {
        pull() {
          asked = true;
          throw new Error('read');
        },
      },
      { highWaterMark: 0 },
    );
    const r = await handle(
      new Request('http://x/guard-report', {
        method: 'POST',
        body,
        headers: { Authorization: 'x' },
      }),
    );
    expect([r.status, asked]).toEqual([403, false]);
    const most = Number.MAX_SAFE_INTEGER;
    for (const day of [0, 1]) {
      clock = T + day * 86_400;
      await send('key-a', `box\ton\t9\n${row(clock, '192.0.2.4', 'attack', most).repeat(700)}`);
    }
    expect((await read('boxes')).status).toBe(200);
  });

  it('filters, and refuses a reader without the read key', async () => {
    await send('key-a', `box\ton\t9\n${row(T, '203.0.113.5')}${row(T, '192.0.2.4', 'attack')}`);
    await send('key-b', `box\ton\t9\n${row(T, '192.0.2.4', 'attack')}`);
    const n = async (q: string) => (await read(`blocks?${q}`)).body.length;
    expect(await n('')).toBe(3);
    expect(await n('box=box-a')).toBe(2);
    expect(await n('address=192.0.2.4&reason=attack')).toBe(2);
    expect(await n('list=scanners')).toBe(1);
    expect(await n('limit=1')).toBe(1);
    expect((await read('blocks?hours=x')).status).toBe(400);
    for (const key of ['', 'x', 'key-a']) expect((await read('boxes', key)).status).toBe(403);
    // Not set: closed to everybody, to an empty key too.
    const closed = createRegister({
      file: ':memory:',
      engineFile: join(dir, 'crowdsec.db'),
      readKey: '',
      page: '',
    });
    const r = await closed(
      new Request('http://x/register/boxes', { headers: { Authorization: 'Bearer ' } }),
    );
    expect(r.status).toBe(403);
    expect((await closed(new Request('http://x/register/boxes'))).status).toBe(403);
  });

  it('shows a scoped key its own boxes only', async () => {
    await send('key-a', `box\ton\t9\n${row(T - 1, '203.0.113.5')}`);
    await send('key-b', `box\ton\t9\n${row(T, '192.0.2.4', 'attack')}`);
    const names = async (path: string, key: string) =>
      (await read(path, key)).body.map((b: any) => b.box).sort();
    for (const path of ['boxes', 'blocks']) {
      expect(await names(path, 'only-a')).toEqual(['box-a']);
      expect(await names(path, 'both')).toEqual(['box-a', 'box-b']);
      expect(await names(path, 'none')).toEqual([]);
      expect(await names(path, 'bare')).toEqual([]);
      expect(await names(path, 'read')).toEqual(['box-a', 'box-b']);
      for (const key of ['', 'only', 'only-a=box-a', 'box-a', '=box-b']) {
        expect((await read(path, key)).status).toBe(403);
      }
    }
    // No key at all is not the empty key in the setting.
    expect((await handle(new Request('http://x/register/boxes'))).status).toBe(403);
    // A part of a name is not the name.
    engine.query('insert into bouncers values (?, ?, 0, 0)').run('box', hash('key-box'));
    expect(await names('boxes', 'only-a')).toEqual(['box-a']);
    // No filter reaches another box, and its rows do not fill the limit.
    expect(await names('blocks?box=box-b', 'only-a')).toEqual([]);
    expect(await names('blocks?address=192.0.2.4', 'only-a')).toEqual([]);
    expect(await names('blocks?limit=1', 'only-a')).toEqual(['box-a']);
    // A box that lost its key stays hidden too.
    engine.run("delete from bouncers where name = 'box-b'");
    expect(await names('boxes', 'only-a')).toEqual(['box-a']);
    // The same key in both settings is a narrow one.
    const twice = createRegister({
      file: ':memory:',
      engineFile: join(dir, 'crowdsec.db'),
      readKey: 'read',
      scopedKeys: 'read=box-b',
      page: '',
    });
    const r = await twice(
      new Request('http://x/register/boxes', { headers: { Authorization: 'Bearer read' } }),
    );
    expect(await r.json()).toEqual([]);
  });
});
