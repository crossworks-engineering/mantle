/**
 * The edition slot for tools (edition.ts, docs/editions.md), with a public
 * sample edition: the stub is a list of tool definitions (empty in base; an
 * edition build fills it, so the check is its shape), an edition's tool is
 * registered and listed, and an edition tool on a base slug fails the load.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EDITION_TOOLS } from './edition';

afterEach(() => {
  vi.doUnmock('./edition');
  vi.resetModules();
});

/** A sample edition tool: a base tool's definition under a new slug. */
async function sampleTool(slug: string) {
  const { BUILTIN_TOOLS } = await import('./builtins');
  const base = BUILTIN_TOOLS.find((t) => t.slug === 'calculate');
  if (!base) throw new Error('the sample needs the calculate builtin');
  return { ...base, slug };
}

describe('the edition slot for tools', () => {
  it('is a list of tool definitions (empty in base)', () => {
    expect(Array.isArray(EDITION_TOOLS)).toBe(true);
    for (const def of EDITION_TOOLS) {
      expect(def.slug, 'slug').toMatch(/^[a-z][a-z0-9_]+$/);
      expect(def.policy, def.slug).toBeDefined();
      expect(typeof def.handler, def.slug).toBe('function');
    }
  });

  it("registers and lists a sample edition's tool", async () => {
    vi.resetModules();
    const tool = await sampleTool('sample_edition_tool');
    vi.doMock('./edition', () => ({ EDITION_TOOLS: [tool] }));
    const registry = await import('./registry');
    expect(registry.getBuiltin('sample_edition_tool')?.slug).toBe('sample_edition_tool');
    expect(registry.editionTools().map((t) => t.slug)).toEqual(['sample_edition_tool']);
  });

  it('refuses an edition tool on a slug a base builtin holds', async () => {
    vi.resetModules();
    const tool = await sampleTool('calculate');
    vi.doMock('./edition', () => ({ EDITION_TOOLS: [tool] }));
    await expect(import('./registry')).rejects.toThrow(/clashes with a base tool/);
  });

  it('refuses an edition tool on a name the MCP surface defines itself', async () => {
    vi.resetModules();
    const { MCP_SURFACE_POLICIES } = await import('./mcp-surface-policies');
    const name = Object.keys(MCP_SURFACE_POLICIES)[0];
    if (!name) throw new Error('the sample needs one MCP surface tool');
    const tool = await sampleTool(name);
    vi.doMock('./edition', () => ({ EDITION_TOOLS: [tool] }));
    await expect(import('./registry')).rejects.toThrow(/clashes with a base tool/);
  });
});
