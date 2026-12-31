/**
 * Secwall on the Control Center (docs/control-center.md, "Secwall"): what the
 * edge guard of each box refused, read from the company's own secwall server
 * (infra/secwall). One module for the route (GET /api/fleet/secwall) and the
 * tool (control_secwall).
 *
 * The address and the read key are one entry of this brain's key vault, named
 * `secwall`: the key is its value and the address its one target. The key
 * goes to that address alone and is never answered. Over MCP the vault takes a
 * new address only with the key sent again. Nothing is stored here: each read asks secwall.
 */
import { getApiKeyById, listApiKeys } from '@mantle/api-keys';
import { env } from '@mantle/config';
import { checkBoxUrl, listControlBoxes } from '@mantle/db/ee/control-center';
import { NET_TIMEOUTS } from '@mantle/std';
import { egressFetch } from '@mantle/std/egress';
import { z } from 'zod';

/** The vault entry's name. */
export const SECWALL_KEY = 'secwall';
/** The most blocks secwall answers in one read. */
export const SECWALL_MAX_BLOCKS = 2000;
/** How far back it keeps them: 30 days. */
export const SECWALL_MAX_HOURS = 720;
export const SECWALL_REASONS = ['list', 'attack', 'ban'] as const;

/** Secwall's text is shown and read by agents: a long one is cut. */
const text = (max: number) => z.string().transform((s) => s.slice(0, max));
// Not `.int()`: that refuses a sum past the safe integers, so one box that
// reports a huge count would take the whole answer down.
const count = z.number().min(0);
const Counts = z.object({ list: count, attack: count, ban: count });
const Boxes = z.array(
  z.object({
    box: text(200),
    mode: z.enum(['on', 'watch']).nullable(),
    listSize: count.nullable(),
    lastReport: text(40).nullable(),
    reporting: z.boolean(),
    requestsRefused: z.object({ today: Counts, last7Days: Counts, last30Days: Counts }),
  }),
);
const Blocks = z.array(
  z.object({
    box: text(200),
    at: text(40),
    address: text(60),
    reason: z.enum(SECWALL_REASONS),
    lists: text(500),
    path: text(200),
    count,
  }),
);

export type SecwallBox = Omit<z.infer<typeof Boxes>[number], 'box'>;
export type SecwallBlock = z.infer<typeof Blocks>[number];

/** Why there is nothing to show: `address` (the vault entry has no single
 *  https address), `key` (secwall refused the key), `unreachable`, or `reply`
 *  (the answer is not a secwall register's). */
export type SecwallProblem = 'address' | 'key' | 'unreachable' | 'reply';

export type FleetSecwallRow = {
  /** The box in this Control Center (`self`: its own), or null: secwall
   *  knows a box that is not linked here. */
  boxId: string | null;
  name: string;
  /** The box's name on secwall, or null: secwall knows no box by its label
   *  or its host name. */
  secwallName: string | null;
  secwall: SecwallBox | null;
};

export type FleetSecwall = {
  /** Null: not set up. */
  address: string | null;
  /** The vault entry, to change or remove it. */
  keyId: string | null;
  problem: SecwallProblem | null;
  boxes: FleetSecwallRow[];
  /** Newest first. */
  blocks: SecwallBlock[];
};

export type SecwallAsk = {
  hours: number;
  limit: number;
  /** A box by its secwall name. */
  box?: string;
  address?: string;
  reason?: string;
};

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

type CcBox = { id: string; url: string; label: string | null };

/**
 * Which box of this Control Center each secwall name is (pure): by its label,
 * else its host name, else the first part of the host name, in any case and
 * with any mark between the words. This Control Center's own box has no label
 * to set, so the first word of its host name counts too (`hub` for
 * hub-mantle.example.com). A name that fits two boxes fits none.
 */
