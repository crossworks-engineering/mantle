/**
 * What the Switchboard hub and a box's connector say to each other
 * (docs/switchboard.md): JSON over one WebSocket that the box opens, and the
 * files of a line over plain HTTP beside it. Both sides hold what they hear
 * to these shapes.
 *
 * The box's token: made from the box's own session secret, for one hub and
 * one place in it, so no secret is stored and none travels but to that hub.
 * The Control Center and the hub hold its hash alone.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { b64urlEncode, derivedSecret } from '@mantle/crypto';
import {
  MESSENGER_ATTACHMENTS_MAX,
  MESSENGER_ATTACHMENT_MAX_BYTES,
  MESSENGER_BODY_MAX,
} from '@mantle/content/messenger';
import { SWITCHBOARD_PEOPLE_MAX } from '@mantle/content/ee/switchboard';

/** The hub's path on the Control Center's site (infra/caddy/shapes). */
export const SWITCHBOARD_PATH = '/switchboard';
/** The hub's port inside the box. */
export const SWITCHBOARD_PORT = 3900;
/** The hub, as its own box reaches it (the compose service). */
export const SWITCHBOARD_LOCAL_URL = `http://switchboard:${SWITCHBOARD_PORT}`;

/** The connector says ping this often, and hangs up when nothing came back
 *  for this long. Under the idle time of the gateways in between (60 s). */
export const PING_MS = 20_000;
export const DEAD_MS = 50_000;
/** The largest message: the whole people list of a large box. */
export const FRAME_MAX = 4 * 1024 * 1024;
/** How many lines one side gives before the other took the first. */
export const WINDOW = 20;

/** The close code of a box that is not in the network (any more). */
export const CLOSE_LEFT = 4001;
/** The close code of a connection a newer one of the same box replaced. */
export const CLOSE_REPLACED = 4002;

export function boxToken(hubUrl: string, boxId: string): string {
  return b64urlEncode(derivedSecret(`switchboard:${hubUrl}:${boxId}`));
}

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

// Any uuid a brain holds, whatever its version.
const Id = z
  .string()
  .regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)
  .transform((s) => s.toLowerCase());
const Kind = z.enum(['line', 'edit', 'delete']);
const Name = z.string().max(200);

export const Person = z.object({
  id: Id,
  name: Name,
  e: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
});

const Payload = z.object({
  to: Id,
  from: z.object({ login: Id, name: Name.optional(), siteName: Name.optional() }),
  body: z.string().max(MESSENGER_BODY_MAX).optional(),
  replyTo: Id.nullable().optional(),
  files: z
    .array(
      z.object({
        name: z.string().max(300),
        mime: z.string().max(200),
        bytes: z.number().int().min(1).max(MESSENGER_ATTACHMENT_MAX_BYTES),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
      }),
    )
    .max(MESSENGER_ATTACHMENTS_MAX)
    .optional(),
  via: Name.nullable().optional(),
  status: z.enum(['delivered', 'failed']).optional(),
  reason: z.string().max(300).optional(),
});

/** What a box says to the hub. */
export const FromBox = z.discriminatedUnion('t', [
  z.object({ t: z.literal('ping') }),
  /** Everyone on this box, whenever the list changed. */
  z.object({ t: z.literal('people'), people: z.array(Person).max(SWITCHBOARD_PEOPLE_MAX) }),
  /** One item for a person on box `to`; `n` is the box's own number for it. */
  z.object({
    t: z.literal('send'),
    n: z.number().int(),
    to: Id,
    kind: Kind,
    id: Id,
    payload: Payload,
  }),
  /** Item `q` is stored here, or it cannot be (`failed`: why). */
  z.object({ t: z.literal('got'), q: z.number().int(), failed: z.string().max(300).optional() }),
]);
export type FromBox = z.infer<typeof FromBox>;

/** What the hub says to a box. */
export const FromHub = z.discriminatedUnion('t', [
  z.object({ t: z.literal('pong') }),
  /** The other boxes of the network now. */
  z.object({ t: z.literal('sites'), ids: z.array(Id) }),
  /** One other box: its name and its people, whenever they changed. */
  z.object({ t: z.literal('site'), id: Id, name: Name, people: z.array(Person) }),
  /** The hub holds item `n` of this box, or will not (`refused`: why). */
  z.object({ t: z.literal('took'), n: z.number().int(), refused: z.string().optional() }),
  /** One item for this box, from box `from`. */
  z.object({
    t: z.literal('item'),
    q: z.number().int(),
    from: Id,
    kind: z.union([Kind, z.literal('status')]),
    id: Id,
    payload: Payload,
  }),
]);
export type FromHub = z.infer<typeof FromHub>;

/** A frame held to its shape, or null. */
export function parseFrame<S extends z.ZodType>(schema: S, raw: unknown): z.infer<S> | null {
  if (typeof raw !== 'string') return null;
  try {
    const r = schema.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}
