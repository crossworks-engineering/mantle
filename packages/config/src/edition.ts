/**
 * The edition slot for switches (docs/editions.md), as the Enterprise
 * Edition fills it. EE changes no base switch's default. It registers one
 * switch per EE feature ("Edition switches"): the box's .env
 * (MANTLE_EDITION_FEATURES) wins, then the settings pack's `features`, then
 * the default here. Every EE default is off: a box turns on what it has an
 * Enterprise Subscription for (LICENSE-EE.md).
 *
 * The snapshots and the base tests run with every switch off.
 * packages/tools/src/ee/bulletin/switch.test.ts
 * holds the atlas switch to its default and its tools;
 * packages/tools/src/ee/builtins-control.test.ts holds the control-center one.
 */
import type { EnvFeatureName } from './features';

export const EDITION_FEATURE_DEFAULTS: Readonly<Partial<Record<EnvFeatureName, boolean>>> = {};

/** One edition switch: its default when neither the box's .env nor the
 *  settings pack says. */
export type EditionSwitch = Readonly<{ default: boolean; doc: string }>;

export const EDITION_SWITCHES: Readonly<Record<string, EditionSwitch>> = {
  atlas: {
    default: false,
    doc: "Atlas: each workspace's Bulletin (its screen, its route and the bulletin_* tools, docs/bulletin.md), here and on the shared workspaces of linked boxes, and the Shared menu's own name",
  },
  cad: {
    default: false,
    doc: 'the engineering drawing readers (DWG, DXF, DGN, DWF, PDF drawings, scans and plots, site tags, title blocks) and the drawing tools (circuit_trace, circuit_verify, dwg_render, drawing_redraw)',
  },
  // The key is CONTROL_CENTER_SWITCH (control-lines.ts), which the box half
  // asks (isControlCenter, SCIM).
  'control-center': {
    default: false,
    doc: 'this box is a Control Center: the Fleet routes, the control_* tools, the control service and SCIM (docs/control-center-ee.md)',
  },
  switchboard: {
    default: false,
    doc: "the Switchboard: direct chats between people on two boxes of one company (docs/switchboard.md). On every box of the network; the hub runs on the Control Center's box",
  },
};
