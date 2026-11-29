/**
 * WHO a push goes to, on a real migrated Postgres, through the real store and
 * the real send path (only the relay, the sealing and the brain-wide
 * singletons are stood in). This is the gate for members and clients on the
 * phone app (migration mobile_roles_push):
 *
 *  - the owner's assistant teaser, an approval and a "needs you" notice go to
 *    the devices of ACTIVE ADMIN logins and to no other device: a member's
 *    device and a client's device, enrolled and live, never receive one;
 *  - an agent assigned to one admin pushes to that admin only;
 *  - a member's or a client's own push goes to that ONE login's devices,
 *    and only while the token that enrolled the device is live;
 *  - one phone belongs to one login, and a signed-out token takes its
 *    devices with it.
 *
 * Before mobile_roles_push pushOutbound and pushApproval listed every device of the brain.
 *   MANTLE_TEST_DATABASE_URL=postgres://… pnpm vitest run server/web/lib/push/push-targeting.db.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asSuperuser, ensureAdminUsers, superuserClient } from '@mantle/db/test-support';

const URL = process.env.MANTLE_TEST_DATABASE_URL;

const h = vi.hoisted(() => ({
  /** Every relay send: the routing token it was aimed at. */
  sent: [] as string[],
  /** What was sealed, by public key. */
  sealed: [] as Array<{ publicKey: string; payload: Record<string, unknown> }>,
  alerts: [] as unknown[],
}));

// The relay and the sealing: record instead of sending.
vi.mock('./relay-client', () => ({
  relayNotify: vi.fn(async (_url: string, _token: string, args: { routingToken: string }) => {
    h.sent.push(args.routingToken);
    return { ok: true, status: 200 };
  }),
  relayDeleteDevice: vi.fn(async () => true),
  registerInstance: vi.fn(),
}));
vi.mock('./seal', () => ({
  sealToDevice: vi.fn(async (publicKey: string, plaintext: string) => {
    h.sealed.push({ publicKey, payload: JSON.parse(plaintext) as Record<string, unknown> });
    return 'ciphertext';
  }),
  // The devices here carry stand-in keys; what is under test is who gets one.
  publicKeyValid: () => true,
}));
// The brain-wide singletons (one row per database, shared by every test
// file): stood in. Everything about DEVICES is the real store.
vi.mock('./store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./store')>()),
  getPushInstance: async () => ({
    instanceToken: 'itok',
    relayInstanceId: 'iid',
    relayUrl: 'https://relay.example.invalid',
  }),
  getPushPrefs: async () => ({ assistantMessages: true, approvals: true }),
}));
vi.mock('@mantle/tools', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  countPending: async () => 1,
  listPendingCalls: async () => [],
}));
vi.mock('@mantle/content', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadProfilePreferences: async () => ({ reminderChannel: 'mobile' }),
  loadProviderAlerts: async () => h.alerts,
}));

