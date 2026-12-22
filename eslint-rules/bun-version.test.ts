import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');

describe('the Bun version', () => {
  // `packageManager` names Bun so that an old `pnpm <script>` stops with "This
  // project is configured to use bun". Without it pnpm installs its own tree
  // over Bun's first.
  it('package.json names the Bun of .bun-version', () => {
    const wanted = readFileSync(join(ROOT, '.bun-version'), 'utf8').trim();
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      packageManager?: string;
    };
    expect(pkg.packageManager).toBe(`bun@${wanted}`);
  });

  it('the image holds the Bun of .bun-version', () => {
    const wanted = readFileSync(join(ROOT, '.bun-version'), 'utf8').trim();
    const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');
    for (const zip of ['bun-linux-x64-baseline.zip', 'bun-linux-aarch64.zip']) {
      expect(dockerfile).toContain(`/bun-v${wanted}/${zip}`);
    }
  });
});
