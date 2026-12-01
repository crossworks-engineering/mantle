/**
 * The hand-written MCP tools as definitions (A5 step 2, mcp-defs.ts): each
 * carries a policy of the declared shape; the eleven that share a builtin's
 * name carry the builtin's policy (no item check is left to map, the
 * pre-check removal Part 3); each takes its policy from the surface table
 * (@mantle/tools mcp-surface-policies.ts, where the Admin gate reads the two
 * responder writes); and registration reads the definitions.
 */
import { describe, expect, it } from 'vitest';
import { MCP_SURFACE_POLICIES, getBuiltin, type McpSurfaceSlug } from '@mantle/tools';
import { registerMantleTools } from './build-server';
import { MCP_TOOL_DEFS, mcpDefinition } from './mcp-defs';
import { ADMIN_ONLY_TOOL_SLUGS } from './policy-views.test-helper';

const TWINS = MCP_TOOL_DEFS.filter((d) => getBuiltin(d.slug));

describe('the MCP definitions (A5 step 2)', () => {
  it('twenty, eleven of them twins of a builtin', () => {
    expect(MCP_TOOL_DEFS).toHaveLength(20);
    expect(TWINS.map((d) => d.slug).sort()).toEqual(
      [
        'file_get',
        'file_read',
        'file_rename',
        'folder_describe',
        'folder_rename',
        'page_get',
        'page_list',
        'table_get',
        'table_list',
        'table_rows_list',
        'tree_list',
      ].sort(),
    );
  });

  it('each has a policy of the declared shape', () => {
    for (const d of MCP_TOOL_DEFS) {
      const p = d.policy;
      expect(['read', 'write'], d.slug).toContain(p.effect);
      expect(['none', 'model', 'ownerKey'], d.slug).toContain(p.spends);
      expect(
        typeof p.scope === 'object' || ['any', 'admin', 'admin-kind'].includes(p.scope),
        d.slug,
      ).toBe(true);
      if (p.startsModelWork) expect(p.spends, d.slug).not.toBe('none');
      if (p.creates) expect(p.effect, d.slug).toBe('write');
      expect(Object.isFrozen(d), d.slug).toBe(true);
      expect(Object.isFrozen(d.policy), d.slug).toBe(true);
    }
  });

  it("a twin's policy is the builtin's", () => {
    for (const d of TWINS) expect(d.policy, d.slug).toEqual(getBuiltin(d.slug)!.policy);
  });

  it('takes each policy from the surface table by name; the Admin gate holds the two responder writes', () => {
    // The same names, each definition holding the table's own policy object
    // (fix round 1, LOW-1: @mantle/tools loads the table in every process;
    // packages/tools/src/admin-gate.test.ts pins the Admin gate without
    // this package).
    expect(MCP_TOOL_DEFS.map((d) => d.slug).sort()).toEqual(
      Object.keys(MCP_SURFACE_POLICIES).sort(),
    );
    for (const d of MCP_TOOL_DEFS) {
      expect(d.policy, d.slug).toBe(MCP_SURFACE_POLICIES[d.slug as McpSurfaceSlug]);
    }
    expect(ADMIN_ONLY_TOOL_SLUGS.has('responder_turn_input')).toBe(true);
    expect(ADMIN_ONLY_TOOL_SLUGS.has('responder_turn_record')).toBe(true);
    expect(ADMIN_ONLY_TOOL_SLUGS.has('ask_responder')).toBe(false);
    expect(ADMIN_ONLY_TOOL_SLUGS.has('search')).toBe(false);
    // Any login records into its own thread (plan 8a2019f2, Q1).
    expect(ADMIN_ONLY_TOOL_SLUGS.has('chat_record')).toBe(false);
    expect(ADMIN_ONLY_TOOL_SLUGS.has('brain_brief')).toBe(false);
    expect(ADMIN_ONLY_TOOL_SLUGS.has('skill_get')).toBe(false);
  });

  it('registration reads the table: every definition, once, under its own name', () => {
    for (const transport of ['stdio', 'http'] as const) {
      const names: string[] = [];
      const descriptions = new Map<string, string>();
      const capture = {
        registerTool: (name: string, config: { description: string }) => {
          names.push(name);
          descriptions.set(name, config.description);
        },
      };
      registerMantleTools(capture as never, 'owner-1', { transport });
      for (const d of MCP_TOOL_DEFS) {
        expect(
          names.filter((n) => n === d.slug),
          d.slug,
        ).toHaveLength(1);
        expect(descriptions.get(d.slug), d.slug).toBe(mcpDefinition(d.slug)!.description);
      }
    }
  });

  it('keeps no view of the definitions (A5 step 6a: each consumer reads the policy)', async () => {
    const policy = (await import('./mcp-policy')) as Record<string, unknown>;
    const surface = (await import('./login-surface')) as Record<string, unknown>;
    for (const gone of ['mcpDefinitionSet', 'mcpPolicySet', 'KEY_SHARED_CONTENT_TOOLS']) {
      expect(policy[gone], gone).toBeUndefined();
    }
    for (const gone of ['MCP_HANDWRITTEN_READ_ONLY', 'PEER_RISKY_TOOL_SLUGS', 'isPeerRiskyTool']) {
      expect(surface[gone], gone).toBeUndefined();
    }
  });
});
