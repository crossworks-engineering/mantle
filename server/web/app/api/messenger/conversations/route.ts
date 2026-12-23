import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { anyLoginCaller } from '@/lib/auth';
import { readBody } from '@/lib/read-body';
import {
  createMessengerConversation,
  getMessengerConversation,
  listMessengerConversations,
  messengerActorOf,
} from '@/lib/messenger';
import { routePolicy } from '@/lib/auth/route-declaration';
import type {
  MessengerCreateResponse,
  MessengerListResponse,
} from '@mantle/client-types/dto/messenger';

export const policy = routePolicy({
  GET: { class: 'self', scope: null, open: 'any', limits: { rateLimit: ['messengerRead'] } },
  POST: {
    class: 'self',
    scope: null,
    open: 'any',
    item: { none: 'a messenger conversation, not an item' },
    limits: { rateLimit: ['messengerWrite'] },
  },
});

/** GET /api/messenger/conversations: my one list (plan section 12): people
 *  chats, groups and agent threads, favourites first, then the newest.
 *  `?unread_only=1` keeps the rows with something unread. */
export async function GET(req: Request) {
  const login = anyLoginCaller();
  const unreadOnly = new URL(req.url).searchParams.get('unread_only') === '1';
  const rows = await listMessengerConversations(messengerActorOf(login), { unreadOnly });
  return NextResponse.json({ rows } satisfies MessengerListResponse);
}

const CreateBody = z.object({
  kind: z.enum(['direct', 'group']),
  // A login id, or `<box>/<login>`: a person on another box (0422).
  participants: z
    .array(z.union([z.string().uuid(), z.string().regex(/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/i)]))
    .max(200),
  title: z.string().max(200).optional(),
  // A group's look; the store checks each (one emoji, an app tint key).
  icon: z.string().max(64).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  // A group's info (0343): trimmed, then at most 2000 (the store's rule,
  // the same over MCP); the store refuses it on a direct chat.
  info: z.string().trim().max(2000).nullable().optional(),
  // A group's handle and intake form (fleet chat, 0394); the store checks
  // the format, the reserved words and that the handle is free (409).
  handle: z.string().max(64).nullable().optional(),
  intake: z.enum(['bug', 'feature', 'request']).nullable().optional(),
});

/** POST /api/messenger/conversations: a direct chat (one other login; an
 *  existing pair answers its chat) or a group, with an optional icon and
 *  colour (a direct chat ignores them), info, a handle and an intake form
 *  (a direct chat refuses each, 400; a taken handle is 409). Only people who share a workspace with me (Admin users: anyone). */
export async function POST(req: Request) {
  const login = anyLoginCaller();
  const body = await readBody(req, CreateBody);
  const actor = messengerActorOf(login);
  const { conversationId, created } = await createMessengerConversation(actor, body);
  const conversation = await getMessengerConversation(actor, conversationId);
  return NextResponse.json({ conversation, created } satisfies MessengerCreateResponse, {
    status: created ? 201 : 200,
  });
}
