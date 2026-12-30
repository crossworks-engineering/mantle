/**
 * The secwall register: what each box refused at its front door (README.md).
 * It runs beside the list server's Caddy (compose.yml), on Bun alone, with no
 * package. Boxes write with the key that gets them the list; reading needs
 * REGISTER_READ_KEY, or a key of REGISTER_SCOPED_KEYS, which reads some boxes only.
 *
 *   POST /guard-report      a box, every 5 minutes (infra/edge-guard/report.sh)
 *   GET  /register          the status page; it asks for the read key
 *   GET  /register/boxes    each box, with its counts
 *   GET  /register/blocks   the newest blocks: ?box= &address= &reason= &list= &hours= &limit=
 *
 * Who a key belongs to and which list holds an address come from CrowdSec's own
 * database, opened read-only. The register keeps no key and cannot change a list.
 */
import { Database } from 'bun:sqlite';
import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

const REASONS = ['list', 'attack', 'ban'];
const DAY = 86_400;
const KEEP_BLOCKS = 30 * DAY;
const KEEP_COUNTS = 365 * DAY;
const KEEP_ROWS = 1_000_000; // the disk is the engine's too
const MAX_ROWS = 2000; // a box sends no more in one report (blocks.awk)

const sha512 = (s: string) => createHash('sha512').update(s).digest();
const day = (at: number) => new Date(at * 1000).toISOString().slice(0, 10);
const json = (data: unknown) => Response.json(data, { headers: { 'Cache-Control': 'no-store' } });
const refuse = (status: number, why: string) => Response.json({ error: why }, { status });

