/**
 * Make the signed country list that a server hands out to many boxes
 * (docs/policy.md, "One list for many boxes"). Run it on the one machine that
 * holds the signing key, never on that server.
 *
 *     bun run --cwd server/web country-list init US,ZA      a new key and list; every
 *                                                           list must hold these countries
 *     bun run --cwd server/web country-list show
 *     bun run --cwd server/web country-list add NL          for all boxes
 *     bun run --cwd server/web country-list remove NL
 *     bun run --cwd server/web country-list add NL brain.example.com    for one box
 *     bun run --cwd server/web country-list set default watch US,ZA,IN
 *     bun run --cwd server/web country-list set brain.example.com off
 *     bun run --cwd server/web country-list reset brain.example.com     back to the default
 *     bun run --cwd server/web country-list push user@server:/folder
 *     bun run --cwd server/web country-list check user@box ...
 *
 * `add`, `remove`, `set` and `reset` change the list here only. `push` signs it and sends it.
 * `check` asks each box, not the server, which list it has.
 */
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, createPublicKey } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isCountryCode, type CountryRule } from '@mantle/config';
import { boxKey, openCountryList, signCountryList } from '../lib/auth/country-list-file';
import { privateKeyFromPem, publicKeyLine } from '../lib/control/sign';

/** The list as we keep it: the boxes by name. */
type Draft = {
  number: number;
  always: string[];
  default: CountryRule;
  boxes: Record<string, CountryRule>;
};

const DIR = join(homedir(), '.mantle-country-list');
const KEY = join(DIR, 'key.pem');
const DRAFT = join(DIR, 'list.json');

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const codes = (value = '') => value.toUpperCase().split(',').filter(Boolean);
const NAMES = new Intl.DisplayNames('en', { type: 'region' });
const say = (r: CountryRule) => `${r.mode} ${r.countries.join(',')}`.trim();
const privateKey = () => privateKeyFromPem(readFileSync(KEY, 'utf8'));
const draft = () =>
  existsSync(DRAFT) ? (JSON.parse(readFileSync(DRAFT, 'utf8')) as Draft) : fail('Run init first.');

/** The signed file, read back as a box reads it: a list that a box would
 *  refuse is never saved or sent. */
function signed(d: Draft): string {
  for (const [name, rule] of [['default', d.default], ...Object.entries(d.boxes)] as const) {
    const missing = d.always.filter((c) => !rule.countries.includes(c));
    if (rule.mode !== 'off' && missing.length) fail(`${name}: ${missing.join(',')} must be on it.`);
  }
  const boxes = Object.fromEntries(Object.entries(d.boxes).map(([k, v]) => [boxKey(k), v]));
  const key = privateKey();
  const file = signCountryList({ number: d.number, default: d.default, boxes }, key);
  openCountryList(file, createPublicKey(key));
  return file;
}

function save(d: Draft): void {
  signed(d);
  writeFileSync(`${DRAFT}.new`, `${JSON.stringify(d, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${DRAFT}.new`, DRAFT);
}

function show(d: Draft): void {
  console.log(`List ${d.number}. Always on it: ${d.always.join(',')}`);
  console.log(`  default (all other boxes): ${say(d.default)}`);
  for (const [name, rule] of Object.entries(d.boxes)) console.log(`  ${name}: ${say(rule)}`);
  const used = new Set([d.default, ...Object.values(d.boxes)].flatMap((r) => r.countries));
  console.log([...used].map((c) => `  ${c} = ${NAMES.of(c)}`).join('\n'));
  console.log(`MANTLE_POLICY_SIGNIN_COUNTRIES_KEY=${publicKeyLine(createPublicKey(privateKey()))}`);
}

function ssh(target: string, command: string, input = '') {
  const run = spawnSync('ssh', ['-o', 'BatchMode=yes', '--', target, command], {
    input,
    encoding: 'utf8',
  });
  return { ok: run.status === 0, out: run.stdout.trim(), err: run.stderr };
}

const ruleOf = (d: Draft, name: string) => d.boxes[name] ?? d.default;

