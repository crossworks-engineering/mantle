/**
 * Every tool's risk class (@mantle/tools policyRiskClass), pinned. The MCP
 * map's call tools are split by it (tool_read, tool_write, tool_delete,
 * tool_send), so a tool that changes class changes which call tool a client
 * must use: the snapshot makes that a reviewed change. A new tool fails
 * here until its class is added to the snapshot: `bun run pins:update`
 * (MANTLE_PINS_UPDATE=1) adds the tools the snapshot does not hold, and
 * never writes a class it holds.
 *
 * Beside the pin, the signals the derivation can miss: a name that says it
 * removes, a write that reaches out, a confirm-gated tool. Each one is in
 * the class it says, or set by its own `riskClass`.
 *
 * In @mantle/runtime: the heartbeat and agent UI tools are builtins too,
 * registered at boot. No database.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  MCP_SURFACE_POLICIES,
  isEditionTool,
  listBuiltins,
  policyRiskClass,
  type RiskClass,
  type ToolPolicy,
} from '@mantle/tools';
import { registerHeartbeatTools } from './heartbeats/tools';
import { registerAgentUiTools } from './agent-ui/tools';

const SNAPSHOT_FILE = new URL('./risk-class-snapshot.json', import.meta.url);
const PINS_UPDATE = process.env.MANTLE_PINS_UPDATE === '1';
const readSnapshot = () =>
  JSON.parse(readFileSync(SNAPSHOT_FILE, 'utf8')) as Record<string, RiskClass>;

registerHeartbeatTools();
registerAgentUiTools();

/** Every tool of the registry and the MCP surface, with its policy. */
function everyTool(): Array<{ slug: string; policy: ToolPolicy; confirm: boolean }> {
  const out = listBuiltins().map((d) => ({
    slug: d.slug,
    policy: d.policy,
    confirm: d.requiresConfirm === true,
  }));
  const seen = new Set(out.map((t) => t.slug));
  for (const [slug, policy] of Object.entries(MCP_SURFACE_POLICIES as Record<string, ToolPolicy>)) {
    if (!seen.has(slug)) out.push({ slug, policy, confirm: false });
  }
  return out;
}

describe('risk classes', () => {
  it('every base tool is in the class the snapshot pins', () => {
    // An edition's own tools are its own tests' (docs/editions.md, "Base
    // tests count base"); the rules below read every tool.
    const now = Object.fromEntries(
      everyTool()
        .filter((t) => !isEditionTool(t.slug))
        .map((t) => [t.slug, policyRiskClass(t.policy)] as const)
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    );
    let held = readSnapshot();
    const added = Object.keys(now).filter((slug) => !(slug in held));
    if (PINS_UPDATE && added.length > 0) {
      held = Object.fromEntries(
        Object.entries({ ...now, ...held }).sort(([a], [b]) => (a < b ? -1 : 1)),
      );
      writeFileSync(SNAPSHOT_FILE, `${JSON.stringify(held, null, 2)}\n`);
    }
    expect(now).toEqual(held);
  });

  it('a tool whose name says it removes is a delete', () => {
    const wrong = everyTool()
      .filter((t) => /_(delete|remove|rm)$/.test(t.slug) && policyRiskClass(t.policy) !== 'delete')
      .map((t) => t.slug);
    expect(wrong).toEqual([]);
  });

  it('a write that reaches out by any road is a send, unless its own riskClass says why not', () => {
    const wrong = everyTool()
      .filter((t) => {
        const o = t.policy.outside;
        const reaches = o?.egress || (o?.via !== undefined && o.via !== 'link');
        return (
          t.policy.effect === 'write' &&
          reaches &&
          policyRiskClass(t.policy) !== 'send' &&
          t.policy.riskClass === undefined
        );
      })
      .map((t) => t.slug);
    expect(wrong).toEqual([]);
  });

  it('a confirm-gated tool is never a read', () => {
    const wrong = everyTool()
      .filter((t) => t.confirm && policyRiskClass(t.policy) === 'read')
      .map((t) => t.slug);
    expect(wrong).toEqual([]);
  });

  it('a tool sets its own riskClass only where it differs from the derived one', () => {
    // A `riskClass` equal to what the other fields derive is noise: it
    // would hide a later change of those fields.
    const redundant = everyTool()
      .filter((t) => {
        const own = t.policy.riskClass;
        if (!own) return false;
        const derived = policyRiskClass({ ...t.policy, riskClass: undefined } as ToolPolicy);
        return own === derived;
      })
      .map((t) => t.slug);
    expect(redundant).toEqual([]);
  });

  it('a write set to read creates, destroys and deletes nothing', () => {
    // A read call tool may be auto-approved: a write a policy calls a read
    // must not make an item, destroy stored data or remove one.
    const wrong = everyTool()
      .filter((t) => t.policy.effect === 'write' && t.policy.riskClass === 'read')
      .filter((t) => t.policy.creates || t.policy.destructive || t.policy.deletesItem)
      .map((t) => t.slug);
    expect(wrong).toEqual([]);
  });

  it('a tool that reaches out is a read only by its own riskClass (or a linked memory core read)', () => {
    // tool_read may be auto-approved: a derived read never reaches the
    // web, an outside API or a shell. A policy that says read anyway sets
    // it itself, with its reason beside it.
    const wrong = everyTool()
      .filter((t) => {
        const o = t.policy.outside;
        const reaches = o?.egress || (o?.via !== undefined && o.via !== 'peer' && o.via !== 'link');
        return reaches && policyRiskClass(t.policy) === 'read' && t.policy.riskClass !== 'read';
      })
      .map((t) => t.slug);
    expect(wrong).toEqual([]);
  });

  it('the snapshot holds only the four classes', () => {
    const classes = new Set<RiskClass>(['read', 'write', 'delete', 'send']);
    expect(Object.values(readSnapshot()).filter((c) => !classes.has(c))).toEqual([]);
  });
});
