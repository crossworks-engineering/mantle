/**
 * The frame of a trial run of a linked box's app: it opens for the login its
 * ticket names, for that app of that box, while the trial lives.
 */
import { describe, expect, it, vi } from 'vitest';

const PEER = 'aaaaaaaa-0000-4000-8000-000000000001';
const APP = 'aaaaaaaa-0000-4000-8000-000000000002';
let ticket: Record<string, unknown> | null = null;
const lookedUp: unknown[] = [];

vi.mock('@/lib/auth', () => ({
  frameTicketCaller: () => ticket,
  adminLoginActive: async (id: string) => id === 'admin',
  memberLoginActive: async (id: string) => id === 'member',
}));
vi.mock('@mantle/content/app-trial', () => ({
  APP_TRIAL_VIEWER: { id: 'u_preview', name: 'Preview', kind: 'member' },
  appTrial: (login: string, key: string) => {
    lookedUp.push([login, key]);
    return login === 'member' ? { code: 'x', css: '' } : null;
  },
}));
vi.mock('@/lib/app-frame', () => ({
  renderAppFrame: async (_req: Request, _build: unknown, opts: unknown) => Response.json(opts),
}));
import { GET } from '@/app/api/shared/[peer]/apps/[id]/frame/route';
import { sharedAppKey } from './shared-app-trial';

const open = (peer = PEER, id = APP) =>
  GET(new Request('http://box/x?t=1'), { params: Promise.resolve({ peer, id }) });

describe('GET /api/shared/:peer/apps/:id/frame', () => {
  it('opens the trial of the login that the ticket names, and names nobody real', async () => {
    ticket = { ownerId: 'o', appId: sharedAppKey(PEER, APP), loginId: 'member' };
    const res = await open();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      resolvedViewer: { id: 'u_preview', name: 'Preview', kind: 'member' },
    });
    expect(lookedUp.at(-1)).toEqual(['member', sharedAppKey(PEER, APP)]);
  });

  it('refuses any other ticket, and an ended trial', async () => {
    const good = { ownerId: 'o', appId: sharedAppKey(PEER, APP) };
    for (const t of [
      null,
      // An app of this box, another box, another app.
      { ownerId: 'o', appId: APP, loginId: 'member' },
      { ...good, appId: sharedAppKey(APP, APP), loginId: 'member' },
      { ...good, appId: sharedAppKey(PEER, PEER), loginId: 'member' },
      // A link's, an ended login's, a client's.
      { ...good, shareId: 's' },
      { ...good, loginId: 'gone' },
      { ...good, loginId: 'member', clientEpoch: 1 },
    ]) {
      ticket = t;
      expect((await open()).status).toBe(401);
    }
    ticket = { ...good, actorId: 'admin' };
    expect((await open()).status).toBe(404);
  });
});
