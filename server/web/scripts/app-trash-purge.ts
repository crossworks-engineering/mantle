/**
 * Purge deleted apps past their 30 days in the trash, the history rows of
 * deleted tables, and the work files
 * a crash left in the app and table folders: the CLI face of the
 * `app-trash-purge` maintenance sweep. The rule lives in
 * @mantle/content/app-trash (purgeExpiredDeletedApps), shared by the cron
 * worker and this script. Plain SQL and file removal, no model. The
 * snapshot files of the rows it removes go with the store sweep a day later
 * (their tombstones; docs/store-brokers.md).
 *
 * Usage:
 *   bun run app-trash:purge           # DRY RUN: counts only, removes nothing
 *   bun run app-trash:purge --apply   # remove the history rows and work files
 */

import { env } from '@mantle/config';
import { closeDb } from '@mantle/db';
import { purgeExpiredDeletedApps, sweepAppFileLeftovers } from '@mantle/content/app-trash';
import { purgeOrphanTableHistory } from '@mantle/content/table-snapshots';
import { purgeOrphanFileHistory } from '@mantle/files';
import { purgeOrphanPageHistory } from '@mantle/content/pages';

if (!env('DATABASE_URL')) {
  console.error('app-trash-purge: DATABASE_URL must be set');
  process.exit(1);
}

const apply = process.argv.slice(2).includes('--apply');

async function main() {
  const r = await purgeExpiredDeletedApps({ dryRun: !apply });
  const t = await purgeOrphanTableHistory({ dryRun: !apply });
  const f = await purgeOrphanFileHistory({ dryRun: !apply });
  const p = await purgeOrphanPageHistory({ dryRun: !apply });
  const left = await sweepAppFileLeftovers({ dryRun: !apply });
  console.log(
    apply
      ? `[app-trash-purge] purged ${r.apps} deleted app(s), the history of ${t.tables} deleted table(s), ${f.files} deleted file(s) and ${p.pages} deleted page(s), ${left} leftover work file(s)`
      : `[app-trash-purge] due: ${r.apps} deleted app(s), the history of ${t.tables} deleted table(s), ${f.files} deleted file(s) and ${p.pages} deleted page(s), ${left} leftover work file(s). DRY RUN: pass --apply to purge them`,
  );
}

main()
  .then(async () => {
    await closeDb().catch(() => {});
    process.exit(0);
  })
  .catch((err) => {
    console.error('[app-trash-purge] failed:', err);
    process.exit(1);
  });
