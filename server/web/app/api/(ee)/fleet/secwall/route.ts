/**
 * GET /api/fleet/secwall: what the edge guard of each box refused, read now
 * from the company's own secwall server (docs/control-center.md, "Secwall").
 * `?hours=` back from now (default 24, at most 720), `?box=<its secwall name>`
 * for one box's blocks. Not set up: `address: null`. A secwall that refuses the
 * key or does not answer: `problem`, never an error of this route. Never the
 * read key. It is set and removed as every key is (POST /api/keys, DELETE
 * /api/keys/:id; the entry `secwall`). Not a CC: 404, with no CC code loaded.
 */
import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { InputError } from '@mantle/std';
import { ownerCaller } from '@/lib/auth';
import { ccOff } from '@/lib/control/env';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'area', area: 'settings' },
});

const Query = z.object({
  hours: z.coerce.number().positive().max(720).default(24),
  box: z.string().min(1).max(200).optional(),
});

export async function GET(req: Request) {
  const user = ownerCaller();
  const off = ccOff();
  if (off) return off;
  const q = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) throw new InputError('hours is a number of hours, up to 720.');
  const { readFleetSecwall, SECWALL_MAX_BLOCKS } = await import('@mantle/tools/ee/fleet-secwall');
  return NextResponse.json(
    await readFleetSecwall(user.id, { ...q.data, limit: SECWALL_MAX_BLOCKS }),
  );
}
