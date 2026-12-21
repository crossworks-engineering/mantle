// The docs site is public. Drawing formats (DWG, DXF, DGN, DWF, drawing
// sheets) and the tools that work on them are for enterprise boxes only, and
// are documented in the private mantle-pe repo (owner, 2026-12-17). This file
// takes them out of what the site publishes: the MCP tool page and the
// changelog pages. The sources stay as they are: CHANGELOG.md keeps its
// history, and the in-app help on an enterprise box still shows everything.
//
// Plain JS with no imports, so guide.mjs (Astro config time) and
// scripts/mcp-tools.ts (Bun) can both load it.

/** Tools that only an enterprise box uses: left off the public tool page. */
export const ENTERPRISE_TOOLS = new Set(['circuit_trace', 'circuit_verify', 'dwg_render', 'drawing_redraw']);

/** A line or sentence that names a drawing format or an enterprise tool. */
export const ENTERPRISE_WORDS =
  /\b(DWG|DXF|DGN|DWFx?|CAD|P&IDs?|isometrics?|HP-GL(\/2)?|SMF|circuit_trace|circuit_verify|dwg_render|drawing_redraw|dwg-reindex|dwg2dxf|ezdwg|ezdxf|ezdgn|EZDXF_COMMIT|drawing-raster|drawing-cad|plot-dwf|iso-title-block|Circuitizer|deadlegs?|redraw|Site tags|traced circuits?)\b/i;

const isBullet = (line) => /^\s*[-*]\s/.test(line);

/** Drops the sentences of one line that name an enterprise word. */
function dropSentences(line) {
  return line
    .split(/(?<=[.!?])\s+/)
    .filter((s) => !ENTERPRISE_WORDS.test(s))
    .join(' ');
}

/**
 * Text with the enterprise words taken out: a list item that names one goes
 * whole (with the lines that continue it), any other line keeps only its
 * sentences that name none.
 */
export function publicText(text) {
  const out = [];
  let dropping = false;
  for (const line of text.split('\n')) {
    if (isBullet(line)) dropping = ENTERPRISE_WORDS.test(line);
    else if (!/^\s+\S/.test(line)) dropping = false;
    if (dropping) continue;
    out.push(ENTERPRISE_WORDS.test(line) ? dropSentences(line) : line);
  }
  return out.join('\n');
}

/**
 * One release's notes for the public changelog. A heading keeps only the
 * parts of its title (split at commas and "and") that name no enterprise
 * word; the list loses the items that name one. A release left with no
 * items says that its changes were for enterprise readers only.
 */
export function publicRelease(markdown) {
  const lines = markdown.split('\n');
  const heading = lines[0];
  const m = /^(##\s+v?[\d.]+(?:\s+and\s+v?[\d.]+)?)(?::\s*(.*))?$/.exec(heading);
  let head = heading;
  if (m && m[2] && ENTERPRISE_WORDS.test(m[2])) {
    const parts = m[2].split(/,\s*|\s+and\s+/).filter((p) => p && !ENTERPRISE_WORDS.test(p));
    head = parts.length ? `${m[1]}: ${parts.join(', ')}` : m[1];
  }
  const body = publicText(lines.slice(1).join('\n'));
  const hadItems = lines.slice(1).some(isBullet);
  const hasItems = body.split('\n').some(isBullet);
  const tail = hadItems && !hasItems ? '\n\n- Changes for enterprise readers only.' : '';
  return `${head}\n${body.replace(/\n{3,}/g, '\n\n').trimEnd()}${tail}`;
}
