/**
 * A Present canvas's frame document through the full pipeline (runRoute),
 * the real route file, as app frames are tested (apps/frame-pipeline.test.ts):
 * GET /api/presents/:id/frame reads the `?t=` ticket the gate verified,
 * as a CANVAS ticket. An app's ticket never opens a canvas, a canvas's never
 * opens an app. The reader and the renderer are stood in. The same for a
 * linked box's canvas, GET /api/shared/:peer/presents/:id/frame.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runRoute } from '@/server/run-route';
import { standInLogin } from '@/server/run-route-stand-ins';

const ANCHOR = '33333333-3333-4333-8333-333333333333';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const CANVAS = '11111111-1111-4111-8111-111111111111';
const OTHER = '44444444-4444-4444-8444-444444444444';
const BOX = '55555555-5555-4555-8555-555555555555';
const WS = '66666666-6666-4666-8666-666666666666';

const h = vi.hoisted(() => ({
  adminActive: true,
  memberActive: true,
  rendered: [] as unknown[],
  /** The login each frame was read as. */
  viewers: [] as unknown[],
  /** The reads that went to a linked box. */
  asked: [] as unknown[],
  holdsBox: true,
}));

vi.mock(
  '@/lib/auth/login-row',
  async () => (await import('@/server/run-route-stand-ins')).loginRowStandIn,
);
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  adminLoginActive: vi.fn(async () => h.adminActive),
  memberLoginActive: vi.fn(async () => h.memberActive),
}));
vi.mock('@mantle/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mantle/db')>()),
  withViewer: vi.fn(async (who: unknown, fn: () => Promise<unknown>) => {
    h.viewers.push(who);
    return fn();
  }),
}));
vi.mock('@mantle/tools/shared-read', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mantle/tools/shared-read')>()),
  scopeHoldsPeer: vi.fn(async (peer: string) => h.holdsBox && peer === BOX),
  sharedRead: vi.fn(
    async (_owner: string, peer: string, tool: string, args: unknown, opts: { ws?: string }) => {
      h.asked.push({ peer, tool, args, ws: opts.ws });
      return h.holdsBox && (args as { id: string }).id === CANVAS
        ? { ok: true, output: { source: '<html></html>', rev: 7 } }
        : { ok: false, error: 'no such canvas' };
    },
  ),
}));
vi.mock('@/lib/presents', () => ({
  readCanvas: vi.fn(() => ({ meta: { size: 'fill', theme: 'follow', assets: [] } })),
  compileCanvasCss: vi.fn(async () => 'made here'),
  getPresentFrame: vi.fn(async (_owner: string, id: string) =>
    id === CANVAS
      ? { source: '<html></html>', css: '', meta: { size: 'fill', theme: 'follow' }, rev: 1 }
      : null,
  ),
}));
vi.mock('@/lib/canvas-frame', () => ({
  renderCanvasFrame: vi.fn(async (_req: Request, owner: string, canvas: unknown) => {
    h.rendered.push({ owner, canvas });
    return new Response('<!doctype html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
  }),
}));

let canvasTicket: (o: {
  presentId?: string;
  actorId?: string;
  loginId?: string;
  shareId?: string;
}) => string;
let appTicket: (o: { appId?: string; actorId?: string }) => string;

beforeAll(async () => {
  process.env.SESSION_SECRET = 'canvas-frame-pipeline-secret-at-least-32-chars';
  standInLogin({ id: ANCHOR, role: 'admin', adminMember: true, isOwner: true });
  standInLogin({ id: MEMBER, role: 'member' });
  const { buildAppFrameTicket, buildCanvasFrameTicket } = await import('@/lib/auth/tokens');
  canvasTicket = (o) =>
    `t=${encodeURIComponent(
      buildCanvasFrameTicket({ ownerId: ANCHOR, presentId: o.presentId ?? CANVAS, ...o }),
    )}`;
  appTicket = (o) =>
    `t=${encodeURIComponent(buildAppFrameTicket({ ownerId: ANCHOR, appId: o.appId ?? CANVAS, ...o }))}`;
});

beforeEach(() => {
  h.adminActive = true;
  h.memberActive = true;
  h.rendered.length = 0;
  h.viewers.length = 0;
  h.asked.length = 0;
  h.holdsBox = true;
});

const frame = async (path: string, query: string | null, method = 'GET') => {
  const res = await runRoute(null, method, query ? `${path}?${query}` : path);
  return { status: res.status, body: await res.text() };
};

describe('GET /api/presents/:id/frame through the pipeline', () => {
  const path = `/api/presents/${CANVAS}/frame`;

  it("an Admin user's canvas ticket opens the latest save", async () => {
    expect(await frame(path, canvasTicket({ actorId: ANCHOR }))).toEqual({
      status: 200,
      body: '<!doctype html>',
    });
    expect(h.rendered).toHaveLength(1);
    // A frame ticket on a GET only: a HEAD is the gate's 401.
    expect((await frame(path, canvasTicket({ actorId: ANCHOR }), 'HEAD')).status).toBe(401);
  });

  it("a member's canvas ticket opens it while the login is an active member", async () => {
    expect((await frame(path, canvasTicket({ loginId: MEMBER }))).status).toBe(200);
    h.memberActive = false;
    expect(await frame(path, canvasTicket({ loginId: MEMBER }))).toEqual({
      status: 401,
      body: 'member session required',
    });
  });

  it("refuses another canvas's ticket, an inactive admin, and an app's ticket", async () => {
    expect(await frame(path, canvasTicket({ presentId: OTHER, actorId: ANCHOR }))).toEqual({
      status: 401,
      body: 'frame ticket required',
    });
    h.adminActive = false;
    expect(await frame(path, canvasTicket({ actorId: ANCHOR }))).toEqual({
      status: 401,
      body: 'admin session required',
    });
    h.adminActive = true;
    // An open link's canvas ticket opens the link's frame only.
    expect(await frame(path, canvasTicket({ shareId: 'share-1' }))).toEqual({
      status: 401,
      body: 'frame ticket required',
    });
    // An app's ticket for the same id is no canvas ticket: the caller is null.
    expect(await frame(path, appTicket({ actorId: ANCHOR }))).toEqual({
      status: 401,
      body: 'frame ticket required',
    });
    expect(h.rendered).toEqual([]);
  });

  it("a canvas's ticket never opens an app frame", async () => {
    const res = await frame(`/api/apps/${CANVAS}/frame`, canvasTicket({ actorId: ANCHOR }));
    expect(res).toEqual({ status: 401, body: 'frame ticket required' });
  });

  it('a canvas ticket lives 30 seconds (it sits in a URL the canvas can read)', async () => {
    const query = canvasTicket({ actorId: ANCHOR });
    vi.useFakeTimers({ now: Date.now() + 31_000, toFake: ['Date'] });
    try {
      const res = await frame(path, query);
      expect(res.status).toBe(401);
    } finally {
      vi.useRealTimers();
    }
    expect(h.rendered).toEqual([]);
  });

  it("an invalid ticket, or none: the gate's 401, before the handler", async () => {
    for (const query of ['t=not-a-ticket', null]) {
      const res = await frame(path, query);
      expect(res.status, String(query)).toBe(401);
      expect(JSON.parse(res.body), String(query)).toMatchObject({ error: 'unauthorized' });
    }
    expect(h.rendered).toEqual([]);
  });
});

describe("a linked box's canvas, GET /api/shared/:peer/presents/:id/frame", () => {
  const path = `/api/shared/${BOX}/presents/${CANVAS}/frame`;
  const key = `${BOX}.${WS}.${CANVAS}`;

  it('opens for its own ticket, read again as the login, with a stylesheet made here', async () => {
    const res = await frame(path, canvasTicket({ presentId: key, loginId: MEMBER }));
    expect(res).toEqual({ status: 200, body: '<!doctype html>' });
    expect(h.viewers).toEqual([{ login: MEMBER }]);
    expect(h.asked).toEqual([
      { peer: BOX, tool: 'present_get', args: { id: CANVAS, source: true }, ws: WS },
    ]);
    expect(h.rendered).toMatchObject([{ owner: ANCHOR, canvas: { css: 'made here', rev: 7 } }]);
    // The whole box, no one workspace of it.
    const all = canvasTicket({ presentId: `${BOX}..${CANVAS}`, actorId: ANCHOR });
    expect((await frame(path, all)).status).toBe(200);
    expect(h.asked[1]).toMatchObject({ ws: undefined });
  });

  it("refuses a ticket of this box's canvas, of another box, canvas or app", async () => {
    const wrong = [
      canvasTicket({ actorId: ANCHOR }),
      canvasTicket({ presentId: `${OTHER}.${WS}.${CANVAS}`, actorId: ANCHOR }),
      canvasTicket({ presentId: `${BOX}.${WS}.${OTHER}`, actorId: ANCHOR }),
      canvasTicket({ presentId: `${key}.${CANVAS}`, actorId: ANCHOR }),
      canvasTicket({ presentId: key, shareId: 'share-1' }),
      appTicket({ appId: key, actorId: ANCHOR }),
    ];
    for (const query of wrong) {
      expect(await frame(path, query)).toEqual({ status: 401, body: 'frame ticket required' });
    }
    // And its own ticket opens no canvas of this box.
    const local = `/api/presents/${CANVAS}/frame`;
    const own = canvasTicket({ presentId: key, actorId: ANCHOR });
    expect(await frame(local, own)).toEqual({ status: 401, body: 'frame ticket required' });
    expect(h.asked).toEqual([]);
    expect(h.rendered).toEqual([]);
  });

  it('closes when the login ends, or its workspaces no longer hold the box', async () => {
    const query = canvasTicket({ presentId: key, loginId: MEMBER });
    h.memberActive = false;
    expect(await frame(path, query)).toEqual({ status: 401, body: 'member session required' });
    h.memberActive = true;
    h.holdsBox = false;
    expect(await frame(path, query)).toEqual({ status: 404, body: 'not found' });
    expect(h.rendered).toEqual([]);
  });

  it('no ticket, or a HEAD: the gate refuses, before the handler', async () => {
    expect((await frame(path, null)).status).toBe(401);
    const own = canvasTicket({ presentId: key, actorId: ANCHOR });
    expect((await frame(path, own, 'HEAD')).status).toBe(401);
    expect(h.asked).toEqual([]);
  });
});

describe('POST /api/shared/:peer/presents/:id/frame-ticket', () => {
  const mint = async (login: string, peer = BOX, query = `?ws=${WS}`, id = CANVAS) => {
    const path = `/api/shared/${peer}/presents/${id}/frame-ticket${query}`;
    const res = await runRoute(login, 'POST', path);
    return { status: res.status, body: (await res.json()) as { ticket?: string; rev?: number } };
  };

  it('its ticket opens that canvas, for an Admin user and for a member', async () => {
    for (const login of [ANCHOR, MEMBER]) {
      const { status, body } = await mint(login);
      expect(status).toBe(200);
      expect(body).toMatchObject({ rev: 7, assets: [] });
      const query = `t=${encodeURIComponent(body.ticket!)}`;
      expect((await frame(`/api/shared/${BOX}/presents/${CANVAS}/frame`, query)).status).toBe(200);
      expect(h.viewers).toContainEqual({ login });
      expect((await frame(`/api/presents/${CANVAS}/frame`, query)).status).toBe(401);
    }
  });

  it('none for a box the login does not hold, a canvas it does not share, a bad ws', async () => {
    expect((await mint(MEMBER, OTHER)).status).toBe(404);
    expect((await mint(MEMBER, BOX, '?ws=..')).status).toBe(400);
    expect(h.asked).toEqual([]);
    const gone = await mint(MEMBER, BOX, `?ws=${WS}`, OTHER);
    expect(gone.status).toBe(502);
    expect(gone.body.ticket).toBeUndefined();
  });
});
