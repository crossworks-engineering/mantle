import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

/**
 * Minimal vitest setup. Each package can ship `*.test.ts` files anywhere
 * under its `src/` directory and they'll be picked up. No jsdom — we
 * test pure logic only for now; UI behaviour goes through `pnpm build`
 * + manual smoke for the time being.
 */
export default defineConfig({
  resolve: {
    // server/web imports its own modules as `@/lib/...` (tsconfig paths).
    // Tests that build the real app (server/web/server/auth-sweep.test.ts)
    // need the same mapping here. A regex, so `@mantle/*` packages are
    // untouched.
    alias: [
      {
        find: /^@\/(.*)$/,
        replacement: fileURLToPath(new URL('./server/web/$1', import.meta.url)),
      },
    ],
  },
  test: {
    include: ['packages/**/src/**/*.test.ts', 'server/**/*.test.ts', 'eslint-rules/**/*.test.ts'],
    // The A8 matrix runs on its own (vitest.matrix.config.ts, `pnpm test:matrix`),
    // and so do the files that change what the whole cluster shares
    // (vitest.serial.config.ts, `pnpm test:serial`).
    exclude: [...configDefaults.exclude, '**/*.matrix.test.ts', '**/*.serial.db.test.ts'],
    environment: 'node',
    // vitest's own reporters as they are (its choice for a terminal, an
    // agent session and GitHub Actions), then one line that says how many
    // test files ran no test (vitest.skipped-reporter.ts): with no database
    // about 500 files skip, and a green run must say so.
    reporters: [...configDefaults.reporters, './vitest.skipped-reporter.ts'],
    // Writes the route manifest the security sweeps need (vitest.global-setup.ts).
    globalSetup: ['./vitest.global-setup.ts'],
    // Fails a test on any actor miss: the suite runs
    // the actor check in warn and proves zero misses.
    setupFiles: ['./vitest.setup.ts'],
    env: { MANTLE_ACTOR_CHECK: 'warn' },
    globals: false,
    // The 5s default assumes a test only times its own logic. Several tests
    // import modules INSIDE the test body — sometimes because the module reads
    // env that a `beforeAll` has to set first — so module resolution and the
    // esbuild transform are billed against this budget too. On a many-core box
    // vitest runs ~one worker per core, all transforming at once (this suite
    // reports ~250s of aggregate import time), and a `require('mathjs')` that
    // costs 411ms idle can pass 5s when the machine is genuinely busy. That
    // failed the pre-push gate on a green tree, which is the expensive kind of
    // false alarm: it teaches people to retry rather than to read.
    testTimeout: 15_000,
    // A DB suite's afterAll ends its pools and drops its scratch database;
    // with six test lanes busy on the workstation that passed the 10 s
    // default four times in one round (every test green, the hook red), so
    // hooks take 60 s, as the suites that set their own already did.
    hookTimeout: 60_000,
    // Workspace packages export raw TS — vitest's esbuild handles them.
    server: { deps: { inline: [/^@mantle\//] } },
  },
});
