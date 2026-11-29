import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import {
  deleteWorkerGroup,
  getWorkerGroup,
  listEnabledWorkerAgents,
  updateWorkerGroup,
  validateWorkerGroupMembers,
  WORKER_GROUP_MAX_MEMBERS,
} from '@/lib/worker-groups';
import { firstIssue } from '@/lib/zod-issue';
import { readJson } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';
import { apiError } from '@/lib/api-error';

export const policy = routePolicy({
  PATCH: {
    class: 'area',
    area: 'settings',
    item: { none: 'manages the settings area: the Admin step checks it' },
  },
  DELETE: {
    class: 'area',
    area: 'settings',
    item: { none: 'manages the settings area: the Admin step checks it' },
  },
});

const IdParams = z.object({ id: z.string().uuid() });

const PatchBody = z
  .object({
    name: z.string().min(1).max(200),
    memberSlugs: z.array(z.string().min(1).max(64)).max(WORKER_GROUP_MAX_MEMBERS),
    enabled: z.boolean(),
  })
  .partial();

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) return apiError('bad_input', 'invalid id');
  const raw = await readJson(req);
  const parsed = PatchBody.safeParse(raw);
  if (!parsed.success) {
    return apiError('bad_input', firstIssue(parsed.error));
  }
  // Member validation mirrors worker_group_ensure exactly (enabled workers,
  // 1..10). Only run it when members are being set.
  if (parsed.data.memberSlugs) {
    const enabled = new Set((await listEnabledWorkerAgents(user.id)).map((w) => w.slug));
    const err = validateWorkerGroupMembers(parsed.data.memberSlugs, enabled);
    if (err) return apiError('bad_input', err);
  }
  const row = await updateWorkerGroup(user.id, idParsed.data.id, parsed.data);
  if (!row) return apiError('not_found');
  return NextResponse.json({ group: row });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) return apiError('bad_input', 'invalid id');
  const group = await getWorkerGroup(user.id, idParsed.data.id);
  if (!group) return apiError('not_found');
  const ok = await deleteWorkerGroup(user.id, idParsed.data.id);
  if (!ok) return apiError('not_found');
  return NextResponse.json({ ok: true });
}
