/**
 * The edition slot for the system manifest (base docs/editions.md), as the
 * Enterprise Edition fills it: the Control Center's tool group, on a
 * Control Center only.
 *
 * Owner decision B (2026-11-09): the control_* tools are registered on a CC
 * alone (packages/tools/src/edition.ts), so off a CC the group is not
 * seeded and names no tool that is missing. In no agent's grant: it bans
 * people on every linked box, so an admin grants it by hand. Its tools
 * refuse any scope without the settings area themselves.
 */
import type { PipelinePackage } from '@mantle/client-types';
import { CONTROL_CENTER_SWITCH, editionFeature } from '@mantle/config';
import { editionTools } from '@mantle/tools';
import type {
  ManifestAgent,
  ManifestHttpTool,
  ManifestRecallMap,
  ManifestSkill,
  ManifestToolGroup,
  ManifestWorker,
} from './manifest';

const CONTROL_TOOL_GROUPS: readonly ManifestToolGroup[] = editionFeature(CONTROL_CENTER_SWITCH)
  ? [
      {
        slug: 'control',
        name: 'Control Center',
        description:
          'The fleet user ban on a Control Center: link boxes (control_box_add, control_box_list, control_box_remove), ban or archive a person on every linked box and lift it (control_ban, control_ban_list, control_ban_lift), set a provider key on the fleet (control_key_set), and the key each box sets (control_public_key).',
        toolSlugs: editionTools()
          .map((t) => t.slug)
          .filter((slug) => slug.startsWith('control_')),
      },
    ]
  : [];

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
  toolGroups: CONTROL_TOOL_GROUPS,
  agents: [],
  workers: [],
  httpTools: [],
  recallMaps: [],
  pipelines: [],
};
