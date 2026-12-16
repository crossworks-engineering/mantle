/**
 * The build identity survives the boot order of server/main.ts.
 *
 * @mantle/client-types/version reads NEXT_PUBLIC_APP_VERSION, _GIT_SHA and
 * _BUILD_TIME once, when it loads. main.ts sets them in its body, so no
 * static import of main.ts may load that module, directly or through another
 * package: a static import runs before the body, and the values freeze at
 * 0.0.0 with no SHA and no build time (box_status and /api/version showed
 * that from v0.804.20 to v0.804.23, through @mantle/config's pack-json.ts).
 *
 * The check runs the real thing: a Bun process loads every static import of
 * main.ts, then sets the version, then loads the version module.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const main = readFileSync(join(here, 'main.ts'), 'utf8');

/** Every static import of main.ts that loads a module (not `import type`). */
function staticImports(source: string): string[] {
  const found: string[] = [];
  const re = /^import\s+(?!type\s)(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gm;
  for (const m of source.matchAll(re)) found.push(m[1]!);
  return found;
}

describe('build identity', () => {
  it('finds the static imports of main.ts', () => {
    const found = staticImports(main);
    expect(found).toContain('@mantle/config');
    expect(found).toContain('./env');
    expect(found).not.toContain('node:http'); // a type import
  });

  it('no static import of main.ts loads the version module before main sets it', () => {
    const script = [
      ...staticImports(main).map((spec) => `await import(${JSON.stringify(spec)});`),
      `process.env.NEXT_PUBLIC_APP_VERSION = '9.9.9';`,
      `process.env.NEXT_PUBLIC_GIT_SHA = 'abc1234';`,
      `process.env.NEXT_PUBLIC_BUILD_TIME = '2026-01-01T00:00:00Z';`,
      `const v = await import('@mantle/client-types/version');`,
      `console.log(JSON.stringify([v.APP_VERSION, v.GIT_SHA, v.BUILD_TIME]));`,
    ].join('\n');
    const env = { ...process.env };
    delete env.NEXT_PUBLIC_APP_VERSION;
    delete env.NEXT_PUBLIC_GIT_SHA;
    delete env.NEXT_PUBLIC_BUILD_TIME;
    const run = spawnSync('bun', ['-e', script], { cwd: here, env, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.trim().split('\n').pop()!)).toEqual([
      '9.9.9',
      'abc1234',
      '2026-01-01T00:00:00Z',
    ]);
  }, 60_000);
});
