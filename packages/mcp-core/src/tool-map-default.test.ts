/**
 * The tool map is the default MCP listing (the product audit, owner
 * 2026-11-29). Before, a connection with no `?tools=` was listed every tool:
 * about 550 KB of schemas a client pays for before its first question.
 * `MANTLE_MCP_TOOL_MAP=0` (and `?tools=full` on a URL, map-surface.test.ts)
 * is the way back to the full list.
 *
 * The stdio builder is the one a box's switch alone decides (a stdio client
 * has no URL), so it shows the default plainly.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { RISK_CALL_SLUGS } from '@mantle/tools';
import { buildMantleMcpServer } from './build-server';

async function listed() {
  const server = buildMantleMcpServer('owner-1');
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'tool-map-default-test', version: '0' });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  const instructions = client.getInstructions() ?? '';
  await client.close();
  return { tools, bytes: Buffer.byteLength(JSON.stringify(tools)), instructions };
}

afterEach(() => vi.unstubAllEnvs());

describe('the MCP default listing', () => {
  it('is the tool map with no switch set, and every tool with MANTLE_MCP_TOOL_MAP=0', async () => {
    vi.stubEnv('MANTLE_MCP_TOOL_MAP', '');
    const map = await listed();
    const names = map.tools.map((t) => t.name);
    for (const call of Object.values(RISK_CALL_SLUGS)) expect(names).toContain(call);
    expect(names).toContain('tool_help');
    expect(map.instructions).toMatch(/tool map/);

    vi.stubEnv('MANTLE_MCP_TOOL_MAP', '0');
    const full = await listed();
    const fullNames = full.tools.map((t) => t.name);
    expect(fullNames).not.toContain('tool_read');
    expect(full.tools.length).toBeGreaterThan(200);

    // The measure the audit asked for (printed for the record): the map
    // lists a small share of the tools and of the bytes.
    console.info(
      `[tool-map-default] full: ${full.tools.length} tools, ${full.bytes} bytes; ` +
        `map: ${map.tools.length} tools, ${map.bytes} bytes`,
    );
    expect(map.tools.length).toBeLessThan(full.tools.length / 5);
    expect(map.bytes).toBeLessThan(full.bytes / 5);
  });
});