describe.skipIf(!URL)('push targeting: who a push goes to', () => {
  let m: typeof import('@mantle/db');
  let sql: Parameters<typeof m.ensureViewerRoles>[0];
  let store: typeof import('./store');
  let notify: typeof import('./notify');
  let loginNotify: typeof import('./login-notify');
  const tag = `ptarget-${randomUUID().slice(0, 8)}`;
  const brain = randomUUID();
  const otherBrain = randomUUID();
  const admin1 = randomUUID(); // a device from before mobile_roles_push (no token on record)
  const admin2 = randomUUID(); // a device with a live token
  const admin3 = randomUUID(); // a device whose token was revoked
  const goneAdmin = randomUUID(); // deactivated
  const member = randomUUID();
  const client = randomUUID();
  // The brain is a login row of its own (agents name their owner by FK).
  const logins = [brain, admin1, admin2, admin3, goneAdmin, member, client];
  const agentAll = randomUUID();
  const agentOfAdmin2 = randomUUID();
  const rt = (label: string) => `${tag}-${label}`;

  const token = async (login: string, opts: { revoked?: boolean; expired?: boolean } = {}) => {
    const id = randomUUID();
    await sql`insert into mobile_tokens (id, user_id, label, expires_at, revoked_at)
              values (${id}, ${login}, ${tag},
                      ${opts.expired ? sql`now() - interval '1 minute'` : sql`now() + interval '30 days'`},
                      ${opts.revoked ? sql`now()` : null})`;
    return id;
  };
  const device = (owner: string, login: string | null, label: string, tokenId: string | null) =>
    sql`insert into push_subscriptions
          (owner_id, login_id, token_id, routing_token, public_key, platform, label)
        values (${owner}, ${login}, ${tokenId}, ${rt(label)}, ${`pk-${label}`}, 'ios', ${label})`;
  const labels = (rows: Array<{ label: string | null }>) => rows.map((r) => r.label).sort();
  const sentTo = () => [...h.sent].sort();

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    process.env.MANTLE_MASTER_KEY ??= 'mantle-viewer-test-key';
    // A member's push key is a keyed hash under a key derived from it.
    process.env.SESSION_SECRET ??= 'push-targeting-db-test-secret-at-least-32-chars';
    m = await import('@mantle/db');
    sql = (m.systemDb as unknown as { $client: typeof sql }).$client;
    await m.ensureViewerRoles(sql, process.env.MANTLE_MASTER_KEY);
    store = await import('./store');
    notify = await import('./notify');
    loginNotify = await import('./login-notify');
    for (const [id, role] of [
      [brain, 'admin'],
      [admin1, 'admin'],
      [admin2, 'admin'],
      [admin3, 'admin'],
      [goneAdmin, 'admin'],
      [member, 'member'],
      [client, 'member'], // a second member (until W8a a client login)
    ] as const) {
      await asSuperuser()`insert into auth.users (id, email, password_hash, role)
                values (${id}, ${`${tag}-${id.slice(0, 8)}@example.invalid`}, 'x', ${role})`;
    }
    await sql`update auth.users set disabled_at = now() where id = ${goneAdmin}`;
    // An admin is a user of the Admin workspace (membership decides, S8b),
    // seated on the superuser's own client (the app pools only read the
    // workspace tables under the runtime role).
    const su = superuserClient(URL!);
    try {
      await ensureAdminUsers(su, [admin1, admin2, admin3, goneAdmin]);
    } finally {
      await su.end();
    }
    await device(brain, admin1, 'admin1-legacy', null);
    await device(brain, admin2, 'admin2-live', await token(admin2));
    await device(brain, admin3, 'admin3-revoked', await token(admin3, { revoked: true }));
    await device(brain, goneAdmin, 'gone-admin', await token(goneAdmin));
    await device(brain, member, 'member-live', await token(member));
    await device(brain, client, 'client-live', await token(client));
    await device(brain, null, 'no-login', null);
    await device(otherBrain, admin1, 'other-brain', null);

    await sql`insert into agents (id, owner_id, slug, name, model, system_prompt) values
      (${agentAll}, ${brain}, ${`${tag}-all`}, 'Ada', 'test/model', 'x'),
      (${agentOfAdmin2}, ${brain}, ${`${tag}-own`}, 'Own', 'test/model', 'x')`;
    await sql`update agents set assigned_user_id = ${admin2}, assigned_at = now()
              where id = ${agentOfAdmin2}`;
    for (const agent of [agentAll, agentOfAdmin2]) {
      await sql`insert into assistant_messages (owner_id, agent_id, direction, text, status)
                values (${brain}, ${agent}, 'outbound', 'OWNER SECRET: the quarterly numbers', 'complete')`;
    }
  }, 120_000);

  afterAll(async () => {
    if (!sql) return;
    await sql`delete from push_subscriptions where routing_token like ${`${tag}-%`}`;
    await sql`delete from assistant_messages where owner_id = ${brain}`;
    await sql`delete from agents where owner_id = ${brain}`;
    await sql`delete from mobile_tokens where user_id in ${sql(logins)}`;
    await sql`delete from push_login_prefs where login_id in ${sql(logins)}`;
    await sql`delete from spaces where login_id in ${sql(logins)}`;
    for (const id of logins) await sql`delete from auth.users where id = ${id}`;
    await m.closeDb();
  });

  beforeEach(() => {
    h.sent = [];
    h.sealed = [];
  });

  const ADMIN_DEVICES = [rt('admin1-legacy'), rt('admin2-live')].sort();

  it('the store offers no list of every device on the memory core to send to', () => {
    expect(Object.keys(store)).not.toContain('listSubscriptions');
  });

  it("the owner's assistant teaser goes to active admin devices only", async () => {
    const res = await notify.pushOutbound(brain, `${tag}-all`);
    expect(res).toMatchObject({ attempted: 2, delivered: 2 });
    expect(sentTo()).toEqual(ADMIN_DEVICES);
    // The gate: a member device and a client device, both enrolled and
    // live, never receive the owner's teaser.
    expect(h.sent).not.toContain(rt('member-live'));
    expect(h.sent).not.toContain(rt('client-live'));
    expect(h.sealed.map((s) => s.publicKey).sort()).toEqual(['pk-admin1-legacy', 'pk-admin2-live']);
    expect(h.sealed.every((s) => String(s.payload.b).includes('OWNER SECRET'))).toBe(true);
    // Multi-login routing: each device's payload names this brain and the
    // login THAT device was enrolled for (never another admin's).
    const [row] = await sql`select brain_id::text as id from brain_identity`;
    const routing = h.sealed
      .map((s) => [s.publicKey, s.payload.brainId, s.payload.loginId])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(routing).toEqual([
      ['pk-admin1-legacy', row!.id, admin1],
      ['pk-admin2-live', row!.id, admin2],
    ]);
  });

  it('an agent assigned to one admin pushes to that admin only', async () => {
    const res = await notify.pushOutbound(brain, `${tag}-own`);
    expect(res).toMatchObject({ attempted: 1, delivered: 1 });
    expect(sentTo()).toEqual([rt('admin2-live')]);
    // The assigned login is no longer an active admin: nobody, never "everyone".
    await sql`update auth.users set disabled_at = now() where id = ${admin2}`;
    h.sent = [];
    expect((await notify.pushOutbound(brain, `${tag}-own`)).skipped).toBe('no_devices');
    expect(h.sent).toEqual([]);
    await sql`update auth.users set disabled_at = null where id = ${admin2}`;
  });

  it('an approval goes to active admin devices only', async () => {
    const res = await notify.pushApproval(brain);
    expect(res).toMatchObject({ attempted: 2, delivered: 2 });
    expect(sentTo()).toEqual(ADMIN_DEVICES);
  });

  it('a "needs you" notice goes to active admin devices only', async () => {
    h.alerts = [
      {
        subject: 'embedding',
        code: 'quota',
        permanent: true,
        reason: 'The provider account has no credits or quota left.',
        provider: null,
        model: null,
        since: new Date().toISOString(),
        paused: true,
        nextProbeAt: null,
        waiting: 0,
      },
    ];
    const res = await notify.pushNeedsYou(brain, new Set());
    expect(res).toMatchObject({ attempted: 2, delivered: 2 });
    expect(sentTo()).toEqual(ADMIN_DEVICES);
  });

  it('lists for a member or a client only its own live devices', async () => {
    expect(labels(await store.listLoginSubscriptions(brain, member))).toEqual(['member-live']);
    expect(labels(await store.listLoginSubscriptions(brain, client))).toEqual(['client-live']);
    // An admin is never a target of a login push, whatever its devices.
    for (const admin of [admin1, admin2, admin3]) {
      expect(await store.listLoginSubscriptions(brain, admin)).toEqual([]);
    }
    // Another brain's id lists nothing.
    expect(await store.listLoginSubscriptions(otherBrain, member)).toEqual([]);
  });

  it("a member's own push reaches that member's device and no other", async () => {
    const res = await loginNotify.pushToLogin({
      loginId: member,
      role: 'member',
      ownerId: brain,
      kind: 'chat',
      title: 'Tess',
      body: 'for the member',
      deepLink: '/portal/chat',
      collapseKey: 'chat',
    });
    expect(res).toMatchObject({ attempted: 1, delivered: 1 });
    expect(h.sent).toEqual([rt('member-live')]);
    h.sent = [];
    await loginNotify.pushToLogin({
      loginId: client,
      role: 'member',
      ownerId: brain,
      kind: 'review',
      title: 'Returned',
      body: 'for the client',
      deepLink: '/portal/items/x',
      collapseKey: 'review:x',
    });
    expect(h.sent).toEqual([rt('client-live')]);
  });

  it('a login toggle switches its own kind off, and nobody else', async () => {
    await store.updateLoginPushPrefs(member, { chatReplies: false });
    const chat = {
      role: 'member' as const,
      ownerId: brain,
      kind: 'chat' as const,
      title: 't',
      body: 'b',
      deepLink: '/portal/chat',
      collapseKey: 'chat',
    };
    expect((await loginNotify.pushToLogin({ ...chat, loginId: member })).skipped).toBe('disabled');
    expect(
      (await loginNotify.pushToLogin({ ...chat, loginId: client, role: 'member' })).delivered,
    ).toBe(1);
    expect(await store.getLoginPushPrefs(member)).toEqual({
      chatReplies: false,
      reviewResults: true,
    });
    await store.updateLoginPushPrefs(member, { chatReplies: true });
  });

  it('a device is pushed to only while the token that enrolled it is live', async () => {
    const [row] = await sql<{ token_id: string }[]>`
      select token_id from push_subscriptions where routing_token = ${rt('member-live')}`;
    const tokenId = row!.token_id;
    const listed = async () => labels(await store.listLoginSubscriptions(brain, member));

    await sql`update mobile_tokens set revoked_at = now() where id = ${tokenId}`;
    expect(await listed()).toEqual([]);
    await sql`update mobile_tokens set revoked_at = null, expires_at = now() - interval '1 second'
              where id = ${tokenId}`;
    expect(await listed()).toEqual([]);
    await sql`update mobile_tokens set expires_at = now() + interval '30 days' where id = ${tokenId}`;
    expect(await listed()).toEqual(['member-live']);

    // A device with no token on record (never possible through the routes
    // for a member), or with another login's token: not listed.
    await sql`update push_subscriptions set token_id = null where routing_token = ${rt('member-live')}`;
    expect(await listed()).toEqual([]);
    const foreign = await token(client);
    await sql`update push_subscriptions set token_id = ${foreign}
              where routing_token = ${rt('member-live')}`;
    expect(await listed()).toEqual([]);
    await sql`update push_subscriptions set token_id = ${tokenId}
              where routing_token = ${rt('member-live')}`;
    expect(await listed()).toEqual(['member-live']);

    // A deactivated member: nothing, though the token row is still live.
    await sql`update auth.users set disabled_at = now() where id = ${member}`;
    expect(await listed()).toEqual([]);
    await sql`update auth.users set disabled_at = null where id = ${member}`;
  });

  it("an admin's settings list never shows a member's or a client's device", async () => {
    const list = labels(await store.listAdminDeviceList(brain));
    expect(list).toEqual(
      ['admin1-legacy', 'admin2-live', 'admin3-revoked', 'gone-admin', 'no-login'].sort(),
    );
    expect(labels(await store.listOwnDevices(member))).toEqual(['member-live']);
    expect(labels(await store.listOwnDevices(client))).toEqual(['client-live']);
  });

  it('one phone belongs to one login: enrolling its routing token again replaces the row', async () => {
    const phone = rt('shared-phone');
    const first = await store.insertSubscription({
      ownerId: brain,
      loginId: member,
      tokenId: await token(member),
      routingToken: phone,
      publicKey: 'pk-phone',
      platform: 'android',
      label: 'shared-phone',
    });
    // The same phone, now signed in as the client.
    const second = await store.insertSubscription({
      ownerId: brain,
      loginId: client,
      tokenId: await token(client),
      routingToken: phone,
      publicKey: 'pk-phone',
      platform: 'android',
      label: 'shared-phone',
    });
    // The same row, now the client's (the enrol is an upsert on the token).
    expect(second.id).toBe(first.id);
    const rows = await sql<{ login_id: string }[]>`
      select login_id from push_subscriptions where routing_token = ${phone}`;
    expect(rows.map((r) => r.login_id)).toEqual([client]);
    expect(labels(await store.listLoginSubscriptions(brain, member))).toEqual(['member-live']);
    // A login removes only its own device.
    expect(await store.deleteOwnSubscription(member, second.id)).toBeNull();
    expect(await store.deleteOwnSubscription(client, second.id)).toBe(phone);
  });

  it('one phone, three logins of this memory core: each Connect is its own row, each login gets its own pushes', async () => {
    // Multi-login (contract v1.1). The relay mints a NEW routing token on
    // every /enroll (mantle-push src/lib/store.ts createDevice: 32 random
    // bytes, no lookup by OS push token), and the app enrols on every
    // Connect. So the admin, a test member and a test client signed in on
    // one phone (one OS push token, one device key) are three rows, and none
    // steals another's.
    const key = 'pk-one-phone';
    const adminTok = await token(admin2);
    const memberTok = await token(member);
    const clientTok = await token(client);
    const enrol = (loginId: string, tokenId: string, label: string) =>
      store.insertSubscription({
        ownerId: brain,
        loginId,
        tokenId,
        routingToken: rt(label),
        publicKey: key,
        platform: 'ios',
        label,
      });
    try {
      const a = await enrol(admin2, adminTok, 'one-phone-admin');
      const m = await enrol(member, memberTok, 'one-phone-member');
      const c = await enrol(client, clientTok, 'one-phone-client');
      expect(new Set([a.id, m.id, c.id]).size).toBe(3);
      const rows = await sql<{ login_id: string }[]>`
        select login_id from push_subscriptions where public_key = ${key} order by label`;
      expect(rows.map((r) => r.login_id)).toEqual([admin2, client, member]);

      const brainRow = (await sql`select brain_id::text as id from brain_identity`)[0]!;
      const toPhone = () =>
        h.sealed
          .filter((x) => x.publicKey === key)
          .map((x) => [x.payload.brainId, x.payload.loginId]);

      // The owner teaser: the admin's row on this phone, never the member's
      // or the client's, though they share the phone and the key.
      await notify.pushOutbound(brain, `${tag}-own`);
      expect(h.sent).toEqual(expect.arrayContaining([rt('one-phone-admin')]));
      expect(h.sent).not.toContain(rt('one-phone-member'));
      expect(h.sent).not.toContain(rt('one-phone-client'));
      expect(toPhone()).toEqual([[brainRow.id, admin2]]);

      // The member's reply: the member's row only, naming the member.
      h.sent = [];
      h.sealed = [];
      await loginNotify.pushToLogin({
        loginId: member,
        role: 'member',
        ownerId: brain,
        kind: 'chat',
        title: 'Tess',
        body: 'for the member',
        deepLink: '/portal/chat',
        collapseKey: 'chat',
      });
      expect(h.sent.sort()).toEqual([rt('member-live'), rt('one-phone-member')].sort());
      expect(toPhone()).toEqual([[brainRow.id, member]]);

      // The client's review result: the client's row only, naming the client.
      h.sent = [];
      h.sealed = [];
      await loginNotify.pushToLogin({
        loginId: client,
        role: 'member',
        ownerId: brain,
        kind: 'review',
        title: 'Returned',
        body: 'for the client',
        deepLink: '/portal/items/x',
        collapseKey: 'review:x',
      });
      expect(h.sent.sort()).toEqual([rt('client-live'), rt('one-phone-client')].sort());
      expect(toPhone()).toEqual([[brainRow.id, client]]);

      // The member signs out on the phone: its row goes, the admin's and the
      // client's stay.
      expect(await store.deleteTokenSubscriptions(memberTok)).toEqual([rt('one-phone-member')]);
      const left = await sql<{ login_id: string }[]>`
        select login_id from push_subscriptions where public_key = ${key} order by label`;
      expect(left.map((r) => r.login_id)).toEqual([admin2, client]);
    } finally {
      await sql`delete from push_subscriptions where public_key = ${key}`;
    }
  });

  it('two enrols of one routing token at once leave one row', async () => {
    const phone = rt('raced-phone');
    const tokens = await Promise.all([token(member), token(member), token(client)]);
    const results = await Promise.allSettled(
      tokens.map((tokenId, i) =>
        store.insertSubscription({
          ownerId: brain,
          loginId: i === 2 ? client : member,
          tokenId,
          routingToken: phone,
          publicKey: 'pk-raced',
          platform: 'ios',
          label: 'raced-phone',
        }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    const rows = await sql`select id from push_subscriptions where routing_token = ${phone}`;
    expect(rows).toHaveLength(1);
    await sql`delete from push_subscriptions where routing_token = ${phone}`;
    // The index that holds it.
    const [idx] = await sql<{ indexdef: string }[]>`
      select indexdef from pg_indexes where indexname = 'push_subscriptions_routing_token_uq'`;
    expect(idx?.indexdef).toMatch(/UNIQUE/);
  });

  it('a login holds at most ten devices: one more drops the oldest', async () => {
    const jti = await token(client);
    const before = labels(await store.listOwnDevices(client));
    const dropped: string[] = [];
    for (let i = 0; i < store.MAX_DEVICES_PER_LOGIN + 2; i += 1) {
      const r = await store.insertSubscription({
        ownerId: brain,
        loginId: client,
        tokenId: jti,
        routingToken: rt(`cap-${i}`),
        publicKey: 'pk-cap',
        platform: 'android',
        label: `cap-${i}`,
      });
      dropped.push(...r.dropped);
    }
    const now = await sql<{ label: string }[]>`
      select label from push_subscriptions where login_id = ${client} order by created_at, id`;
    expect(now).toHaveLength(store.MAX_DEVICES_PER_LOGIN);
    // The newest ten stay; the client's first device and the first two of
    // this run went, and the caller was told which (for the relay).
    expect(now.map((r) => r.label)).toEqual(
      Array.from({ length: store.MAX_DEVICES_PER_LOGIN }, (_, i) => `cap-${i + 2}`),
    );
    expect(dropped.sort()).toEqual([...before.map((l) => rt(l!)), rt('cap-0'), rt('cap-1')].sort());
    // Another login's devices are never counted or dropped.
    expect(labels(await store.listOwnDevices(member))).toEqual(['member-live']);
    await sql`delete from push_subscriptions where routing_token like ${`${tag}-cap-%`}`;
    await device(brain, client, 'client-live', await token(client));
  });

  it("an admin device whose token expired, or is another login's, gets nothing", async () => {
    const expired = await token(admin2, { expired: true });
    await device(brain, admin2, 'admin2-expired', expired);
    // A row that names admin2 but carries a token of admin1 (never made by
    // the routes): the token is not this login's, so it is not live for it.
    await device(brain, admin2, 'admin2-foreign-token', await token(admin1));
    expect(labels(await store.listAdminSubscriptions(brain))).toEqual(
      ['admin1-legacy', 'admin2-live'].sort(),
    );
    await sql`delete from push_subscriptions
              where routing_token in (${rt('admin2-expired')}, ${rt('admin2-foreign-token')})`;
  });

  it('the worker path: a NOTIFY for a reply reaches that login device, and only it', async () => {
    const { createLoginNoticeHandler } = await import('./login-notice-handler');
    const content = await import('@mantle/content');
    const ts = await import('@mantle/db/test-support');
    const seen: string[] = [];
    let madeAgent = '';
    const handler = createLoginNoticeHandler({ gatherMs: 20, log: () => {} });
    const sub = await sql.listen(content.LOGIN_NOTICE_CHANNEL, (payload: string) => {
      seen.push(payload);
      handler.handle(payload);
    });
    try {
      // The trigger fires on the finished reply in the member's own thread
      // (0269: a row of the member's thread with an assistant).
      const [agentRow] = await sql`insert into agents (owner_id, slug, name, model, system_prompt)
        values (${brain}, ${`${tag}-team`}, 'Team', 'test/model', 'x') returning id::text as id`;
      madeAgent = String(agentRow!.id);
      const row = await content.appendThreadMessage({
        ownerId: brain,
        agentId: madeAgent,
        loginId: member,
        direction: 'outbound',
        text: '## Done\n\nThe **order** is placed.',
      });
      await ts.notifyBarrier(sql, content.LOGIN_NOTICE_CHANNEL, {
        payload: (s) => JSON.stringify({ kind: 'barrier', id: s }),
        seen: (s) => seen.some((p) => p.includes(s)),
      });
      await handler.idle();
      expect(seen.some((p) => p.includes(row.id))).toBe(true);
      // This brain's devices: the member's got it; no admin's, not the client's.
      const mine = h.sent.filter((t) => t.startsWith(`${tag}-`));
      expect(mine).toEqual([rt('member-live')]);
      const payload = h.sealed.find((x) => x.publicKey === 'pk-member-live')!.payload;
      const [brainRow] = await sql`select brain_id::text as id from brain_identity`;
      expect(payload).toMatchObject({
        kind: 'chat',
        b: 'Done The order is placed.',
        deepLink: '/portal/chat',
        brainId: brainRow!.id,
        loginId: member,
      });
    } finally {
      await sub.unlisten();
      await sql`delete from assistant_messages where owner_id = ${brain} and login_id = ${member}`;
      if (madeAgent) await sql`delete from agents where id = ${madeAgent}`;
    }
  });

  it('a token that signs out takes the devices it enrolled with it', async () => {
    const jti = await token(member);
    await store.insertSubscription({
      ownerId: brain,
      loginId: member,
      tokenId: jti,
      routingToken: rt('second-phone'),
      publicKey: 'pk-second',
      platform: 'ios',
      label: 'second-phone',
    });
    expect(await store.deleteTokenSubscriptions(jti)).toEqual([rt('second-phone')]);
    expect(labels(await store.listOwnDevices(member))).toEqual(['member-live']);
    // The admins' rows without a token are never touched by it.
    expect(labels(await store.listAdminSubscriptions(brain))).toEqual(
      ['admin1-legacy', 'admin2-live'].sort(),
    );
  });
});