export function matchSecwallNames(
  names: readonly string[],
  boxes: readonly CcBox[],
): Map<string, string> {
  const out = new Map<string, string>();
  const host = (b: CcBox) => new URL(b.url).hostname;
  const ways = [
    (b: CcBox) => b.label ?? '',
    host,
    (b: CcBox) => host(b).split('.')[0]!,
    (b: CcBox) => (b.id === 'self' ? host(b).split(/[.-]/)[0]! : ''),
  ];
  for (const called of ways) {
    for (const name of names) {
      if (out.has(name) || slug(name) === '') continue;
      const fits = boxes.filter((b) => slug(called(b)) === slug(name));
      const taken = [...out.values()];
      if (fits.length === 1 && !taken.includes(fits[0]!.id)) out.set(name, fits[0]!.id);
    }
  }
  return out;
}

/** Every box of this Control Center, its own first. */
async function ccBoxes(): Promise<CcBox[]> {
  const own = checkBoxUrl(env('MANTLE_PUBLIC_URL') ?? '');
  const linked = await listControlBoxes();
  return [
    ...(own.ok ? [{ id: 'self', url: own.value, label: null }] : []),
    ...linked.map(({ id, url, label }) => ({ id, url, label })),
  ];
}

class SecwallFailed extends Error {
  constructor(readonly problem: SecwallProblem) {
    super(problem);
  }
}

async function ask<T>(url: URL, key: string, shape: z.ZodType<T>): Promise<T> {
  let res: Response;
  let body: string;
  try {
    // An Admin typed the address: a private one may be the company's secwall
    // (as a box may be, lib/ee/control/run.ts callBox).
    res = await egressFetch(
      url,
      { headers: { authorization: `Bearer ${key}` } },
      {
        timeoutMs: NET_TIMEOUTS.controlCall,
        maxBytes: 4 * 1024 * 1024,
        redirect: 'error',
        allowLan: true,
      },
    );
    body = await res.text();
  } catch {
    throw new SecwallFailed('unreachable');
  }
  if (res.status === 401 || res.status === 403) throw new SecwallFailed('key');
  if (res.status >= 500) throw new SecwallFailed('unreachable');
  try {
    return shape.parse(JSON.parse(body));
  } catch {
    throw new SecwallFailed('reply');
  }
}

export async function readFleetSecwall(ownerId: string, q: SecwallAsk): Promise<FleetSecwall> {
  const entry = (await listApiKeys(ownerId)).find(
    (k) => k.name === SECWALL_KEY && k.kind === 'token',
  );
  const none = { boxes: [], blocks: [] };
  if (!entry) return { address: null, keyId: null, problem: null, ...none };
  const at = checkBoxUrl(entry.target.length === 1 ? entry.target[0]! : '');
  if (!at.ok) return { address: null, keyId: entry.id, problem: 'address', ...none };
  const set = { address: at.value, keyId: entry.id };
  const key = (await getApiKeyById(entry.id))?.apiKey ?? '';
  const blocksUrl = new URL('/register/blocks', at.value);
  for (const [k, v] of Object.entries(q)) {
    if (v !== undefined) blocksUrl.searchParams.set(k, String(v));
  }
  try {
    const [known, blocks, cc] = await Promise.all([
      ask(new URL('/register/boxes', at.value), key, Boxes),
      ask(blocksUrl, key, Blocks),
      ccBoxes(),
    ]);
    const idOf = matchSecwallNames(
      known.map((b) => b.box),
      cc,
    );
    const rows: FleetSecwallRow[] = known.map(({ box, ...secwall }) => {
      const mine = cc.find((b) => b.id === idOf.get(box));
      return {
        boxId: mine?.id ?? null,
        name: mine ? (mine.label ?? new URL(mine.url).hostname) : box,
        secwallName: box,
        secwall,
      };
    });
    const missing = cc.filter((b) => !rows.some((r) => r.boxId === b.id));
    return {
      ...set,
      problem: null,
      boxes: [
        ...rows,
        ...missing.map((b) => ({
          boxId: b.id,
          name: b.label ?? new URL(b.url).hostname,
          secwallName: null,
          secwall: null,
        })),
      ],
      blocks,
    };
  } catch (err) {
    if (!(err instanceof SecwallFailed)) throw err;
    return { ...set, problem: err.problem, ...none };
  }
}
