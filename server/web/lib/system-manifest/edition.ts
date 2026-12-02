/**
 * The edition slot for the system manifest (docs/editions.md). Base ships
 * this file empty. An edition build replaces it, and only it, with what the
 * edition adds to what a brain ships with: skills, tool groups, agents,
 * workers, HTTP tools, Recall maps and own pipelines. manifest.ts appends
 * each list after the base entries, so the seed, the boot reconcile and the
 * config checker treat them as manifest entries (CLAUDE.md here, "The
 * propagation contract"). The pipelines are the one list manifest.ts does
 * not read: they are packages, installed as an Admin installs one
 * (installEditionPipelines in seed.ts).
 *
 * An edition adds entries. It never changes a base entry: a slug or a key a
 * base entry holds fails manifest.test.ts, recall-maps.test.ts and the
 * integrity check, and a pipeline on a built-in's id is refused at install.
 */
import type { PipelinePackage } from '@mantle/client-types';
import type {
  ManifestAgent,
  ManifestHttpTool,
  ManifestRecallMap,
  ManifestSkill,
  ManifestToolGroup,
  ManifestWorker,
} from './manifest';

export const EDITION_MANIFEST: Readonly<{
  skills: readonly ManifestSkill[];
  toolGroups: readonly ManifestToolGroup[];
  agents: readonly ManifestAgent[];
  workers: readonly ManifestWorker[];
  /** HTTP tools, seeded as the base ones are (a tool group must hold each). */
  httpTools: readonly ManifestHttpTool[];
  /** Recall maps, seeded once per brain by key as the base ones are. */
  recallMaps: readonly ManifestRecallMap[];
  /** Own pipelines, each the whole package `pipeline_install` takes. */
  pipelines: readonly PipelinePackage[];
}> = {
  skills: [],
  toolGroups: [],
  agents: [],
  workers: [],
  httpTools: [],
  recallMaps: [],
  pipelines: [],
};
