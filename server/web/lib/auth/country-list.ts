/**
 * The country list that one server hands out to many boxes (docs/policy.md,
 * "One list for many boxes"). With MANTLE_POLICY_SIGNIN_COUNTRIES_URL and
 * _KEY set, the web server fetches the signed file at boot and every ten
 * minutes, and gives the rule for this box to @mantle/config, where the
 * sign-in check reads it.
 *
 * The server that hands it out is not trusted: a file counts only with a
 * signature of our key and a higher number than the one here. The last good
 * file is kept in the database, so a server that is away changes nothing.
 */
import type { KeyObject } from 'node:crypto';
import { countryListLines, env, setCentralCountries, type CountryRule } from '@mantle/config';
import { getServiceState, putServiceState, runAsSystem } from '@mantle/db';
import { NET_TIMEOUTS } from '@mantle/std';
import { egressFetch } from '@mantle/std/egress';
import { log } from '@mantle/tracing';
import { auditFireAndForget } from '@/lib/audit';
import { parsePublicKeyLine } from '@/lib/control/sign';
import { boxKey, openCountryList, type CountryList } from './country-list-file';

const EVERY_MS = 10 * 60_000;
const MAX_BYTES = 64 * 1024;
/** Where the last good file is kept (service_state; it is no secret). */
const KEPT = ['sign-in-country', 'list'] as const;

const listLog = log('country-list');

function ruleHere(list: CountryList): { rule: CountryRule; own: boolean } {
  const url = URL.parse((env('MANTLE_PUBLIC_URL') ?? '').trim());
  const own = url ? list.boxes[boxKey(url.hostname)] : undefined;
  return { rule: own ?? list.default, own: own !== undefined };
}

/** The number of the list in force here: 0 while there is none. */
let number = 0;

function apply(list: CountryList): { rule: CountryRule; own: boolean } {
  const { rule, own } = ruleHere(list);
  number = list.number;
  setCentralCountries(rule);
  listLog.info(
    `list ${number}, ${own ? "this box's own rule" : 'the default'}: ${rule.mode} ${rule.countries.join(',')}`,
  );
  return { rule, own };
}

/** The kept list was looked for: until then the box does not know its number,
 *  and a fetch could take an older list. */
let keptRead = false;

/** The list kept from before. One of another key does not count. */
async function readKept(key: KeyObject): Promise<void> {
  const kept = await getServiceState(...KEPT);
  keptRead = true;
  if (!kept) return;
  try {
    apply(openCountryList(kept.toString(), key));
  } catch (err) {
    listLog.error('the kept list does not count:', err);
  }
}

async function fetchNewest(url: string, key: KeyObject): Promise<void> {
  const res = await egressFetch(
    url,
    {},
    {
      timeoutMs: NET_TIMEOUTS.controlCall,
      maxBytes: MAX_BYTES,
      redirect: 'error',
    },
  );
  const file = await res.text();
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  const list = openCountryList(file, key);
  if (list.number === number) return;
  if (list.number < number) throw new Error(`it is list ${list.number}, older than ${number} here`);
  await putServiceState(...KEPT, Buffer.from(file));
  const { rule, own } = apply(list);
  auditFireAndForget({
    actorEmail: '(country list)',
    action: 'policy.country_list',
    detail: { number, ...rule, own },
  });
}

/** At boot, before the listener: the kept list counts from the first
 *  request on. Without the two lines nothing runs. */
export async function startCountryList(): Promise<void> {
  const lines = countryListLines();
  const key = lines && parsePublicKeyLine(lines.key);
  if (!lines || !key) return;
  number = 0;
  keptRead = false;
  const step = (work: () => Promise<void>) =>
    runAsSystem('boot:country-list', work).catch((err) =>
      listLog.error(`no new list, list ${number} stays:`, err),
    );
  const look = async () => {
    await step(async () => {
      if (!keptRead) await readKept(key);
      await fetchNewest(lines.url, key);
    });
    // Soon again while the database is not up yet.
    setTimeout(look, keptRead ? EVERY_MS : 10_000).unref();
  };
  await step(() => readKept(key));
  void look();
}
