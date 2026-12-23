/**
 * The connector's half of the Switchboard on a box (docs/switchboard.md):
 * what waits to go out, what comes in, the people lists and the connection's
 * own marks. Only the connector (the push worker, system work) calls it; the
 * half a login's own request uses is ./switchboard.ts. A line, an edit or a
 * delete is stored once, whatever the hub repeats.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import {
  db,
  messengerAttachments,
  messengerConversations,
  messengerMessages,
  switchboardLink,
  switchboardOutbox,
  switchboardPeople,
  type MessengerDelivery,
  type MessengerRemoteJson,
  type SwitchboardFile,
  type SwitchboardPayload,
  type SwitchboardPerson,
} from '@mantle/db';
import {
  MESSENGER_ATTACHMENTS_MAX,
  MESSENGER_BODY_MAX,
  appendMessageRow,
  loginNames,
  lockConversation,
  q,
  refreshPreviewIfLast,
  type ConversationRow,
  type Tx,
} from '../messenger';
import { stageChatFile } from '../messenger-attachments';
import { SWITCHBOARD_PEOPLE_MAX, emailHash, remoteChat, remoteKey } from './switchboard';

export type SwitchboardOut = typeof switchboardOutbox.$inferSelect;

/** What waits to go out, oldest first, less what is on its way (`open`).
 *  Never "after the last one": two lines written at the same moment can
 *  show up here in the other order than their ids. */
export async function outboxNext(
  open: readonly number[],
  limit: number,
): Promise<SwitchboardOut[]> {
  return db
    .select()
    .from(switchboardOutbox)
    .where(notInArray(switchboardOutbox.id, [...open]))
    .orderBy(asc(switchboardOutbox.id))
    .limit(limit);
}

/** How far a line of mine got. Only forward: `sent` never follows
 *  `delivered`. */
export async function setDelivery(
  messageIds: readonly string[],
  delivery: Exclude<MessengerDelivery, 'sending'>,
  reason: string | null = null,
): Promise<void> {
  if (messageIds.length === 0) return;
  await db
    .update(messengerMessages)
    .set({ delivery, error: reason?.slice(0, 300) ?? null })
    .where(
      and(
        inArray(messengerMessages.id, [...messageIds]),
        inArray(
          messengerMessages.delivery,
          delivery === 'sent' ? ['sending'] : ['sending', 'sent'],
        ),
      ),
    );
}

/** The hub took one (`refused` null), or it will not go. */
export async function settleOut(out: SwitchboardOut, refused: string | null): Promise<void> {
  if (out.kind === 'line') {
    await setDelivery([out.messageId], refused === null ? 'sent' : 'failed', refused);
  }
  await db.delete(switchboardOutbox).where(eq(switchboardOutbox.id, out.id));
}

/** The files of a line of mine, with where their bytes are, in the order
 *  the line carries them. */
export async function outFiles(messageId: string): Promise<{ path: string }[]> {
  const rows = await q<{ path: string }>(
    db,
    sql`select a.path from messenger_messages m
          cross join lateral jsonb_array_elements_text(m.attachments) with ordinality f(id, n)
          join messenger_attachments a on a.id = f.id::uuid
         where m.id = ${messageId}::uuid order by f.n`,
  );
  return rows;
}

/** Why a line cannot be stored here. The sender reads it. */
export class SwitchboardRefusal extends Error {}

type In = { fromSite: string; messageId: string; payload: SwitchboardPayload };

/** The chat an item belongs to, by its two people; null when there is none. */
async function chatOf(tx: Tx, i: In): Promise<ConversationRow | null> {
  const [found] = await q<{ id: string }>(
    tx,
    sql`select id::text as id from messenger_conversations
         where direct_key = ${remoteKey(i.payload.to, i.fromSite, i.payload.from.login)}`,
  );
  return found ? lockConversation(tx, found.id) : null;
}

/** Whether the line is stored already (the hub gives one again when the
 *  answer to the first time got lost). */
export async function lineStored(i: In): Promise<boolean> {
  const [row] = await q<{ ok: number }>(
    db,
    sql`select 1 as ok from messenger_messages m
          join messenger_conversations c on c.id = m.conversation_id
         where m.remote_id = ${i.messageId}::uuid
           and c.direct_key = ${remoteKey(i.payload.to, i.fromSite, i.payload.from.login)}`,
  );
  return !!row;
}

/** Store a line from another box, with its files' bytes, in the chat of its
 *  two people (made when it is the first). */
