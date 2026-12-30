/**
 * The signed country list (docs/policy.md, "One list for many boxes"): its
 * form, its signature, and the rule it holds for one box. No database and no
 * network: the command that makes the file (scripts/country-list.ts) and the
 * box that reads it (./country-list.ts) share this.
 */
import { createHash, sign, verify, type KeyObject } from 'node:crypto';
import { isCountryCode, type CountryRule } from '@mantle/config';

export type CountryList = {
  /** One higher with each change. A box never goes back to a lower one. */
  number: number;
  /** The rule of a box that has none of its own. */
  default: CountryRule;
  /** The boxes with a rule of their own, by boxKey. */
  boxes: Record<string, CountryRule>;
};

/** Signed with the text: a signature made for something else never counts. */
const SIGNED_HEAD = 'mantle-country-list-v1\n';

/** A box's name in the file. A hash, so the file does not list the names of
 *  the boxes to whoever fetches it. */
export function boxKey(hostname: string): string {
  return createHash('sha256').update(hostname.toLowerCase()).digest('hex');
}

/** The file: the list as text, and the signature of that text. */
export function signCountryList(list: CountryList, key: KeyObject): string {
  const text = JSON.stringify(list);
  const signature = sign(null, Buffer.from(SIGNED_HEAD + text), key).toString('base64');
  return JSON.stringify({ list: text, signature });
}

function readRule(value: unknown): CountryRule {
  const { mode, countries } = value as CountryRule;
  if (!['off', 'watch', 'on'].includes(mode)) throw new Error('a mode is not off, watch or on');
  if (!Array.isArray(countries) || !countries.every((c) => isCountryCode(c))) {
    throw new Error('a country code is not known here');
  }
  if (mode !== 'off' && !countries.length) throw new Error('a rule names no country');
  return { mode, countries };
}

/** The list in a file, or an error that says why it does not count. The
 *  signature comes first: nothing else is read before it. */
export function openCountryList(file: string, key: KeyObject): CountryList {
  const { list, signature } = JSON.parse(file) as { list: unknown; signature: unknown };
  if (
    typeof list !== 'string' ||
    typeof signature !== 'string' ||
    !verify(null, Buffer.from(SIGNED_HEAD + list), key, Buffer.from(signature, 'base64'))
  ) {
    throw new Error('it is not signed with the key of this box');
  }
  const read = JSON.parse(list) as CountryList;
  if (!Number.isSafeInteger(read.number) || read.number < 1) throw new Error('it has no number');
  return {
    number: read.number,
    default: readRule(read.default),
    boxes: Object.fromEntries(Object.entries(read.boxes).map(([k, v]) => [k, readRule(v)])),
  };
}
