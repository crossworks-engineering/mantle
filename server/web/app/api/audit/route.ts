import { NextResponse } from '@/server/http-compat';
import { ownerCaller } from '@/lib/auth';
import { queryAuditLog } from '@/lib/audit-query';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'area', area: 'users' },
});

/**
 * GET /api/audit — the audit-log list for the client-fetch path (the split
 * client's /settings/audit screen). Same query, filters and pagination as the
 * SSR page (shared lib/audit-query.ts). Every Admin user may view it (the
 * users area; owner's word, 2026-12-18): who did what is a question about
 * people, and it is a trail, not a secret.
 */
export async function GET(req: Request) {
  ownerCaller();
  const sp = new URL(req.url).searchParams;
  const result = await queryAuditLog({
    actor: sp.get('actor') ?? undefined,
    action: sp.get('action') ?? undefined,
    from: sp.get('from') ?? undefined,
    to: sp.get('to') ?? undefined,
    page: Number.parseInt(sp.get('page') ?? '1', 10) || 1,
  });
  return NextResponse.json(result);
}
