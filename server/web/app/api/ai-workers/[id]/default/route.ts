import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { aiWorkerRefused, saveAiWorkerDefault, toAiWorkerDTO } from '@/lib/ai-workers';
import { apiError } from '@/lib/api-error';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  POST: {
    class: 'area',
    area: 'settings',
    item: { none: 'manages the settings area: the Admin step checks it' },
  },
});

const IdParams = z.object({ id: z.string().uuid() });

/** Make this worker the default for its kind (atomic swap: clears the prior
 *  default in the same transaction), through the save the ai_worker_set
 *  tool runs (@mantle/tools ai-workers.ts). */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) return apiError('bad_input', 'invalid id');
  const saved = await saveAiWorkerDefault(user.id, idParsed.data.id);
  if (!saved.ok) return aiWorkerRefused(saved);
  return NextResponse.json({ worker: toAiWorkerDTO(saved.worker) });
}
