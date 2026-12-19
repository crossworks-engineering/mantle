/**
 * POST /api/peers and PATCH /api/peers/:id with `actsAs: 'new-box'`
 * (docs/federation.md, "Shared workspaces: a box is a user"): the peer gets
 * a box login of its own and is bound to it, with the Write switch as asked.
 * Any other Acts as still goes through the one resolver. No database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ANCHOR = '33333333-3333-4333-8333-333333333333';
const PEER = '55555555-5555-4555-8555-555555555555';
const BOX = '66666666-6666-4666-8666-666666666666';
const MEMBER = '77777777-7777-4777-8777-777777777777';

const h = vi.hoisted(() => ({
  boxes: [] as string[],
  access: [] as Record<string, unknown>[],
  resolved: [] as unknown[],
  peerName: 'Wiki box' as string | null,
  boxFails: false,
}));

vi.mock('@/lib/auth', () => ({
  ownerCaller: vi.fn(() => ({
    id: ANCHOR,
    actor: { id: ANCHOR, email: 'admin@example.invalid', isOwner: true },
  })),
}));
vi.mock('@/lib/peer-box-login', () => ({
  makeBoxLogin: vi.fn(async (name: string) => {
    if (h.boxFails) throw new Error('no login');
    h.boxes.push(name);
    return { loginId: BOX };
  }),
}));
vi.mock('@/lib/peer-access', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolvePeerActsAs: vi.fn(async (_anchor: string, actsAs: unknown) => {
    h.resolved.push(actsAs);
    return { loginId: MEMBER };
  }),
  peerBoundToOwner: vi.fn(async () => false),
  peerDisplayName: vi.fn(async () => h.peerName),
}));
vi.mock('@mantle/content', () => ({
  createPeer: vi.fn(async (_anchor: string, input: { displayName: string }) => ({
    peer: { id: PEER, displayName: input.displayName, actsAsLoginId: null, writeEnabled: false },
    inboundToken: 'mtlpeer_x',
  })),
  listPeers: vi.fn(async () => []),
  setPeerAccess: vi.fn(async (_anchor: string, id: string, access: Record<string, unknown>) => {
    h.access.push(access);
    const bound = access.actsAs as { loginId: string } | undefined;
    return {
      peer: {
        id,
        actsAsLoginId: bound?.loginId ?? null,
        writeEnabled: access.writeEnabled ?? false,
      },
      inboundToken: null,
    };
  }),
  deletePeer: vi.fn(),
  setOutboundToken: vi.fn(),
  setPeerEnabled: vi.fn(),
}));

const json = (method: string, url: string, body: unknown) =>
  new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('a peer that acts as a new box login', () => {
  beforeEach(() => {
    h.boxes = [];
    h.access = [];
    h.resolved = [];
    h.peerName = 'Wiki box';
    h.boxFails = false;
  });

  it('POST makes the peer, then its box login, and binds it', async () => {
    const { POST } = await import('./route');
    const res = await POST(
      json('POST', 'http://localhost/api/peers', {
        displayName: 'Wiki box',
        baseUrl: 'https://wiki.example.invalid',
        actsAs: 'new-box',
      }),
    );
    expect(res.status).toBe(201);
    const out = (await res.json()) as { peer: { actsAsLoginId: string }; inboundToken: string };
    expect(h.boxes).toEqual(['Wiki box']);
    expect(h.resolved).toEqual([]);
    expect(h.access).toEqual([{ actsAs: { loginId: BOX } }]);
    expect(out.peer.actsAsLoginId).toBe(BOX);
    expect(out.inboundToken).toBe('mtlpeer_x');
  });

  it('POST keeps the peer and its one-time token when the box login fails', async () => {
    h.boxFails = true;
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { POST } = await import('./route');
    const res = await POST(
      json('POST', 'http://localhost/api/peers', {
        displayName: 'Wiki box',
        baseUrl: 'https://wiki.example.invalid',
        actsAs: 'new-box',
      }),
    );
    expect(res.status).toBe(201);
    const out = (await res.json()) as {
      peer: { actsAsLoginId: string | null };
      inboundToken: string;
    };
    expect(out.peer.actsAsLoginId).toBeNull();
    expect(out.inboundToken).toBe('mtlpeer_x');
    expect(h.access).toEqual([]);
    expect(err).toHaveBeenCalledOnce();
    err.mockRestore();
  });

  it('POST keeps the asked Write switch on the new binding', async () => {
    const { POST } = await import('./route');
    await POST(
      json('POST', 'http://localhost/api/peers', {
        displayName: 'Wiki box',
        baseUrl: 'https://wiki.example.invalid',
        actsAs: 'new-box',
        writeEnabled: true,
      }),
    );
    expect(h.access).toEqual([{ actsAs: { loginId: BOX }, writeEnabled: true }]);
  });

  it('POST with a member login still goes through the resolver, and makes no box', async () => {
    const { POST } = await import('./route');
    await POST(
      json('POST', 'http://localhost/api/peers', {
        displayName: 'Other',
        baseUrl: 'https://other.example.invalid',
        actsAs: MEMBER,
      }),
    );
    expect(h.boxes).toEqual([]);
    expect(h.resolved).toEqual([MEMBER]);
  });

  it('PATCH binds an existing peer to a new box login named after it', async () => {
    const { PATCH } = await import('./[id]/route');
    const res = await PATCH(
      json('PATCH', `http://localhost/api/peers/${PEER}`, { actsAs: 'new-box' }),
      { params: Promise.resolve({ id: PEER }) },
    );
    expect(res.status).toBe(200);
    expect(h.boxes).toEqual(['Wiki box']);
    expect(h.access[0]).toMatchObject({ actsAs: { loginId: BOX } });
  });

  it('PATCH on a peer this brain does not have answers 404 and makes no login', async () => {
    h.peerName = null;
    const { PATCH } = await import('./[id]/route');
    const res = await PATCH(
      json('PATCH', `http://localhost/api/peers/${PEER}`, { actsAs: 'new-box' }),
      { params: Promise.resolve({ id: PEER }) },
    );
    expect(res.status).toBe(404);
    expect(h.boxes).toEqual([]);
    expect(h.access).toEqual([]);
  });
});
