/**
 * GET, PUT and DELETE /api/sidecar/state/:key (Sync service plan M2;
 * lib/sidecar.ts): one state value of the Sync sidecar, sealed here with the
 * master key (AAD `sync:<key>`) and kept in service_state (0380).
 */
import { NextResponse } from '@/server/http-compat';
import {
  SERVICE_STATE_MAX_BYTES,
  deleteServiceState,
  getServiceState,
  putServiceState,
} from '@mantle/db';
import { readJson } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';
import { StateKey } from '@/lib/sidecar-schemas';
import {
  SIDECAR_SERVICE,
  asSidecar,
  openState,
  sealState,
  sidecarRequestRefusal,
} from '@/lib/sidecar';
import { apiError } from '@/lib/api-error';

export const policy = routePolicy({
  // No rate limit, as the gateway's routes (gateway/registry/route.ts says
  // why): the token is checked first and a refusal does no work.
  GET: { class: 'public' },
  PUT: {
    class: 'public',
    item: { none: "a public route: it judges its own credential (the Sync sidecar's token)" },
  },
  DELETE: {
    class: 'public',
    item: { none: "a public route: it judges its own credential (the Sync sidecar's token)" },
  },
});

type Ctx = { params: Promise<{ key: string }> };

async function keyOf(ctx: Ctx): Promise<string | null> {
  const parsed = StateKey.safeParse((await ctx.params).key);
  return parsed.success ? parsed.data : null;
}

export async function GET(req: Request, ctx: Ctx) {
  const refused = sidecarRequestRefusal(req);
  if (refused) return refused;
  const key = await keyOf(ctx);
  if (!key) return apiError('bad_input', 'bad key');
  const sealed = await asSidecar(() => getServiceState(SIDECAR_SERVICE, key));
  if (!sealed) return apiError('not_found');
  return NextResponse.json({ key, value: openState(key, sealed) });
}

export async function PUT(req: Request, ctx: Ctx) {
  const refused = sidecarRequestRefusal(req);
  if (refused) return refused;
  const key = await keyOf(ctx);
  if (!key) return apiError('bad_input', 'bad key');
  const body = (await readJson(req, { refuseEmpty: true })) as { value?: unknown } | null;
  if (!body || typeof body !== 'object' || !('value' in body)) {
    return apiError('bad_input', 'send { value }');
  }
  const sealed = sealState(key, body.value);
  if (sealed.byteLength > SERVICE_STATE_MAX_BYTES) {
    return apiError('too_large', 'value too large');
  }
  await asSidecar(() => putServiceState(SIDECAR_SERVICE, key, sealed));
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request, ctx: Ctx) {
  const refused = sidecarRequestRefusal(req);
  if (refused) return refused;
  const key = await keyOf(ctx);
  if (!key) return apiError('bad_input', 'bad key');
  const removed = await asSidecar(() => deleteServiceState(SIDECAR_SERVICE, key));
  return NextResponse.json({ removed });
}
