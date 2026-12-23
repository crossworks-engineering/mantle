// The push of a messenger line (login_notice kind 'message'; migrations 0335
// and 0422): one push to one login about one chat with lines it has not
// read, on that login's own devices, an Admin's too. The handler gathers a
// chat's lines first (login-notice-handler.ts), so a chat that is open is
// read by then and rings nothing. The trigger leaves out the author and a
// muted chat. With `messages: 'mentions'` a group line rings only for a
// mention; with message_preview off the text stays off the lock screen. No
// LLM work.

import type { LoginNotice } from '@mantle/content';
import { messengerPushText } from '@mantle/content/messenger';
import { markdownPreview } from '@mantle/content-core/markdown-to-text';
import { clip } from './announcement-push';
import { sendToDevices, type PushResult } from './notify';
import {
  getLoginMessagePrefs,
  getPushInstance,
  listAdminSubscriptions,
  listLoginSubscriptions,
} from './store';

const skipped = (reason: NonNullable<PushResult['skipped']>): PushResult => ({
  attempted: 0,
  delivered: 0,
  dropped: 0,
  skipped: reason,
});

export async function pushMessage(
  n: Extract<LoginNotice, { kind: 'message' }>,
  now = Date.now(),
): Promise<PushResult> {
  const instance = await getPushInstance();
  if (!instance) return skipped('not_connected');
  const m = await messengerPushText(n.loginId, n.conversationId);
  if (!m) return skipped('no_message');
  const prefs = await getLoginMessagePrefs(n.loginId);
  if (prefs.messages === 'off' || (prefs.messages === 'mentions' && !m.forMe)) {
    return skipped('disabled');
  }
  // One of the two lists is empty: a login is an Admin user or a member.
  const devices = [
    ...(await listAdminSubscriptions(m.ownerId, { loginId: n.loginId })),
    ...(await listLoginSubscriptions(m.ownerId, n.loginId)),
  ];
  if (devices.length === 0) return skipped('no_devices');
  const link = `/chats/${n.conversationId}`;
  const r = await sendToDevices(
    instance,
    devices,
    {
      v: 1,
      t: clip(m.title, 80),
      b: prefs.messagePreview ? clip(markdownPreview(m.body, 180), 180) : 'New message',
      deepLink: link,
      itemLink: link,
      ts: now,
    },
    `message:${n.conversationId}`,
    { opaqueFor: n.loginId },
  );
  return { attempted: devices.length, ...r };
}
