/**
 * makeBoxLogin (docs/federation.md, "Shared workspaces: a box is a user"):
 * the box login is an ordinary member login under the box domain, with a
 * random password nobody is shown, in no workspace, and its create is
 * audited as a user.create naming it a box.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isBoxLogin } from '@mantle/client-types/box-login';

const h = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  hashed: [] as string[],
  audits: [] as Record<string, unknown>[],
}));

vi.mock('@/lib/auth', () => ({
  hashLoginPassword: vi.fn(async (pw: string) => {
    h.hashed.push(pw);
    return `hash:${pw.length}`;
  }),
}));
vi.mock('@/lib/login-create', () => ({
  insertLoginWithWorkspaces: vi.fn(async (row: Record<string, unknown>) => {
    h.rows.push(row);
  }),
}));
vi.mock('@/lib/audit', () => ({
  auditFireAndForget: vi.fn((e: Record<string, unknown>) => h.audits.push(e)),
  requestMetaFrom: () => ({}),
}));

const BY = { id: '11111111-1111-4111-8111-111111111111', email: 'admin@example.invalid' };
const req = () => new Request('http://localhost/api/peers', { method: 'POST' });

describe('makeBoxLogin', () => {
  beforeEach(() => {
    h.rows = [];
    h.hashed = [];
    h.audits = [];
  });

  it('makes a member login under the box domain, named after the peer', async () => {
    const { makeBoxLogin } = await import('./peer-box-login');
    const { loginId } = await makeBoxLogin('  Wiki box  ', BY, req());
    expect(h.rows).toHaveLength(1);
    const row = h.rows[0]!;
    expect(row.id).toBe(loginId);
    expect(isBoxLogin(row.email as string)).toBe(true);
    expect(row.email).toContain(loginId);
    expect(row.role).toBe('member');
    expect(row.isOwner).toBe(false);
    expect(row.contactId).toBeNull();
    expect(row.displayName).toBe('Wiki box');
  });

  it('hashes a long random password and never returns it', async () => {
    const { makeBoxLogin } = await import('./peer-box-login');
    const a = await makeBoxLogin('A', BY, req());
    await makeBoxLogin('B', BY, req());
    expect(h.hashed).toHaveLength(2);
    expect(h.hashed[0]!.length).toBeGreaterThanOrEqual(43);
    expect(h.hashed[0]).not.toBe(h.hashed[1]);
    expect(Object.keys(a)).toEqual(['loginId']);
  });

  it('falls back to a name when the peer has none, and audits the create', async () => {
    const { makeBoxLogin } = await import('./peer-box-login');
    const { loginId } = await makeBoxLogin('   ', BY, req());
    expect(h.rows[0]!.displayName).toBe('Linked box');
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      actorId: BY.id,
      action: 'user.create',
      path: '/api/peers',
      detail: { targetId: loginId, role: 'member', box: true },
    });
  });
});
