/**
 * The Switchboard on a box (docs/switchboard.md): direct chats with people
 * on the other boxes of the company. The messenger stays the store: a line
 * from here is an ordinary line of mine, a line from there one of author
 * kind `remote`. This module holds what is special about such a chat:
 *
 *  - the people of the other boxes, as the hub last told them, and a chat
 *    with one of them (openRemoteChat);
 *  - the outbox: a line, an edit or a delete is put there in the
 *    transaction that writes it (queueLine, queueChange), so nothing is
 *    sent that was not stored and nothing stored is forgotten;
 *  - the link: the hub this box was told to join, and its own opt-out.
 *
 * What the connector does with the outbox and what it stores from the hub
 * is in ./switchboard-connector.ts.
 *
 * Loaded only while the edition switch `switchboard` is on (messenger.ts,
 * the connector, the control route). Starts no agent turn.
 */
import { createHash } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import {
  db,
  messengerConversations,
  messengerMessages,
  messengerParticipants,
  onFullSystemRoute,
  switchboardLink,
  switchboardOutbox,
  switchboardPeople,
  systemDb,
  type MessengerRemoteJson,
  type SwitchboardPayload,
} from '@mantle/db';
import { InputError, isUuid } from '@mantle/std';
import {
  MessengerNotFoundError,
  MessengerRefusedError,
  directKey,
  q,
  type AttachmentRow,
  type ConversationRow,
  type MessengerActor,
  type MessengerDirectoryEntryView,
  type MessengerVia,
  type Tx,
} from '../messenger';
import { escapeLike } from '../people';

/** The connector listens here: something to send, or the link changed. */
export const SWITCHBOARD_CHANNEL = 'switchboard';

/** The most people of one box the Switchboard carries. */
export const SWITCHBOARD_PEOPLE_MAX = 5000;
/** The most people of other boxes one directory answer lists. */
const DIRECTORY_MAX = 50;

const wake = (on: { execute: (s: ReturnType<typeof sql>) => Promise<unknown> }) =>
  on.execute(sql`select pg_notify(${SWITCHBOARD_CHANNEL}, '')`);

export const emailHash = (email: string) =>
  createHash('sha256').update(email.trim().toLowerCase()).digest('hex');

// ── People and chats ─────────────────────────────────────────────────────────

/** The people of the other boxes a login may write to: by a part of the
 *  name or of the box's name, or by an email typed in full (never shown). */
export async function remotePeople(query: string): Promise<MessengerDirectoryEntryView[]> {
  const like = `%${escapeLike(query)}%`;
  const rows = await systemDb
    .select()
    .from(switchboardPeople)
    .where(
      query
        ? sql`${switchboardPeople.name} ilike ${like} or ${switchboardPeople.siteName} ilike ${like}
              or ${switchboardPeople.emailHash} = ${emailHash(query)}`
        : undefined,
    )
    .orderBy(asc(switchboardPeople.name), asc(switchboardPeople.siteName))
    .limit(DIRECTORY_MAX);
  return rows.map((p) => ({
    kind: 'remote',
    id: `${p.siteId}/${p.loginId}`,
    name: p.name,
    site: p.siteName,
    online: false,
  }));
}

/** The person `<box>/<login>` names, while the hub still lists them. */
async function person(site: string, login: string, on: Tx | typeof systemDb = systemDb) {
  if (!isUuid(site) || !isUuid(login)) return null;
  const [p] = await on
    .select()
    .from(switchboardPeople)
    .where(and(eq(switchboardPeople.siteId, site), eq(switchboardPeople.loginId, login)));
  return p ?? null;
}

export const remoteKey = (self: string, site: string, login: string) =>
  directKey(self, `${site}/${login}`.toLowerCase());

/** The chat of `self` with a person on another box, made when there is
 *  none. One row for each pair (direct_key), and one participant: me. */
export async function remoteChat(
  tx: Tx,
  ownerId: string,
  self: string,
  remote: MessengerRemoteJson,
  createdBy: string | null,
): Promise<{ conversationId: string; created: boolean }> {
  const key = remoteKey(self, remote.site, remote.login);
  const [made] = await tx
    .insert(messengerConversations)
    .values({ ownerId, kind: 'direct', directKey: key, remote, createdBy })
    .onConflictDoNothing({
      target: messengerConversations.directKey,
      where: sql`${messengerConversations.directKey} is not null`,
    })
    .returning({ id: messengerConversations.id });
  if (made) {
    await tx
      .insert(messengerParticipants)
      .values({ conversationId: made.id, kind: 'login', loginId: self, addedBy: createdBy });
    return { conversationId: made.id, created: true };
  }
  const [found] = await q<{ id: string }>(
    tx,
    sql`select id::text as id from messenger_conversations
         where direct_key = ${key} and owner_id = ${ownerId}::uuid`,
  );
  if (!found) throw new MessengerNotFoundError();
  return { conversationId: found.id, created: false };
}

/** A direct chat with `<box>/<login>` (createMessengerConversation). */
export async function openRemoteChat(
  actor: MessengerActor,
  id: string,
): Promise<{ conversationId: string; created: boolean }> {
  const [site = '', login = ''] = id.split('/');
  const p = await person(site, login);
  if (!p) throw new InputError('That person is not on the Switchboard (messenger_directory).');
  const self = actor.loginId.toLowerCase();
  return systemDb.transaction((tx) =>
    remoteChat(
      tx,
      actor.ownerId,
      self,
      { site: p.siteId, login: p.loginId, name: p.name, siteName: p.siteName },
      self,
    ),
  );
}

