import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { nodes } from './nodes';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

/**
 * A federated peer — another sovereign single-user Mantle we exchange scoped
 * data with. NOT multi-tenancy: two separate brains negotiating at the border.
 *
 * Each peer has two tokens, one per direction:
 *  - `outbound_token_enc` — the token THEY issued US, sealed AES-256-GCM
 *    (AAD = row id). We send it as `Authorization: Bearer` when we call their
 *    federation API. Reversible because we have to replay it. NULL while the
 *    pairing is half-done (status='pending'): the peer exists so our inbound
 *    token could be minted + handed over, but they haven't given us theirs yet.
 *  - `inbound_token_hash` — SHA-256 of the token WE minted for THEM. We show
 *    that token's plaintext to the operator exactly once (to hand to the peer)
 *    and keep only the hash; an inbound request is verified by hashing the
 *    presented bearer and matching. No reversible inbound secret at rest.
 *
 * The browsable face is a `nodes` row (type='mantle_peer') linked via node_id —
 * same split as telegram_accounts (sealed sidecar) vs. its node. Access a peer
 * gets is governed entirely by `peer_shares`; this row is just identity + auth.
 */
export const mantlePeers = pgTable(
  'mantle_peers',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    ownerId: uuid('owner_id').notNull(),
    nodeId: uuid('node_id')
      .notNull()
      .references(() => nodes.id, { onDelete: 'cascade' }),
    displayName: text('display_name').notNull(),
    /** Root of the peer's federation API, e.g. https://her-mantle.example.com */
    baseUrl: text('base_url').notNull(),
    outboundTokenEnc: bytea('outbound_token_enc'),
    outboundTokenVersion: integer('outbound_token_version').notNull().default(1),
    inboundTokenHash: text('inbound_token_hash').notNull(),
    /**
     * 'pending' | 'active' | 'revoked'. 'pending' = awaiting the peer's
     * outbound token: inbound requests verify, outbound calls are disabled.
     */
    status: text('status').notNull().default('active'),
    enabled: boolean('enabled').notNull().default(true),
    /** When we last successfully called the peer. */
    lastContactedAt: timestamp('last_contacted_at', { withTimezone: true }),
    /** When the peer last successfully called us. */
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    /**
     * The login this peer's token acts as on /api/mcp (0227), in that
     * login's workspaces as they are now. Null = a share-only peer (the federation read
     * routes only), as before 0227.
     */
    actsAsLoginId: uuid('acts_as_login_id'),
    /** The binding a session end or the MCP switch ended (0238): binding the
     *  peer to the same login again restores its Write switch and risky
     *  tools (lib/peer-unbind.ts). Never read to grant anything. */
    endedActsAsLoginId: uuid('ended_acts_as_login_id'),
    /** Whether the peer may call the write tools of its login (default off). */
    writeEnabled: boolean('write_enabled').notNull().default(false),
    /** Risky owner tools the owner allowed for this peer by name (0227). */
    allowedRiskyTools: text('allowed_risky_tools')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** The login that registered this peer (0267): an
     *  app_delete through a peer bound to the owner is the owner's only when
     *  the owner made it. Null before 0267 until the owner binds it again. */
    createdBy: uuid('created_by'),
    /** What the peer's inbound token may do here (0354): 'full' (the
     *  federation read routes, and /api/mcp as its Acts as login), 'status'
     *  (/api/mcp lists and calls the status tools only), 'none' (it verifies
     *  nowhere: an outbound-only peer). Any other value is no access
     *  (PEER_ACCESS_SCOPES, @mantle/content peers). */
    accessScope: text('access_scope').notNull().default('full'),
    /** peer_status polls this peer's box_status when no peer is named (0354). */
    watchStatus: boolean('watch_status').notNull().default(false),
    /** The Recall maps of this peer that an Admin user accepted for the
     *  agents here (0424, docs/recall.md "Maps another box shares"): the
     *  peer's own map and workspace ids, and the catalog line that user
     *  read. The cards are never kept: they are read live. */
    acceptedMaps: jsonb('accepted_maps')
      .$type<PeerAcceptedMap[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Whether this peer may list the secrets of a workspace shared with it
     *  and reveal one by hand (0425, docs/federation.md "Secrets of a shared
     *  workspace"). */
    revealSecrets: boolean('reveal_secrets').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('mantle_peers_owner_idx').on(t.ownerId),
    uniqueIndex('mantle_peers_inbound_hash_uq').on(t.inboundTokenHash),
    uniqueIndex('mantle_peers_node_uq').on(t.nodeId),
  ],
);

/** One accepted map of a peer (`accepted_maps`). */
export type PeerAcceptedMap = {
  /** The map's id on the peer. */
  id: string;
  /** Its slug there when it was accepted. */
  slug: string;
  /** The shared workspace of the peer it was read from. */
  ws: string;
  title: string;
  enterWhen: string;
  /** The login here that accepted it, and when. */
  by: string;
  at: string;
};

export type MantlePeer = typeof mantlePeers.$inferSelect;
export type NewMantlePeer = typeof mantlePeers.$inferInsert;
