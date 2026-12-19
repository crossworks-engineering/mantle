/**
 * The shared reader (shared-read.ts): a read tool only, a scope that holds
 * the linked box only, then one call on the box's MCP as the bound login.
 * No database: the scope's row check and the peer session are stubs.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const PEER = '55555555-5555-4555-8555-555555555555';
const OWNER = '33333333-3333-4333-8333-333333333333';

const h = vi.hoisted(() => ({
  scope: true,
  held: true,
  exits: [] as string[],
  calls: [] as { name: string; arguments: unknown }[],
  closed: 0,
}));

vi.mock('@mantle/db', () => ({
  db: { execute: vi.fn(async () => (h.held ? [{ '?column?': 1 }] : [])) },
  asSystem: vi.fn(async (fn: () => Promise<unknown>, reason: string) => {
    h.exits.push(reason);
    return fn();
  }),
}));
vi.mock('@mantle/db/viewer', () => ({
  currentWorkspaceScope: vi.fn(() => (h.scope ? { loginId: 'l1' } : null)),
}));
vi.mock('@mantle/content', () => ({
  peerCallTarget: vi.fn(async () => ({ peer: { id: PEER, displayName: 'Wiki box' }, token: 't' })),
}));
vi.mock('./builtins-peer-mcp', () => ({
  CALL_TIMEOUT_MS: 1000,
  openPeerTarget: vi.fn(async () => ({
    peerName: 'Wiki box',
    client: {
      callTool: vi.fn(async (req: { name: string; arguments: unknown }) => {
        h.calls.push(req);
        return { content: [{ type: 'text', text: '{"pages":[]}' }] };
      }),
    },
    close: async () => {
      h.closed += 1;
    },
  })),
  resultOutput: (raw: { content: { text: string }[] }) => ({
    ok: true,
    output: JSON.parse(raw.content[0]!.text),
    untrusted: true,
  }),
}));

describe('a shared read', () => {
  beforeEach(() => {
    h.scope = true;
    h.held = true;
    h.exits = [];
    h.calls = [];
    h.closed = 0;
  });

  it('reads on the box for a scope that holds it, by the one exit', async () => {
    const { sharedRead } = await import('./shared-read');
    const out = await sharedRead(OWNER, PEER, 'page_list', { limit: 5 });
    expect(out).toEqual({ ok: true, output: { pages: [] }, untrusted: true });
    expect(h.calls).toEqual([{ name: 'page_list', arguments: { limit: 5 } }]);
    expect(h.exits).toEqual(['connector-call']);
    expect(h.closed).toBe(1);
  });

  it('refuses a tool that is not a read, and calls nothing', async () => {
    const { sharedRead } = await import('./shared-read');
    for (const tool of ['page_create', 'tool_write', 'peer_call', '']) {
      const out = await sharedRead(OWNER, PEER, tool, {});
      expect(out.ok, tool).toBe(false);
    }
    expect(h.calls).toEqual([]);
    expect(h.exits).toEqual([]);
  });

  it('refuses a box no workspace of the caller holds, and outside a scope', async () => {
    const { sharedRead, scopeHoldsPeer } = await import('./shared-read');
    h.held = false;
    expect((await sharedRead(OWNER, PEER, 'search', { q: 'x' })).ok).toBe(false);
    h.held = true;
    h.scope = false;
    expect(await scopeHoldsPeer(PEER)).toBe(false);
    expect((await sharedRead(OWNER, PEER, 'search', { q: 'x' })).ok).toBe(false);
    h.scope = true;
    expect(await scopeHoldsPeer('not-an-id')).toBe(false);
    expect(h.calls).toEqual([]);
    expect(h.exits).toEqual([]);
  });
});
