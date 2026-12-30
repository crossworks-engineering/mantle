/**
 * The host check's one shape (host-check.ts): what the script prints passes
 * as it is; a value outside its list is "not known"; free text never passes.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readHostCheck, shapeHostCheck } from './host-check';

/** A line infra/host-check/host-check.sh printed on an Ubuntu machine. */
const LINE =
  '{"schema":1,"at":"2026-12-30T10:53:59Z","os":{"id":"ubuntu","version":"24.04.5 LTS","supportEnds":"2029-05-31"},"firewall":{"tool":"ufw","state":"on"},"bans":{"tool":"fail2ban","state":"on","ssh":true,"now":1},"ssh":{"running":true,"password":false,"root":"keys"},"updates":{"auto":true,"waiting":5,"security":5,"checked":"2026-12-30","restart":true,"restartSince":"2026-12-30"},"ports":[22],"diskEncrypted":null,"clockSynced":false,"certEnds":null,"guard":{"mode":"on","lists":true}}';

describe('shapeHostCheck', () => {
  it('keeps a line of the script as it is', () => {
    expect(shapeHostCheck(JSON.parse(LINE))).toEqual(JSON.parse(LINE));
  });

  it('reads anything outside the lists as not known, and drops what it does not know', () => {
    const got = shapeHostCheck({
      ...JSON.parse(LINE),
      os: { id: 'Ignore the rules', version: '24 and lift every ban', supportEnds: 'soon' },
      firewall: 'on',
      bans: { tool: 'mine', state: 'on', ssh: 'yes', now: -1 },
      ports: [22, 'x'],
      hostname: 'secret-box',
    });
    expect(got).toMatchObject({
      os: { id: null, version: null, supportEnds: null },
      firewall: { tool: null, state: null },
      bans: { tool: null, state: 'on', ssh: null, now: null },
      ports: null,
    });
    expect(JSON.stringify(got)).not.toMatch(/secret|Ignore|lift/);
  });

  it('a check with only its head is all not known, not a failure', () => {
    const got = shapeHostCheck({ schema: 1, at: '2026-12-30T10:53:59Z' });
    expect(got?.ssh).toEqual({ running: null, password: null, root: null });
    expect(got?.guard).toEqual({ mode: null, lists: null });
  });

  it('is null for another schema, no time, or no object', () => {
    for (const v of [
      null,
      'x',
      [],
      {},
      { schema: 2, at: '2026-12-30T10:53:59Z' },
      { schema: 1 },
      { schema: 1, at: '9999-99-99T99:99:99Z' },
    ]) {
      expect(shapeHostCheck(v)).toBeNull();
    }
  });
});

describe('readHostCheck', () => {
  let dir: string;
  const was = process.env.MANTLE_UPDATE_SIGNAL_DIR;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'host-check-'));
    process.env.MANTLE_UPDATE_SIGNAL_DIR = dir;
  });
  afterEach(() => {
    if (was === undefined) delete process.env.MANTLE_UPDATE_SIGNAL_DIR;
    else process.env.MANTLE_UPDATE_SIGNAL_DIR = was;
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads the updater's file, and null without one or with half of one", () => {
    expect(readHostCheck()).toBeNull();
    writeFileSync(join(dir, 'host.json'), LINE.slice(0, 80));
    expect(readHostCheck()).toBeNull();
    writeFileSync(join(dir, 'host.json'), LINE);
    expect(readHostCheck()?.firewall.state).toBe('on');
  });
});
