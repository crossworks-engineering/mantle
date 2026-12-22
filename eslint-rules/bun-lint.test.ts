import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import config from '../eslint.config.mjs';

/**
 * The gate runs our own rules in `bun lint`; the other tests here run them in
 * ESLint's RuleTester. This one plants a line for each rule and lints it as the
 * gate does, so a rule that a new Bun no longer runs turns this red.
 */
const ROOT = join(import.meta.dirname, '..');

/** Path of a planted file (it need not exist) > rule > a line the rule refuses. */
const PLANTED: Record<string, Record<string, string>> = {
  'packages/content/src/planted.ts': {
    'mantle-acl/no-raw-acl-columns': 'use(n.read_ws);',
    'mantle-actor/actor-setters-in-db-only': "q('select mantle_operator_actor($1)');",
    'mantle-app-broker/no-hand-export-sync': 'scheduleAppTableExportSync(o, a);',
    'mantle-db/system-db-allowlist': "import { systemDb } from '@mantle/db';",
    'mantle-egress/no-bare-fetch': "await fetch('https://example.com');",
    'mantle-env/handParse': "use(Number(env('X')));",
    'mantle-env/isEnabledDef': 'export function isFooEnabled() { return true; }',
    'mantle-env/prefDefault': 'use(prefs.shareNeat !== false);',
    'mantle-env/rawRead': 'use(process.env.X);',
    'mantle-heads/heads-writers': 'tx.unsafe(q, params);',
    'mantle-http/backoffLoop': 'for (let attempt = 0; ; attempt++) { await sleep(10); }',
    'mantle-http/handAbortTimer': 'setTimeout(() => ctrl.abort(), 10);',
    'mantle-http/inlineTimeout': 'use({ signal: AbortSignal.timeout(5000) });',
    'mantle-http/retryAfterRead': "use(res.headers.get('Retry-After'));",
    'mantle-http/withTimeoutCopy': 'function withTimeout(p, ms) { return p; }',
    'mantle-kinds/no-hand-kind-lists': "use(['page', 'note', 'draw']);",
    'mantle-levels/level-reads': 'use(n.audience);',
    'mantle-raw-write/no-raw-write-sql': 'await pg.unsafe(text);',
    'mantle-readers/readers-in-parser': "import '@mantle/files/readers/pdf';",
    'mantle-reindex/no-hand-reindex': 'notifyNodeIngested(id);',
    'mantle-roles/no-hand-role-lists': "use(['admin', 'member']);",
    'mantle-scope-settings/scope-settings-in-client': "use('mantle.scope_login');",
    'mantle-scope-settings/system-pool-scope-sites': 'systemPoolTxInScope(s, f);',
    'mantle-spend/handSpend': 'ctx.tokens.embed += 5;',
    'mantle-spend/providerBypass': 'await openaiEmbedding.embed(req);',
    'mantle-std/advisoryLock': "q('select pg_advisory_xact_lock(hashtext($1))');",
    'mantle-std/cacheControlLiteral': "use({ 'Cache-Control': 'no-store' });",
    'mantle-std/dedupeTagsCopy': 'function dedupeTags(tags) { return tags; }',
    'mantle-std/errorIdiom': 'use(err instanceof Error ? err.message : String(err));',
    'mantle-std/signalHandler': "process.on('SIGTERM', () => process.exit(0));",
    'mantle-std/ttlAgeCheck': 'if (Date.now() - hit.at < TTL_MS) use(hit);',
    'mantle-std/uuidCopy':
      'use(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);',
    'mantle-stores/store-brokers': "import { putContent } from '@mantle/storage/write';",
    'mantle-system-work/system-work-allowlist': "systemWork(() => 1, 'x');",
    'mantle-system/as-system-allowlist': "asSystem(() => 1, 'x');",
    'mantle-tx/no-model-in-transaction': 'await withScope(s, async () => { await fetch(u); });',
  },
  'server/web/components/planted.tsx': {
    'mantle-app-broker/no-app-broker-logic': 'appToolVerdict(l, o, d, s);',
    'mantle-caller/owner-caller-imports': "import { ownerCaller } from '@/lib/who';",
    'mantle-guards/no-guard-calls': "export { getSessionUser } from '@/lib/auth';",
    'mantle/pair-fill-foreground': "cn('bg-primary text-muted-foreground');",
    'mantle/use-ink-for-text': "cn('text-primary');",
  },
  'server/web/app/api/planted/route.ts': {
    'mantle-plumbing/no-direct-body-reads':
      'export async function PUT(r: Request) { await r.text(); }',
    'mantle-plumbing/no-error-text-replies':
      'try { a(); } catch (err) { NextResponse.json({ error: err.message }, { status: 400 }); }',
    'mantle-plumbing/no-route-rate-limits': "rateLimit('x', 5);",
    'mantle-plumbing/route-policy-declared': 'export async function POST() {}',
  },
};

/** Our own rules in the config: each rule that no package brings. */
const own = config
  .flatMap((block) => Object.keys(block.rules ?? {}))
  .filter((id) => id.includes('/') && !/^(@typescript-eslint|react-hooks|@next\/next)\//.test(id));

describe('our own rules in `bun lint`', () => {
  it('has a planted line for each of them', () => {
    const planted = Object.values(PLANTED).flatMap((lines) => Object.keys(lines));
    expect(planted.sort()).toEqual([...new Set(own)].sort());
  });

  it.each(Object.entries(PLANTED))('refuses each line planted in %s', (path, lines) => {
    const flags = `lint --no-script -c eslint.config.mjs --stdin --stdin-filename ${path} --format json`;
    const run = spawnSync(process.execPath, flags.split(' '), {
      cwd: ROOT,
      input: Object.values(lines).join('\n'),
      encoding: 'utf8',
    });
    expect(run.status, run.stderr).toBe(1);
    const [file] = JSON.parse(run.stdout) as [
      { messages: { ruleId: string | null; severity: number }[] },
    ];
    const errors = new Set(file.messages.filter((m) => m.severity === 2).map((m) => m.ruleId));
    expect(Object.keys(lines).filter((rule) => !errors.has(rule))).toEqual([]);
  });
});
