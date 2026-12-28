/**
 * The countries a person may sign in from: the box policy
 * MANTLE_POLICY_SIGNIN_COUNTRIES (docs/policy.md, "Sign-in countries").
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
import { signInCountries } from '@mantle/config';
import { NextResponse } from '@/server/http-compat';
import { auditFireAndForget, requestMetaFrom } from '@/lib/audit';
import { clientIp, clientIpKey } from '@/lib/rate-limit';

/** What the file holds of an address. */
type CountryRow = CountryResponse & { country_code?: string };

const SIGN_IN_COUNTRY_FILE = join(import.meta.dirname, 'sign-in-country.mmdb');

/** What a refused person reads. */
export const SIGN_IN_COUNTRY_MESSAGE =
  'Sign-in is not allowed from your country on this box. If you use a VPN, switch it off and try again, or ask your Admin.';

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
  return reader.get(ip)?.country_code ?? null;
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
 * list says who may come in. A browser that navigates here (a GET of company
 * sign-in) reads the sentence, every other client a JSON body.
 */
export function signInCountryRefusal(req: Request): Response | null {
  const allowed = signInCountries();
  if (!allowed) return null;
  const country = addressCountry(clientIp(req));
  if (country === 'local' || (country && allowed.includes(country))) return null;
  if (auditRowDue(clientIpKey(req))) {
    auditFireAndForget({
      actorEmail: '(sign-in country)',
      action: 'auth.login_refused',
      method: req.method,
      path: new URL(req.url).pathname,
      detail: { reason: 'country', country },
      ...requestMetaFrom(req),
    });
  }
  return req.method === 'GET'
    ? new Response(SIGN_IN_COUNTRY_MESSAGE, {
        status: 403,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    : NextResponse.json(
        { error: SIGN_IN_COUNTRY_MESSAGE, code: 'policy_signin_country' },
        { status: 403 },
      );
}
