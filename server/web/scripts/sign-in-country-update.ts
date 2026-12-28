/**
 * Get a new country file for the sign-in rule (lib/auth/sign-in-country.ts):
 *
 *     bun run --cwd server/web sign-in-country:update
 *
 * Downloads the newest `user-country.mmdb` of sapics/ip-location-db, checks
 * it against the checksum that project publishes and writes it over the one
 * in the repo. Then run sign-in-country.test.ts and commit the file.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { SIGN_IN_COUNTRY_FILE } from '../lib/auth/sign-in-country';

const RELEASES = 'https://github.com/sapics/ip-location-db/releases/download';

async function download(path: string): Promise<Uint8Array> {
  const res = await fetch(`${RELEASES}/${path}`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

const file = await download('latest/user-country.mmdb');
const published = new TextDecoder().decode(await download('checksum/user-country.mmdb.sha256'));
const sum = createHash('sha256').update(file).digest('hex');
if (published.trim().split(/\s+/)[0] !== sum) {
  throw new Error('The file does not match its published checksum. Nothing was written.');
}
writeFileSync(SIGN_IN_COUNTRY_FILE, file);
console.log(`Wrote ${file.length} bytes, sha256 ${sum}.`);
process.exit(0);
