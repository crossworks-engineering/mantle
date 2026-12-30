/**
 * The countries a person may sign in from: the box policy
 * MANTLE_POLICY_SIGNIN_COUNTRIES (docs/policy.md, "Sign-in countries"), and
 * MANTLE_POLICY_SIGNIN_COUNTRIES_WATCH, the same list on trial.
 *
 * The gate asks it once per request, on the rows that begin a session (a
 * route file's `limits.signIn`), after the row's rate limits. With no rule
 * it reads nothing. A session that is already there is not asked, nor is a
 * connector, an API key, a share link or a linked box.
 *
 * The country comes from a file beside this one: no address leaves the box.
 * `sign-in-country.mmdb` is `user-country.mmdb` of sapics/ip-location-db
 * (public domain, PDDL 1.0). The image build replaces it with the newest
 * (`scripts/sign-in-country-update.ts`); the one in the repo is the fallback.
 */
import { readFileSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { join } from 'node:path';
import { Reader, type CountryResponse } from 'mmdb-lib';
import { signInCountries, signInCountriesWatch } from '@mantle/config';
import { log } from '@mantle/tracing';
import { NextResponse } from '@/server/http-compat';
import { escapeHtml } from '@/server/pages/template';
import { auditFireAndForget, requestMetaFrom } from '@/lib/audit';
import { clientIp, clientIpKey } from '@/lib/rate-limit';

const countryLog = log('sign-in-country');

/** What the file holds of an address. */
type CountryRow = CountryResponse & { country_code?: string };

const SIGN_IN_COUNTRY_FILE = join(import.meta.dirname, 'sign-in-country.mmdb');

const COUNTRY_NAMES = new Intl.DisplayNames(['en'], { type: 'region' });

/** What a refused person reads: the country their address is in, and that it
 *  is blocked. */
function blockedMessage(country: string | null): string {
  const where = country
    ? `The country of your IP address is ${COUNTRY_NAMES.of(country)}. Sign-in from this country is blocked.`
    : 'The country of your IP address is not known, so sign-in from it is blocked.';
  return `${where} If you use a VPN, switch it off and try again, or ask your Admin.`;
}

/** The same words as a page, for a browser that navigates to company sign-in. */
function blockedPage(message: string): Response {
  return new Response(
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Sign-in blocked</title>
<style>
  body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#111;color:#eee;display:flex;min-height:100vh;align-items:center;justify-content:center}
  main{max-width:28rem;padding:24px}h1{font-size:1.4rem;margin:0 0 .5rem}p{margin:.5rem 0;color:#bbb}
</style></head>
<body><main><h1>Sign-in blocked</h1><p>${escapeHtml(message)}</p></main></body></html>
`,
    {
      status: 403,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      },
    },
  );
}

/** Addresses that are in no country: this host, a private network, a VPN
 *  such as Tailscale. A proxy in front that the box does not know hides
 *  every caller behind one (docs/policy.md, "Behind a gateway"). */
const LOCAL = new BlockList();
for (const [net, bits] of [
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const) {
  LOCAL.addSubnet(net, bits, 'ipv4');
}
LOCAL.addAddress('::1', 'ipv6');
LOCAL.addSubnet('fc00::', 7, 'ipv6');
LOCAL.addSubnet('fe80::', 10, 'ipv6');

let reader: Reader<CountryRow> | null = null;

/**
 * The country of an address (`ZA`), 'local' for one in no country, or null
 * when the file does not know it. No address at all ('unknown': a call that
 * did not come through the proxy) is local too.
 */
export function addressCountry(address: string): string | null {
  const ip = address.replace(/^::ffff:(?=\d+\.)/i, '');
  const family = isIP(ip);
  if (!family) return address === 'unknown' ? 'local' : null;
  if (LOCAL.check(ip, family === 4 ? 'ipv4' : 'ipv6')) return 'local';
  reader ??= new Reader<CountryRow>(readFileSync(SIGN_IN_COUNTRY_FILE));
  const code = reader.get(ip)?.country_code;
  return code && /^[A-Z]{2}$/.test(code) ? code : null;
}

/** At most one audit row a minute per address: anyone can be refused, as
 *  often as the row's limit lets them ask. */
const AUDIT_EVERY_MS = 60_000;
const lastRow = new Map<string, number>();

function auditRowDue(address: string): boolean {
  const now = Date.now();
  if (now - (lastRow.get(address) ?? 0) < AUDIT_EVERY_MS) return false;
  if (lastRow.size >= 10_000) lastRow.clear();
  lastRow.set(address, now);
  return true;
}

/**
 * The refusal of a sign-in from a country that is not on the box's list, or
 * null when it may go on. An address the file does not know is refused: the
 * list says who may come in. A list on trial (the WATCH setting) only writes
 * down who it would refuse. A browser that navigates here (a GET of company
 * sign-in) gets a page, every other client a JSON body.
 */
export function signInCountryRefusal(req: Request): Response | null {
  const allowed = signInCountries();
  const onTrial = signInCountriesWatch();
  if (!allowed && !onTrial) return null;
  let country: string | null;
  try {
    country = addressCountry(clientIp(req));
  } catch (err) {
    // The file cannot be read. A list on trial stops nobody for that.
    if (allowed) throw err;
    countryLog.error('the country file cannot be read:', err);
    return null;
  }
  if (country === 'local') return null;
  const leavesOut = (list: readonly string[] | null) =>
    list !== null && !(country && list.includes(country));
  const refused = leavesOut(allowed);
  if (!refused && !leavesOut(onTrial)) return null;
  if (auditRowDue(clientIpKey(req))) {
    auditFireAndForget({
      actorEmail: '(sign-in country)',
      action: refused ? 'auth.login_refused' : 'auth.login_country_watch',
      method: req.method,
      path: new URL(req.url).pathname,
      detail: { reason: 'country', country },
      ...requestMetaFrom(req),
    });
  }
  if (!refused) return null;
  const error = blockedMessage(country);
  return req.method === 'GET'
    ? blockedPage(error)
    : NextResponse.json({ error, code: 'policy_signin_country' }, { status: 403 });
}
