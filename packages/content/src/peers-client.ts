/**
 * Federation OUTBOUND client — the half that calls a peer's federation API.
 * Kept separate from peers.ts (the DB layer) because this is the only place in
 * @mantle/content that does network I/O. Shared by the `peer_*` builtins
 * (Saskia) and the MCP server tools (Claude Desktop/Code) so the resolve +
 * sign + fetch logic lives in exactly one place.
 *
 * Every call signs with the peer's sealed outbound token (decrypted via
 * getOutboundToken) and targets the peer's `base_url`. We only ever receive
 * what the peer granted us — the scoping is enforced on their side.
 */
import { getOutboundToken, listPeers, markPeerContacted, type PeerRow } from './peers';
import { errorMessage } from '@mantle/std';
import { EgressTooLargeError, PLATFORM_MAX_REDIRECTS, egressFetch } from '@mantle/std/egress';

const FETCH_TIMEOUT_MS = 15_000;
/** The largest federation reply read: a granted node's whole content fits
 *  well inside it. */
const PEER_MAX_BYTES = 32 * 1024 * 1024;

export type PeerClientResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** Resolve a peer by id or display name (case-insensitive), enabled+active. */
async function resolvePeer(ownerId: string, ref: string): Promise<PeerRow | { error: string }> {
  const peers = await listPeers(ownerId);
  if (peers.length === 0)
    return {
      error:
        'No linked memory cores yet. Link one under Settings → Linked memory cores (/settings/peers).',
    };
  const trimmed = ref.trim();
  const byId = peers.find((p) => p.id === trimmed);
  const cand = byId
    ? [byId]
    : peers.filter((p) => p.displayName.toLowerCase() === trimmed.toLowerCase());
  if (cand.length === 0)
    return { error: `No peer matches "${ref}". Use peer_list to see configured peers.` };
  if (cand.length > 1)
    return { error: `Multiple peers named "${ref}". Use the peer id (see peer_list).` };
  const p = cand[0]!;
  if (p.enabled && p.status === 'pending') {
    return {
      error: `Pairing with "${p.displayName}" is half-done — they haven't given you their token yet. Paste it under Tokens in Settings → Linked memory cores (/settings/peers) to enable queries.`,
    };
  }
  if (!p.enabled || p.status !== 'active') {
    return { error: `Peer "${p.displayName}" is ${p.enabled ? p.status : 'disabled'}.` };
  }
  return p;
}

async function callPeer(
  peer: PeerRow,
  token: string,
  path: string,
  init: { method: string; body?: unknown },
): Promise<{ ok: true; json: unknown } | { ok: false; error: string }> {
  try {
    // The one egress fetch (docs/egress.md). allowLan: the owner
    // may link a brain on a private or tailnet address, and that keeps
    // working; every hop is still checked, so a redirect into link-local
    // space (the cloud metadata address) is refused, the token is dropped
    // on a hop to another origin, and a reply over PEER_MAX_BYTES is not
    // read.
    const res = await egressFetch(
      `${peer.baseUrl}${path}`,
      {
        method: init.method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      },
      {
        allowLan: true,
        secrets: [token],
        timeoutMs: FETCH_TIMEOUT_MS,
        maxBytes: PEER_MAX_BYTES,
        // The platform's own limit, which this call followed before the fold.
        maxRedirects: PLATFORM_MAX_REDIRECTS,
      },
    );
    const json = await res.json().catch((err: unknown) => {
      if (err instanceof EgressTooLargeError) throw err;
      return {};
    });
    if (!res.ok) {
      const msg = (json as { error?: string })?.error ?? `HTTP ${res.status}`;
      return { ok: false, error: `${peer.displayName} returned ${res.status}: ${msg}` };
    }
    return { ok: true, json };
  } catch (err) {
    const m = errorMessage(err);
    return { ok: false, error: `Could not reach ${peer.displayName} (${peer.baseUrl}): ${m}` };
  }
}

