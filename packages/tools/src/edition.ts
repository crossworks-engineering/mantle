/**
 * The edition slot for tools (docs/editions.md), as the Enterprise Edition
 * fills it. The registry (registry.ts) registers these after the base
 * builtins, and the MCP surface lists them (mcp-core build-server.ts).
 *
 * A feature's tools are here only while its switch is on
 * (docs/editions.md, "Edition switches"): off, they are in no process and
 * no MCP list. The switch is read once, when this module loads.
 *
 * An edition adds tools here. It never changes a base tool: a slug that a
 * base builtin already holds fails the load (registry.ts).
 */
import { editionFeature } from '@mantle/config';
import type { BuiltinToolDef } from './types';

// Off, a feature adds no load: its tools' module is imported only while its
// switch is on (owner, 2026-12-21), so none of its code is loaded.
const BULLETIN: readonly BuiltinToolDef[] = editionFeature('atlas')
  ? (await import('./ee/bulletin/tools')).BULLETIN_TOOLS
  : [];

// The Control Center's tools (control_*, docs/control-center-ee.md) are CC
// code (owner decision B, 2026-11-09): their module is imported on a
// Control Center only, so off a CC no control_* tool exists in any process
// and none of their code is loaded.
const CONTROL: readonly BuiltinToolDef[] = editionFeature('control-center')
  ? (await import('./ee/builtins-control')).CONTROL_TOOLS
  : [];

// The engineering drawing tools (the `cad` switch, docs/editions.md): a
// piping circuit traced across the uploaded DWG, DXF and DGN drawings and
// its image check (circuit_trace, circuit_verify), a drawing drawn
// (dwg_render), and a drawing rebuilt as a Present canvas (drawing_redraw).
const CAD: readonly BuiltinToolDef[] = editionFeature('cad')
  ? [
      ...(await import('./ee/cad/builtins-circuits')).CIRCUIT_TOOLS,
      ...(await import('./ee/cad/builtins-drawing-redraw')).DRAWING_REDRAW_TOOLS,
    ]
  : [];

// The Switchboard's settings (docs/switchboard.md): this box's place, and on
// a Control Center the company switch.
const SWITCHBOARD: readonly BuiltinToolDef[] = editionFeature('switchboard')
  ? [
      (await import('./ee/switchboard')).switchboard,
      ...(editionFeature('control-center')
        ? [(await import('./ee/switchboard-control')).control_switchboard]
        : []),
    ]
  : [];

export const EDITION_TOOLS: readonly BuiltinToolDef[] = [
  ...BULLETIN,
  ...CONTROL,
  ...CAD,
  ...SWITCHBOARD,
];
