import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { authUsers } from './auth-users';

/**
 * The state of a pipeline on this box (migrations 0373 and 0375; docs/pipelines.md,
 * "Options and the state of a pipeline"): only what a box changed. No row
 * means the defaults of the code (defaultState,
 * packages/files/src/pipelines/builtin.ts).
 *
 * ONE reader and ONE writer: packages/content/src/pipeline-state.ts
 * (pipelineStateOf, setPipelineState). Import this table nowhere else.
 * `options` is read only through effectiveOptions there, so a stored value
 * that no longer passes its spec gives the default; it is written only
 * after checkOptions.
 *
 * `off_in` (0375; `workspaces` before it): the workspaces the pipeline is
 * switched off in. NULL is the default of the code: on in every workspace.
 * A router has no list.
 *
 * Never give this table a boolean column named `enabled`, `is_default` or
 * `backup_enabled`: two sweeps (narrow-rules-13b, narrow-rules-14) pick
 * columns by those names and demand a guard trigger on them.
 *
 * `wait_for_desktop` (0412): an Agent that waits for a desktop agent. True:
 * the box makes no paid call for its asks (pipelineAskOf); the answers a
 * desktop agent gave are still written. False, the default: the box pays.
 * True only stops a spend, so it has no guard. Not one of the three names
 * above, by that rule.
 *
 * `desktop_wait_hours` (0414): with `wait_for_desktop` true, the box pays
 * for the Agent's open asks once this many hours passed with no desktop
 * answer on the box (the quiet time, "desktop first"). NULL: it never pays
 * ("desktop only"). 1 to 720 (a check). Only stops a spend for a while, so
 * it has no guard either.
 *
 * `runs` and `last_run_at`: how many times the pipeline wrote its result
 * into a file's database on this box, and when it last did
 * (countPipelineRun). Counters: no right, no spend. They never touch
 * `options`, `off_in`, `updated_by` or `updated_at`, which say who
 * changed the settings last.
 *
 * Written by an Admin user with the settings area, read on the system pool.
 */
export const pipelineState = pgTable(
  'pipeline_state',
  {
    ownerId: uuid('owner_id').notNull(),
    pipelineId: text('pipeline_id').notNull(),
    options: jsonb('options')
      .notNull()
      .default(sql`'{}'::jsonb`),
    offIn: uuid('off_in').array(),
    waitForDesktop: boolean('wait_for_desktop').notNull().default(false),
    desktopWaitHours: integer('desktop_wait_hours'),
    updatedBy: uuid('updated_by').references(() => authUsers.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    runs: bigint('runs', { mode: 'number' }).notNull().default(0),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    /** An own pipeline's package (0376): `{ files }`, `pipeline.json` its
     *  manifest. NULL for a built-in. Written only by the install and the
     *  remove, at the full-route spot pipeline-package. */
    package: jsonb('package'),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.pipelineId] })],
);