// ── Out: the outbox ──────────────────────────────────────────────────────────

async function toOutbox(
  tx: Tx,
  remote: MessengerRemoteJson,
  self: string,
  m: { id: string; kind: 'line' | 'edit' | 'delete' },
  payload: Omit<SwitchboardPayload, 'to' | 'from'>,
): Promise<void> {
  await tx.insert(switchboardOutbox).values({
    toSite: remote.site,
    kind: m.kind,
    messageId: m.id,
    payload: { to: remote.login, from: { login: self.toLowerCase() }, ...payload },
  });
  await wake(tx);
}

/** A line of mine for another box, in the send's transaction. Refused when
 *  the person is not on the Switchboard any more. */
export async function queueLine(
  tx: Tx,
  conv: ConversationRow,
  self: string,
  m: {
    id: string;
    body: string;
    replyTo: number | null;
    files: readonly AttachmentRow[];
    via: MessengerVia | null;
  },
): Promise<void> {
  const remote = conv.remote!;
  if (!(await person(remote.site, remote.login, tx))) {
    throw new MessengerRefusedError(`${remote.name} is not on the Switchboard now.`);
  }
  const [answered] =
    m.replyTo === null
      ? []
      : await q<{ id: string }>(
          tx,
          sql`select coalesce(remote_id, id)::text as id from messenger_messages
               where conversation_id = ${conv.id}::uuid and seq = ${m.replyTo}`,
        );
  await toOutbox(
    tx,
    remote,
    self,
    { id: m.id, kind: 'line' },
    {
      body: m.body,
      replyTo: answered?.id ?? null,
      files: m.files.map((f) => ({
        name: f.name,
        mime: f.mime,
        bytes: Number(f.bytes),
        sha256: f.sha256,
      })),
      via: m.via ? (m.via.label ?? 'an agent').slice(0, 200) : null,
    },
  );
}

/** An edit or a delete of my line. A line that failed is on no other box,
 *  so its change goes nowhere. */
export async function queueChange(
  tx: Tx,
  conv: ConversationRow,
  self: string,
  m: { id: string; kind: 'edit' | 'delete'; body?: string },
): Promise<void> {
  const [row] = await tx
    .select({ delivery: messengerMessages.delivery })
    .from(messengerMessages)
    .where(eq(messengerMessages.id, m.id));
  if (!row?.delivery || row.delivery === 'failed') return;
  await toOutbox(tx, conv.remote!, self, m, m.body === undefined ? {} : { body: m.body });
}

// ── The link ─────────────────────────────────────────────────────────────────

export type SwitchboardLinkRow = typeof switchboardLink.$inferSelect;

/** The link of this box, or null before the first join. */
export async function readLink(): Promise<SwitchboardLinkRow | null> {
  const [row] = await systemDb.select().from(switchboardLink);
  return row ?? null;
}

/** Whether the box is in the network: told to join, and not opted out. */
export const linkIn = (l: SwitchboardLinkRow | null): boolean => !!l && l.companyOn && !l.closed;

async function writeLink(set: Partial<typeof switchboardLink.$inferInsert>): Promise<void> {
  await onFullSystemRoute('control-center', () =>
    systemDb.transaction(async (tx) => {
      await tx
        .insert(switchboardLink)
        .values(set)
        .onConflictDoUpdate({
          target: switchboardLink.id,
          set: { ...set, updatedAt: sql`now()` },
        });
      await wake(tx);
    }),
  );
}

/** The Control Center says the company switch, and where the hub is. The
 *  answer: this box's place, and whether anything changed. */
export async function joinSwitchboard(
  call: { on: false } | { on: true; hubUrl: string; boxId: string; name: string },
): Promise<{ state: 'in' | 'out' | 'off'; changed: boolean }> {
  const was = await readLink();
  const same = call.on
    ? was?.companyOn === true &&
      was.hubUrl === call.hubUrl &&
      was.boxId === call.boxId &&
      was.boxName === call.name
    : !was?.companyOn;
  if (!same) {
    await writeLink(
      call.on
        ? { companyOn: true, hubUrl: call.hubUrl, boxId: call.boxId, boxName: call.name }
        : { companyOn: false },
    );
  }
  return { state: !call.on ? 'off' : was?.closed ? 'out' : 'in', changed: !same };
}

/** The box's own opt-out (Settings). Its place at the hub follows on the
 *  Control Center's next run; the connector leaves at once. */
export async function closeSwitchboard(closed: boolean): Promise<void> {
  await writeLink({ closed });
}

/** This box's place in the network, for its Settings screen and tool: no
 *  person, only how many each other box lists. */
export async function switchboardStatus() {
  const link = await readLink();
  const sites = await db
    .select({
      name: switchboardPeople.siteName,
      people: sql<number>`count(*)`.mapWith(Number),
    })
    .from(switchboardPeople)
    .groupBy(switchboardPeople.siteId, switchboardPeople.siteName)
    .orderBy(switchboardPeople.siteName);
  return {
    // `off`: the Control Center has not turned the company switch on (yet).
    state: !link?.companyOn ? ('off' as const) : link.closed ? ('out' as const) : ('in' as const),
    closed: link?.closed ?? false,
    name: link?.boxName ?? null,
    connectedAt: link?.connectedAt?.toISOString() ?? null,
    error: link?.error ?? null,
    boxes: sites,
  };
}