/** A peer resolved by id or name with the token we call it with, or an
 *  error that says what to do. Exported for the peer MCP tools (peer_tools,
 *  peer_call, peer_file_copy in @mantle/tools), which call the peer's
 *  /api/mcp instead of its federation routes. */
export async function peerCallTarget(
  ownerId: string,
  ref: string,
): Promise<{ peer: PeerRow; token: string } | { error: string }> {
  return withToken(ownerId, ref);
}

async function withToken(
  ownerId: string,
  ref: string,
): Promise<{ peer: PeerRow; token: string } | { error: string }> {
  const resolved = await resolvePeer(ownerId, ref);
  if ('error' in resolved) return resolved;
  const token = await getOutboundToken(ownerId, resolved.id);
  if (!token) return { error: `No outbound token stored for "${resolved.displayName}".` };
  return { peer: resolved, token };
}

export type PeerQueryResult = {
  peer: string;
  nodes: Array<Record<string, unknown>>;
  count: number;
};

/** Ask a peer for nodes it has shared with us, matching the query/filters. */
export async function queryPeer(
  ownerId: string,
  ref: string,
  opts: { query?: string; types?: string[]; limit?: number } = {},
): Promise<PeerClientResult<PeerQueryResult>> {
  const r = await withToken(ownerId, ref);
  if ('error' in r) return { ok: false, error: r.error };
  const res = await callPeer(r.peer, r.token, '/api/federation/query', {
    method: 'POST',
    body: { query: opts.query, types: opts.types, limit: opts.limit },
  });
  if (!res.ok) return { ok: false, error: res.error };
  await markPeerContacted(ownerId, r.peer.id);
  const out = res.json as { nodes?: Array<Record<string, unknown>>; count?: number };
  return {
    ok: true,
    data: {
      peer: r.peer.displayName,
      nodes: out.nodes ?? [],
      count: out.count ?? out.nodes?.length ?? 0,
    },
  };
}

export type PeerChunkSearchResult = {
  peer: string;
  chunks: Array<Record<string, unknown>>;
  count: number;
};

/**
 * Ask a peer for the most relevant PASSAGES inside its granted nodes (semantic
 * chunk search — the peer embeds the query in its own vector space). Peers on
 * pre-chunks Mantle versions return 404; surface that as a friendly hint.
 */
export async function searchPeerChunks(
  ownerId: string,
  ref: string,
  opts: { query: string; limit?: number },
): Promise<PeerClientResult<PeerChunkSearchResult>> {
  const r = await withToken(ownerId, ref);
  if ('error' in r) return { ok: false, error: r.error };
  const res = await callPeer(r.peer, r.token, '/api/federation/chunks', {
    method: 'POST',
    body: { query: opts.query, limit: opts.limit },
  });
  if (!res.ok) {
    const notSupported = /returned 404/.test(res.error);
    return {
      ok: false,
      error: notSupported
        ? `${r.peer.displayName} does not support passage search yet (older Mantle version) — use peer_query instead.`
        : res.error,
    };
  }
  await markPeerContacted(ownerId, r.peer.id);
  const out = res.json as { chunks?: Array<Record<string, unknown>>; count?: number };
  return {
    ok: true,
    data: {
      peer: r.peer.displayName,
      chunks: out.chunks ?? [],
      count: out.count ?? out.chunks?.length ?? 0,
    },
  };
}

/** Fetch one granted node's full content from a peer. */
export async function getPeerNode(
  ownerId: string,
  ref: string,
  nodeId: string,
): Promise<PeerClientResult<{ peer: string; node: unknown }>> {
  const r = await withToken(ownerId, ref);
  if ('error' in r) return { ok: false, error: r.error };
  const res = await callPeer(
    r.peer,
    r.token,
    `/api/federation/node/${encodeURIComponent(nodeId)}`,
    {
      method: 'GET',
    },
  );
  if (!res.ok) return { ok: false, error: res.error };
  await markPeerContacted(ownerId, r.peer.id);
  const out = res.json as { node?: unknown };
  return { ok: true, data: { peer: r.peer.displayName, node: out.node ?? null } };
}
