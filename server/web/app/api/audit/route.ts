import { NextResponse } from '@/server/http-compat';
import { ownerCaller } from '@/lib/auth';
import { queryAuditTrail } from '@/lib/audit-query';
import { routePolicy } from '@/lib/auth/route-declaration';
import { isUuid } from '@mantle/std';

export const policy = routePolicy({
  GET: { class: 'area', area: 'users' },
});

/**
 * GET /api/audit — the audit trail for the client-fetch path (the split
 * client's /settings/audit screen) and the same read as the `audit_list`
 * MCP tool (@mantle/db audit-trail.ts). Every Admin user may view it (the
 * users area; owner's word, 2026-12-18): who did what is a question about
 * people, and it is a trail, not a secret.
 *
 * Query: `source` (`audit`, the default, or `mcp`: every login's MCP calls,
 * who, when, the tool and the items, never the arguments; owner's word,
 * 2026-12-21), `actor`, `action` (for `mcp`: a tool), `item` (an item id:
 * the rows that name it), `from`, `to` (yyyy-mm-dd), `page`.
 */
export async function GET(req: Request) {
  ownerCaller();
  const sp = new URL(req.url).searchParams;
  const source = sp.get('source') ?? 'audit';
  if (source !== 'audit' && source !== 'mcp') {
    return NextResponse.json({ error: 'source must be audit or mcp' }, { status: 400 });
  }
  const item = sp.get('item')?.trim() || undefined;
  if (item && !isUuid(item)) {
    return NextResponse.json({ error: 'item must be an item id' }, { status: 400 });
  }
  const result = await queryAuditTrail({
    source,
    actor: sp.get('actor') ?? undefined,
    action: sp.get('action') ?? undefined,
    item,
    from: sp.get('from') ?? undefined,
    to: sp.get('to') ?? undefined,
    page: Number.parseInt(sp.get('page') ?? '1', 10) || 1,
  });
  return NextResponse.json(result);
}
