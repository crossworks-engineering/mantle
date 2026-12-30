/** The command that makes the signed country list, run as a person runs it.
 *  `ssh` is a stand-in that runs the command on this machine. */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boxKey, openCountryList } from '../lib/auth/country-list-file';
import { parsePublicKeyLine } from '../lib/control/sign';

let dir: string;
const shell = (name: string, body: string) => {
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
};
function run(...args: string[]): { code: number; out: string } {
  const r = spawnSync(
    process.execPath,
    ['--no-env-file', join(import.meta.dirname, 'country-list.ts'), ...args],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        HOME: dir,
      },
    },
  );
  return { code: r.status ?? -1, out: r.stdout + r.stderr };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'country-list-'));
  shell('ssh', 'for last; do :; done; exec sh -c "$last"');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the country-list command', () => {
  it('makes a key once, changes the list, and sends what a box accepts', () => {
    expect(run('show').code).toBe(1);
    expect(run('init', 'US,UK').code).toBe(1);
    const made = run('init', 'us,za');
    expect(made.code).toBe(0);
    const line = /_KEY=(\S+)/.exec(made.out)![1]!;
    expect(run('init', 'US').code).toBe(1);

    expect(run('set', 'default', 'watch', 'US,ZA,IN').out).toContain(
      'default: watch US,ZA -> watch US,ZA,IN',
    );
    expect(run('set', 'brain.example.com', 'on', 'US,ZA').code).toBe(0);
    expect(run('set', 'gone.example.com', 'off').code).toBe(0);
    expect(run('reset', 'gone.example.com').code).toBe(0);

    const target = join(dir, 'server');
    expect(run('push', `user@server:${target}`).code).toBe(0);
    const file = readFileSync(join(target, 'country-list'), 'utf8');
    expect(file).not.toContain('brain.example.com');
    expect(openCountryList(file, parsePublicKeyLine(line)!)).toEqual({
      number: 5,
      default: { mode: 'watch', countries: ['US', 'ZA', 'IN'] },
      boxes: { [boxKey('brain.example.com')]: { mode: 'on', countries: ['US', 'ZA'] } },
    });
    expect(existsSync(join(target, 'new'))).toBe(false);
  });

  it.each([
    [['set', 'default', 'on', 'US,IN'], /ZA must be on it/],
    [['set', 'default', 'on'], /US,ZA must be on it/],
    [['set', 'default', 'block', 'US,ZA'], /mode/],
    [['set', 'default', 'on', 'US,ZA,UK'], /country code/],
    [['set', 'https://brain.example.com', 'on', 'US,ZA'], /hostname/],
    [['set', 'brain.example.com.', 'on', 'US,ZA'], /hostname/],
    [['check'], /Name the boxes/],
    [['reset', 'default'], /no rule of its own/],
    [['remove', 'ZA'], /ZA must be on it/],
    [['add', 'UK'], /Name the countries/],
    [['add'], /Name the countries/],
    [['push', 'server:/tmp/a;reboot'], /Say where/],
  ])('refuses %j and changes nothing', (args, why) => {
    const before = run('show').out;
    const r = run(...args);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(why);
    expect(run('show').out).toBe(before);
  });

  it.each([
    [{ number: 5, mode: 'watch', countries: ['US', 'ZA', 'IN'], own: false }, 0, 'ok     user@box'],
    [{ number: 5, mode: 'on', countries: ['US', 'ZA'], own: true }, 0, 'its own rule: on US,ZA'],
    [{ number: 4, mode: 'watch', countries: ['US', 'ZA', 'IN'], own: false }, 1, 'BEHIND user@box'],
    // The same number and another list: made from an old copy of the folder.
    [{ number: 5, mode: 'on', countries: ['US'], own: false }, 1, 'BEHIND user@box'],
  ])('check tells a box that has the list from one that has not (%#)', (row, code, words) => {
    shell('docker', `echo '${JSON.stringify(row)}'`);
    const r = run('check', 'user@box');
    expect(r.code).toBe(code);
    expect(r.out).toContain(words);
  });

  it('check says so when a box has no list or does not answer', () => {
    shell('docker', 'exit 0');
    expect(run('check', 'user@box').out).toMatch(/no list yet/);
    for (const other of ['exit 1', 'echo Welcome']) {
      shell('docker', other);
      expect(run('check', 'user@box').out).toMatch(/no answer/);
    }
  });

  it('adds and removes one country, for all boxes or for one', () => {
    const all = run('add', 'nl');
    expect(all.out).toContain('default: watch US,ZA,IN -> watch US,ZA,IN,NL');
    expect(all.out).toContain('Not changed (own rule): brain.example.com');
    expect(run('show').out).toContain('NL = Netherlands');
    expect(run('remove', 'NL').out).toContain('-> watch US,ZA,IN\n');
    // A box with no rule of its own starts from the default.
    expect(run('add', 'DE', 'other.example.com').out).toContain(
      'other.example.com: watch US,ZA,IN -> watch US,ZA,IN,DE',
    );
    expect(run('remove', 'DE', 'other.example.com').code).toBe(0);
    expect(run('reset', 'other.example.com').code).toBe(0);
  });
});
