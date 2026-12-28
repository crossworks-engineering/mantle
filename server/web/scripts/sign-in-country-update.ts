/**
 * Get the newest country file for the sign-in rule
 * (lib/auth/sign-in-country.ts):
 *
 *     bun run --cwd server/web sign-in-country:update
 *
 * The image build runs it (Dockerfile, the server stage), so each release
 * carries the ranges of its day. It downloads `user-country.mmdb` of
 * sapics/ip-location-db, checks it against the checksum that project
 * publishes and against addresses whose country we know, and only then
 * writes it. On any fault it exits 1 and the file stays as it was: the image
 * keeps the one in the repo.
 */
import { createHash } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Reader, type CountryResponse } from 'mmdb-lib';

const RELEASES = 'https://github.com/sapics/ip-location-db/releases/download';
const FILE = join(import.meta.dirname, '../lib/auth/sign-in-country.mmdb');

/** Large networks that stay in their country. */
const KNOWN = {
  '8.8.8.8': 'US',
  '2001:4860:4860::8888': 'US',
  '196.25.1.1': 'ZA',
  '49.36.0.1': 'IN',
  '80.10.246.2': 'FR',
};

async function download(path: string): Promise<Buffer> {
  const res = await fetch(`${RELEASES}/${path}`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const file = await download('latest/user-country.mmdb');
const published = (await download('checksum/user-country.mmdb.sha256')).toString();
const sum = createHash('sha256').update(file).digest('hex');
if (published.trim().split(/\s+/)[0] !== sum) {
  throw new Error('The country file does not match its published checksum.');
}
const reader = new Reader<CountryResponse & { country_code?: string }>(file);
for (const [ip, country] of Object.entries(KNOWN)) {
  const read = reader.get(ip)?.country_code;
  if (read !== country) throw new Error(`The country file says ${read} for ${ip}, not ${country}.`);
}
// Whole or not at all: a stopped or failed write leaves the old file.
writeFileSync(`${FILE}.new`, file);
renameSync(`${FILE}.new`, FILE);
console.log(`Country file: ${file.length} bytes, sha256 ${sum}.`);