export async function receiveLine(
  ownerId: string,
  i: In,
  files: readonly { file: SwitchboardFile; bytes: Buffer }[],
): Promise<void> {
  const { payload: p } = i;
  const body = p.body ?? '';
  if (body.length > MESSENGER_BODY_MAX || files.length > MESSENGER_ATTACHMENTS_MAX) {
    throw new SwitchboardRefusal('The other box takes no line this large.');
  }
  const [to] = await q<{ ok: number }>(
    db,
    sql`select 1 as ok from auth.users
         where id = ${p.to}::uuid and email is not null and disabled_at is null`,
  );
  if (!to) throw new SwitchboardRefusal('This person has no active login there.');
  // The store's own rule for a chat file: the type, the size, the name.
  const staged: Exclude<Awaited<ReturnType<typeof stageChatFile>>, string>[] = [];
  for (const f of files) {
    const s = await stageChatFile({ filename: f.file.name, bytes: f.bytes });
    if (typeof s === 'string') throw new SwitchboardRefusal(s);
    staged.push(s);
  }
  const remote: MessengerRemoteJson = {
    site: i.fromSite,
    login: p.from.login,
    name: p.from.name ?? 'Someone',
    siteName: p.from.siteName ?? 'Another box',
  };
  await db.transaction(async (tx) => {
    const { conversationId } = await remoteChat(tx, ownerId, p.to, remote, null);
    const conv = (await lockConversation(tx, conversationId))!;
    const [again] = await q<{ ok: number }>(
      tx,
      sql`select 1 as ok from messenger_messages
           where conversation_id = ${conv.id}::uuid and remote_id = ${i.messageId}::uuid`,
    );
    if (again) return;
    if (conv.remote?.name !== remote.name || conv.remote.siteName !== remote.siteName) {
      await tx
        .update(messengerConversations)
        .set({ remote })
        .where(eq(messengerConversations.id, conv.id));
    }
    const [answered] = p.replyTo
      ? await q<{ seq: string | number }>(
          tx,
          sql`select seq from messenger_messages where conversation_id = ${conv.id}::uuid
                 and (id = ${p.replyTo}::uuid or remote_id = ${p.replyTo}::uuid)`,
        )
      : [];
    const ids = staged.map(() => randomUUID());
    const line = await appendMessageRow(tx, conv, {
      authorKind: 'remote',
      authorLoginId: null,
      authorName: remote.name,
      via: p.via ? { label: p.via, ref: `box:${i.fromSite}` } : null,
      body,
      mentions: [],
      replyToSeq: answered ? Number(answered.seq) : null,
      clientMsgId: null,
      attachments: ids,
      remoteId: i.messageId,
    });
    if (staged.length > 0) {
      await tx.insert(messengerAttachments).values(
        staged.map((f, n) => ({
          id: ids[n]!,
          conversationId: conv.id,
          messageId: line.id,
          uploaderLoginId: null,
          ...f,
        })),
      );
    }
  });
}

/** An edit or a delete of a line this box holds; nothing when it holds none. */
export async function receiveChange(i: In, kind: 'edit' | 'delete'): Promise<void> {
  const body = i.payload.body ?? '';
  if (kind === 'edit' && (body.trim() === '' || body.length > MESSENGER_BODY_MAX)) return;
  await db.transaction(async (tx) => {
    const conv = await chatOf(tx, i);
    if (!conv) return;
    const [row] = await tx
      .update(messengerMessages)
      .set(
        kind === 'edit'
          ? { body, editedAt: sql`now()` }
          : { body: '', attachments: [], deletedAt: sql`now()` },
      )
      .where(
        and(
          eq(messengerMessages.conversationId, conv.id),
          eq(messengerMessages.remoteId, i.messageId),
          sql`${messengerMessages.deletedAt} is null`,
        ),
      )
      .returning({ seq: messengerMessages.seq });
    if (row) await refreshPreviewIfLast(tx, conv, row.seq);
  });
}

/** The people of this box, as the hub passes them on: every live login. */
export async function localPeople(): Promise<SwitchboardPerson[]> {
  const rows = await q<{ id: string; email: string }>(
    db,
    sql`select id::text as id, email from auth.users
         where email is not null and disabled_at is null
         order by id limit ${SWITCHBOARD_PEOPLE_MAX}`,
  );
  const names = await loginNames(
    rows.map((r) => r.id),
    db,
  );
  return rows.map((r) => ({
    id: r.id,
    name: (names.get(r.id) ?? 'User').slice(0, 200),
    e: emailHash(r.email),
  }));
}

/** The people of one other box, as the hub told them now; an empty list
 *  takes the box off. */
export async function savePeople(
  site: { id: string; name: string },
  people: readonly SwitchboardPerson[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(switchboardPeople).where(eq(switchboardPeople.siteId, site.id));
    if (people.length === 0) return;
    // The list is another box's: one that names a person twice is still read.
    await tx
      .insert(switchboardPeople)
      .values(
        people.slice(0, SWITCHBOARD_PEOPLE_MAX).map((p) => ({
          siteId: site.id,
          loginId: p.id,
          name: p.name,
          siteName: site.name,
          emailHash: p.e,
        })),
      )
      .onConflictDoNothing();
  });
}

/** The boxes the hub lists now: the people of any other go. */
export async function keepSites(ids: readonly string[]): Promise<void> {
  await db
    .delete(switchboardPeople)
    .where(
      ids.length > 0
        ? sql`${switchboardPeople.siteId} <> all(${`{${ids.join(',')}}`}::uuid[])`
        : undefined,
    );
}

/** The connection's own marks (the connector). */
export async function markLink(set: {
  connectedAt: Date | null;
  error: string | null;
}): Promise<void> {
  await db.update(switchboardLink).set(set);
}

/** This box is not in the network: no people of other boxes, and what still
 *  waited here says so. */
export async function clearSwitchboard(): Promise<void> {
  await db.delete(switchboardPeople);
  const waiting = await db.delete(switchboardOutbox).returning({
    id: switchboardOutbox.messageId,
    kind: switchboardOutbox.kind,
  });
  await setDelivery(
    waiting.filter((w) => w.kind === 'line').map((w) => w.id),
    'failed',
    'This box is not on the Switchboard.',
  );
}
