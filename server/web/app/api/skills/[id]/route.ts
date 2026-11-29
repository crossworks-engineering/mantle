import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { deleteSkill, getSkill, updateSkill } from '@/lib/skills';
import { toolMakerFor } from '@/lib/tools';
import { firstIssue } from '@/lib/zod-issue';
import { readJson } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';
import { apiError } from '@/lib/api-error';

export const policy = routePolicy({
  GET: { class: 'area', area: 'assistants' },
  PATCH: {
    class: 'area',
    area: 'assistants',
    item: { none: 'manages the assistants area: the Admin step checks it' },
  },
  DELETE: {
    class: 'area',
    area: 'assistants',
    item: { none: 'manages the assistants area: the Admin step checks it' },
  },
});

const IdParams = z.object({ id: z.string().uuid() });

const PatchBody = z
  .object({
    name: z.string().min(1).max(120),
    description: z.string().min(1).max(2000),
    instructions: z.string().max(40_000),
    defaultState: z.record(z.string(), z.unknown()),
    enabled: z.boolean(),
  })
  .partial();

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) return apiError('bad_input', 'invalid id');
  const skill = await getSkill(user.id, idParsed.data.id);
  if (!skill) return apiError('not_found');
  return NextResponse.json({ skill });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) return apiError('bad_input', 'invalid id');
  const raw = await readJson(req);
  const parsed = PatchBody.safeParse(raw);
  if (!parsed.success) {
    return apiError('bad_input', firstIssue(parsed.error));
  }
  const row = await updateSkill(user.id, idParsed.data.id, parsed.data, toolMakerFor(user));
  if (!row) return apiError('not_found');
  return NextResponse.json({ skill: row });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) return apiError('bad_input', 'invalid id');
  const ok = await deleteSkill(user.id, idParsed.data.id);
  if (!ok) return apiError('not_found');
  return NextResponse.json({ ok: true });
}