/** Give a box, or the default, a new rule (null: back to the default). */
function change(name: string, rule: CountryRule | null): void {
  const d = draft();
  if (name !== 'default' && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) {
    fail('Name default, or the hostname of a box.');
  }
  if (!rule && !d.boxes[name]) fail(`${name} has no rule of its own.`);
  const old = say(ruleOf(d, name));
  if (!rule) delete d.boxes[name];
  else if (name === 'default') d.default = rule;
  else d.boxes[name] = rule;
  d.number += 1;
  save(d);
  console.log(`${name}: ${old} -> ${say(ruleOf(d, name))}`);
  const own = Object.keys(d.boxes);
  if (name === 'default' && own.length) console.log(`Not changed (own rule): ${own.join(', ')}`);
  console.log(`List ${d.number} is saved here. No box has it before you push it.`);
}

const [command, ...args] = process.argv.slice(2);
switch (command) {
  case 'init': {
    if (existsSync(KEY)) fail(`${KEY} exists. A new key means a new line on every box.`);
    const always = codes(args[0]);
    if (!always.length || !always.every(isCountryCode)) {
      fail('Name the countries that every list must hold, such as US,ZA (GB, not UK).');
    }
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    const { privateKey: made } = generateKeyPairSync('ed25519');
    writeFileSync(KEY, made.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
    save({ number: 1, always, default: { mode: 'watch', countries: always }, boxes: {} });
    show(draft());
    console.log(`Keep a copy of ${DIR} in a safe place.`);
    break;
  }
  case 'show':
    show(draft());
    break;
  case 'add':
  case 'remove': {
    const [list, name = 'default'] = args;
    const named = codes(list);
    if (!named.length || !named.every(isCountryCode)) fail('Name the countries, such as NL,DE.');
    const old = ruleOf(draft(), name);
    const rest = old.countries.filter((c) => !named.includes(c));
    change(name, { ...old, countries: command === 'add' ? [...rest, ...named] : rest });
    break;
  }
  case 'set': {
    const [name = '', mode, list] = args;
    change(name, { mode, countries: codes(list) } as CountryRule);
    break;
  }
  case 'reset':
    change(args[0] ?? '', null);
    break;
  case 'push': {
    const [, target, folder] = /^([^:]+):(\/[\w./-]+)$/.exec(args[0] ?? '') ?? [];
    if (!target || !folder) fail('Say where: user@server:/folder');
    const d = draft();
    const sent = ssh(
      target,
      `mkdir -p ${folder} && cat > ${folder}/new && chmod 644 ${folder}/new && mv ${folder}/new ${folder}/country-list`,
      signed(d),
    );
    if (!sent.ok) fail(`Not sent: ${sent.err}`);
    console.log(`List ${d.number} is on the server. A box fetches it within ten minutes.`);
    break;
  }
  case 'check': {
    if (!args.length) fail('Name the boxes: user@box1 user@box2');
    const d = draft();
    const query = `select detail from audit_log where action = 'policy.country_list' order by created_at desc limit 1`;
    let behind = 0;
    for (const box of args) {
      const { ok, out } = ssh(
        box,
        `docker exec -i mantle_pg psql -U postgres -d postgres -At`,
        query,
      );
      // Anything else on the line (a login banner) is no answer.
      const has = out.startsWith('{')
        ? (JSON.parse(out) as CountryRule & { number: number; own: boolean })
        : null;
      const rules = has?.own ? Object.values(d.boxes) : [d.default];
      const good = has?.number === d.number && rules.some((r) => say(r) === say(has));
      if (!good) behind += 1;
      const what = has
        ? `list ${has.number}, ${has.own ? 'its own rule' : 'the default'}: ${say(has)}`
        : ok && !out
          ? 'no list yet'
          : 'no answer';
      console.log(`${good ? 'ok    ' : 'BEHIND'} ${box}: ${what}`);
    }
    if (behind) fail(`${behind} of ${args.length} do not have list ${d.number} as it is here.`);
    break;
  }
  default:
    fail('Use init, show, add, remove, set, reset, push or check. The top of this file says how.');
}