export function createRegister(opts: {
  /** The register's own database file. */
  file: string;
  /** CrowdSec's database file on the list server. */
  engineFile: string;
  /** Reads every box. Empty: no such key. */
  readKey: string;
  /** Keys that read the named boxes only: `<key>=box-a,box-b <key>=box-c`. */
  scopedKeys?: string;
  page: string;
  now?: () => number;
}) {
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const db = new Database(opts.file, { create: true, strict: true });
  db.run('pragma journal_mode = wal');
  db.run(`create table if not exists boxes (
    name text primary key, mode text not null, list_size integer not null, seen integer not null)`);
  db.run(`create table if not exists blocks (
    box text not null, at integer not null, address text not null, reason text not null,
    lists text not null, path text not null, count integer not null)`);
  db.run('create index if not exists blocks_at on blocks (at)');
  db.run('create index if not exists blocks_box on blocks (box, at)');
  db.run(`create table if not exists days (
    box text not null, day text not null, reason text not null, count integer not null,
    primary key (box, day, reason))`);

  function forget() {
    db.query('delete from blocks where at < ? or rowid <= (select max(rowid) from blocks) - ?').run(
      now() - KEEP_BLOCKS,
      KEEP_ROWS,
    );
    db.query('delete from days where day < ?').run(day(now() - KEEP_COUNTS));
  }
  forget();

  /** Opened for each use: the engine makes a new file when its data is reset. */
  function engine<T>(use: (e: Database) => T): T {
    const e = new Database(opts.engineFile, { readonly: true, strict: true });
    try {
      e.run('pragma busy_timeout = 5000');
      return use(e);
    } finally {
      e.close();
    }
  }

  async function report(req: Request): Promise<Response> {
    const key = req.headers.get('authorization') ?? '';
    // The key first: nobody without one gets a body into memory.
    const box = engine(
      (e) =>
        e
          .query<{ name: string }, [string]>(
            'select name from bouncers where api_key = ? and not revoked and not auto_created limit 1',
          )
          .get(sha512(key).toString('hex'))?.name,
    );
    if (!box) return refuse(403, 'unknown key');
    const [head = '', ...rows] = (await req.text()).split('\n').filter(Boolean);
    const [kind, mode = '', size = ''] = head.split('\t');
    return engine((e) => {
      if (kind !== 'box' || !/^(watch|on)$/.test(mode) || !/^\d{1,9}$/.test(size)) {
        return refuse(400, 'not a report');
      }
      // CrowdSec keeps the rows of a list that ended. A box can hold one for 6 hours more.
      const listsOf = e.query<{ origin: string; scenario: string }, [string, string]>(
        `select distinct origin, scenario from decisions
         where value = ? and until > ? and origin in ('CAPI', 'lists') order by origin, scenario`,
      );
      const t = now();
      const ended = new Date((t - 6 * 3600) * 1000).toISOString().replace('T', ' ');
      db.transaction(() => {
        db.query(
          `insert into boxes values (?, ?, ?, ?) on conflict (name) do update
           set mode = excluded.mode, list_size = excluded.list_size, seen = excluded.seen`,
        ).run(box, mode, Number(size), t);
        for (const row of rows.slice(0, MAX_ROWS)) {
          const [at = '', address = '', reason = '', count = '', path = ''] = row.split('\t');
          const n = Number(count);
          if (!isIP(address) || !REASONS.includes(reason) || !Number.isSafeInteger(n) || n < 1)
            continue;
          // The box's own clock, unless it is wrong.
          const when = Math.abs(Number(at) - t) < 3600 ? Number(at) : t;
          const lists =
            reason === 'list'
              ? listsOf
                  .all(address, ended)
                  .map((d) => (d.origin === 'CAPI' ? `community (${d.scenario})` : d.scenario))
                  .join(', ')
              : '';
          db.query('insert into blocks values (?, ?, ?, ?, ?, ?, ?)').run(
            box,
            when,
            address,
            reason,
            lists,
            path.slice(0, 200),
            n,
          );
          db.query(
            `insert into days values (?, ?, ?, ?) on conflict (box, day, reason) do update
             set count = count + excluded.count`,
          ).run(box, day(when), reason, n);
        }
        forget();
      })();
      return new Response(null, { status: 204 });
    });
  }

  /** Every box that has a key, and those that reported once and have none now. */
  function boxes(mine: string[] | null) {
    const t = now();
    const keys = engine((e) =>
      e
        .query<{ name: string }, []>(
          "select name from bouncers where not revoked and not auto_created and name <> 'caddy'",
        )
        .all(),
    );
    const seen = db
      .query<{ name: string; mode: string; list_size: number; seen: number }, []>(
        'select * from boxes',
      )
      .all();
    const counts = db.query<
      { reason: string; today: number; week: number; month: number },
      Record<string, string | number>
    >(
      `select reason, total(case when day = $today then count else 0 end) today,
         total(case when day > $week then count else 0 end) week, total(count) month
       from days where box = $box and day > $month group by reason`,
    );
    const names = [...new Set([...keys, ...seen].map((b) => b.name))]
      .filter((n) => !mine || mine.includes(n))
      .sort();
    return names.map((name) => {
      const b = seen.find((s) => s.name === name);
      const rows = counts.all({
        box: name,
        today: day(t),
        week: day(t - 7 * DAY),
        month: day(t - 30 * DAY),
      });
      const span = (k: 'today' | 'week' | 'month') =>
        Object.fromEntries(REASONS.map((r) => [r, rows.find((c) => c.reason === r)?.[k] ?? 0]));
      return {
        box: name,
        hasKey: keys.some((k) => k.name === name),
        mode: b?.mode ?? null,
        listSize: b?.list_size ?? null,
        lastReport: b ? new Date(b.seen * 1000).toISOString() : null,
        // A box reports every 5 minutes.
        reporting: !!b && t - b.seen < 900,
        requestsRefused: {
          today: span('today'),
          last7Days: span('week'),
          last30Days: span('month'),
        },
      };
    });
  }

  function blocks(q: URLSearchParams, mine: string[] | null) {
    const hours = Number(q.get('hours') || 24);
    const limit = Number(q.get('limit') || 200);
    if (!(hours > 0) || !(limit > 0)) return null;
    return db
      .query<{ at: number }, Record<string, string | number>>(
        `select box, at, address, reason, lists, path, count from blocks
         where at > $since ${mine ? 'and box in (select value from json_each($mine))' : ''}
           and ($box = '' or box = $box) and ($address = '' or address = $address)
           and ($reason = '' or reason = $reason) and ($list = '' or instr(lists, $list) > 0)
         order by at desc limit $limit`,
      )
      .all({
        since: now() - hours * 3600,
        ...(mine && { mine: JSON.stringify(mine) }),
        box: q.get('box') ?? '',
        address: q.get('address') ?? '',
        reason: q.get('reason') ?? '',
        list: q.get('list') ?? '',
        limit: Math.min(Math.floor(limit), 2000),
      })
      .map((r) => ({ ...r, at: new Date(r.at * 1000).toISOString() }));
  }

  const scoped = (opts.scopedKeys ?? '')
    .split(/\s+/)
    .map((entry) => entry.split('='))
    .map(([key = '', boxes = '']) => ({ key, boxes: boxes.split(',').filter(Boolean) }));

  /** The boxes this caller may read: null is every box, undefined is refused. */
  function readable(req: Request): string[] | null | undefined {
    const given = sha512((req.headers.get('authorization') ?? '').replace(/^Bearer /, ''));
    const is = (key: string) => !!key && timingSafeEqual(given, sha512(key));
    // The narrow keys first: a key that is in both settings reads its own boxes only.
    return scoped.find((s) => is(s.key))?.boxes ?? (is(opts.readKey) ? null : undefined);
  }

  return async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/guard-report') {
      return req.method === 'POST' ? report(req) : refuse(405, 'POST only');
    }
    if (req.method !== 'GET') return refuse(405, 'GET only');
    if (url.pathname === '/register') {
      return new Response(opts.page, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        },
      });
    }
    const mine = readable(req);
    if (mine === undefined) return refuse(403, 'wrong read key');
    if (url.pathname === '/register/boxes') return json(boxes(mine));
    if (url.pathname === '/register/blocks') {
      const found = blocks(url.searchParams, mine);
      return found ? json(found) : refuse(400, 'hours and limit are numbers above 0');
    }
    return refuse(404, 'no such address');
  };
}

if (import.meta.main) {
  const handle = createRegister({
    file: '/data/register.db',
    engineFile: '/crowdsec/crowdsec.db',
    readKey: process.env.REGISTER_READ_KEY ?? '',
    scopedKeys: process.env.REGISTER_SCOPED_KEYS ?? '',
    page: await Bun.file(new URL('register.html', import.meta.url)).text(),
  });
  Bun.serve({
    port: 3000,
    maxRequestBodySize: 1024 * 1024,
    fetch: handle,
    error(e) {
      console.error(e.message);
      return refuse(503, 'try again later');
    },
  });
  console.log('register: listening on port 3000');
}
