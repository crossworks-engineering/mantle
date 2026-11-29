import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { handlerCarriesSecretRefs } from '@mantle/tools';
import { deleteTool, getToolById, keysAreaRefusal, toolMakerFor, updateTool } from '@/lib/tools';
import { ToolHandlerSchema } from '@/lib/tool-handler-schema';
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
    inputSchema: z.record(z.string(), z.unknown()),
    handler: ToolHandlerSchema,
    requiresConfirm: z.boolean(),
    enabled: z.boolean(),
  })
  .partial();

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) return apiError('bad_input', 'invalid id');
  const tool = await getToolById(user.id, idParsed.data.id);
  if (!tool) return apiError('not_found');
  return NextResponse.json({ tool });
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
  // New templates are the writer's: one that sends a vault
  // key needs the keys area, and the tool's refs then resolve while the
  // writer holds it.
  const handler = parsed.data.handler;
  if (handler && handlerCarriesSecretRefs(handler)) {
    const refused = await keysAreaRefusal(user);
    if (refused) return apiError('forbidden', refused);
  }
  // A refused edit (InputError, packages/tools crud.ts) answers 400 by the one
  // table; a fault the opaque 500.
  const row = await updateTool(user.id, idParsed.data.id, {
    ...parsed.data,
    ...(handler ? { createdBy: toolMakerFor(user) } : {}),
  });
  if (!row) return apiError('not_found');
  return NextResponse.json({ tool: row });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) return apiError('bad_input', 'invalid id');
  // A refused delete (InputError) answers 400 by the one table.
  const ok = await deleteTool(user.id, idParsed.data.id);
  if (!ok) return apiError('not_found');
  return NextResponse.json({ ok: true });
}
