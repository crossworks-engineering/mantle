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
    const made = run('init', 'us,za');
    expect(made.code).toBe(0);
    const line = /_KEY=(\S+)/.exec(made.out)![1]!;
    expect(run('init', 'US').code).toBe(1);

    expect(run('set', 'default', 'watch', 'US,ZA,IN').out).toContain(
      'default: watch US,ZA -> watch US,ZA,IN',
    );
    expect(run('set', 'brain.example.com', 'on', 'US,ZA').code).toBe(0);
    expect(run('set', 'gone.example.com', 'off').code).toBe(0);
    expect(run('remove', 'gone.example.com').code).toBe(0);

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
    [['remove', 'default'], /no rule of its own/],
    [['push', 'server:/tmp/a;reboot'], /Say where/],
  ])('refuses %j and changes nothing', (args, why) => {
    const before = run('show').out;
    const r = run(...args);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(why);
    expect(run('show').out).toBe(before);
  });

  it('check names the boxes that are behind', () => {
    shell('docker', `echo '5|watch|["US", "ZA", "IN"]'`);
    expect(run('check', 'user@box')).toMatchObject({ code: 0 });
    shell('docker', `echo '4|watch|["US", "ZA"]'`);
    const behind = run('check', 'user@box');
    expect(behind.code).toBe(1);
    expect(behind.out).toMatch(/BEHIND user@box: 4/);
  });
});
