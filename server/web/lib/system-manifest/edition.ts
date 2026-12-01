/**
 * The edition slot for the system manifest (docs/editions.md). Base ships
 * this file empty. An edition build replaces it, and only it, with what the
 * edition adds to what a brain ships with: skills, tool groups, agents and
 * workers. manifest.ts appends each list after the base entries, so the
 * seed, the boot reconcile and the config checker treat them as manifest
 * entries (CLAUDE.md here, "The propagation contract").
 *
 * An edition adds entries. It never changes a base entry: a slug a base
 * entry holds fails manifest.test.ts and the integrity check.
 */
import type { ManifestAgent, ManifestSkill, ManifestToolGroup, ManifestWorker } from './manifest';

export const EDITION_MANIFEST: Readonly<{
  skills: readonly ManifestSkill[];
  toolGroups: readonly ManifestToolGroup[];
  agents: readonly ManifestAgent[];
  workers: readonly ManifestWorker[];
}> = { skills: [], toolGroups: [], agents: [], workers: [] };
