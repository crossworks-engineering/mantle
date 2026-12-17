// Writes the MCP tool list (name + description) the Mantle server registers,
// for the "MCP tools" reference page. It registers the real surface onto a
// capturing fake server, so the list can never drift from the code. Needs the
// mantle workspace installed (run `pnpm install` at the repo root); touches
// no database.
//
//   bun --no-env-file scripts/mcp-tools.ts   (from docs-site/)
import { writeFileSync } from 'node:fs';
import { registerMantleTools } from '../../packages/mcp-core/src/build-server';

type Tool = { name: string; description: string };
const tools = new Map<string, Tool>();
const capture = (name: unknown, ...rest: unknown[]) => {
  if (typeof name !== 'string') return;
  const first = rest[0];
  const description =
    typeof first === 'string'
      ? first
      : typeof (first as { description?: unknown })?.description === 'string'
        ? (first as { description: string }).description
        : '';
  tools.set(name, { name, description });
};
const fake = { tool: capture, registerTool: capture };
registerMantleTools(fake as never, '00000000-0000-0000-0000-000000000000', { transport: 'http' });

// The drawing tools and the drawing formats are for enterprise boxes only: the
// public page names neither (Jason, 2026-12-17). A tool on this list is left
// out, and so is any sentence or map line of another tool that names one of
// them or a drawing format. The tools still run on every box; this changes
// only what the docs site prints.
const ENTERPRISE_TOOLS = new Set(['circuit_trace', 'circuit_verify', 'dwg_render', 'drawing_redraw']);
const ENTERPRISE_WORDS = /\b(DWG|DXF|DGN|DWFx?|CAD|P&IDs?|circuit_trace|circuit_verify|dwg_render|drawing_redraw)\b/i;
const publicText = (text: string) =>
  text
    .split('\n')
    .filter((line) => !ENTERPRISE_WORDS.test(line) || !/^\s*-\s/.test(line))
    .map((line) => (ENTERPRISE_WORDS.test(line) ? line.split(/(?<=\.)\s+/).filter((s) => !ENTERPRISE_WORDS.test(s)).join(' ') : line))
    .join('\n');

const list = [...tools.values()]
  .filter((t) => !ENTERPRISE_TOOLS.has(t.name))
  .map((t) => ({ ...t, description: publicText(t.description) }))
  .sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(new URL('../src/data/mcp-tools.json', import.meta.url), JSON.stringify(list, null, 1) + '\n');
console.log(`mcp-tools: ${list.length} tools`);
