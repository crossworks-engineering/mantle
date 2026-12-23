/**
 * The push of a messenger line (message-push.ts): one login, its own
 * devices, its own settings; nothing when the chat was read in the meantime.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  sent: [] as { devices: string[]; t: string; b: string; deepLink: string; key: string }[],
  text: null as null | { title: string; body: string; forMe: boolean },
  prefs: { messages: 'all' as 'all' | 'mentions' | 'off', messagePreview: true },
}));

vi.mock('@mantle/content/messenger', () => ({
  messengerParticipantLogins: async () => [],
  messengerPushText: async () => h.text && { ownerId: 'owner', seq: 4, ...h.text },
}));
vi.mock('./store', () => ({
  getPushInstance: async () => ({ instanceToken: 't', relayUrl: 'https://relay.example' }),
  listAdminSubscriptions: async (_o: string, w: { loginId: string }) =>
    w.loginId === 'admin' ? [{ id: 'd-admin' }] : [],
  listLoginSubscriptions: async (_o: string, loginId: string) =>
    loginId === 'ann' ? [{ id: 'd-ann' }] : [],
  getLoginMessagePrefs: async () => h.prefs,
}));
vi.mock('./notify', () => ({
  sendToDevices: async (
    _i: unknown,
    devices: { id: string }[],
    c: { t: string; b: string; deepLink: string },
    key: string,
  ) => {
    h.sent.push({ devices: devices.map((d) => d.id), t: c.t, b: c.b, deepLink: c.deepLink, key });
    return { delivered: devices.length, dropped: 0 };
  },
}));

const { pushMessage } = await import('./message-push');
const push = (loginId: string) => pushMessage({ kind: 'message', loginId, conversationId: 'c1' });

beforeEach(() => {
  h.sent.length = 0;
  h.text = { title: 'Bob', body: 'The **pump** is back.', forMe: true };
  h.prefs = { messages: 'all', messagePreview: true };
});

describe('the push of a messenger line', () => {
  it("rings an Admin's and a member's own phone, with the author, the text and the chat", async () => {
    for (const [login, device] of [
      ['admin', 'd-admin'],
      ['ann', 'd-ann'],
    ] as const) {
      expect(await push(login)).toEqual({ attempted: 1, delivered: 1, dropped: 0 });
      expect(h.sent.pop()).toEqual({
        devices: [device],
        t: 'Bob',
        b: 'The pump is back.',
        deepLink: '/chats/c1',
        key: 'message:c1',
      });
    }
  });

  it('rings nothing for a chat read in the meantime, or a login with no phone', async () => {
    expect((await push('cid')).skipped).toBe('no_devices');
    h.text = null;
    expect((await push('ann')).skipped).toBe('no_message');
    expect(h.sent).toEqual([]);
  });

  it("holds to the login's settings: off, mentions only, no text on the lock screen", async () => {
    h.prefs = { messages: 'off', messagePreview: true };
    expect((await push('ann')).skipped).toBe('disabled');
    h.prefs = { messages: 'mentions', messagePreview: false };
    h.text!.forMe = false;
    expect((await push('ann')).skipped).toBe('disabled');
    expect(h.sent).toEqual([]);
    h.text!.forMe = true;
    await push('ann');
    expect(h.sent[0]!.b).toBe('New message');
  });
});
