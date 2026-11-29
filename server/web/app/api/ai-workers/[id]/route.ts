import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import {
  getAiWorker,
  saveAiWorkerDelete,
  saveAiWorkerPatch,
  toAiWorkerDTO,
  aiWorkerRefused,
} from '@/lib/ai-workers';
import { routeWriterFor } from '@/lib/model-route-pair';
import { readBody } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';
import { apiError } from '@/lib/api-error';

export const policy = routePolicy({
  GET: { class: 'area', area: 'settings' },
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

/** Patchable fields (kind + slug are immutable; default flips via [id]/default). */
const PatchBody = z
  .object({
    name: z.string().min(1).max(120).optional(),
    provider: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    apiKeyId: z.string().uuid().nullable().optional(),
    systemPrompt: z.string().nullable().optional(),
    params: z.record(z.string(), z.unknown()).optional(),
    enabled: z.boolean().optional(),
    priority: z.number().int().optional(),
    backupProvider: z.string().nullable().optional(),
    backupModel: z.string().nullable().optional(),
    backupApiKeyId: z.string().uuid().nullable().optional(),
    backupEnabled: z.boolean().optional(),
    baseUrl: z.string().nullable().optional(),
    viaTailnet: z.boolean().optional(),
    backupBaseUrl: z.string().nullable().optional(),
    backupViaTailnet: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'nothing to update');

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) return apiError('bad_input', 'invalid id');
  const worker = await getAiWorker(user.id, idParsed.data.id);
  if (!worker) return apiError('not_found');
  return NextResponse.json({ worker: toAiWorkerDTO(worker) });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) return apiError('bad_input', 'invalid id');
  const body = await readBody(req, PatchBody);
  // Every save rule is in the save (@mantle/tools ai-workers.ts), the one
  // the ai_worker_set tool runs: the keys area for a key paired with a host
  // and its configured_by stamp, the box policy's model block and the live
  // catalog on the worker as it will be, the row (a key id that names no
  // key throws an InputError, 400).
  const saved = await saveAiWorkerPatch(user.id, routeWriterFor(user), idParsed.data.id, body);
  if (!saved.ok) return aiWorkerRefused(saved);
  return NextResponse.json({ worker: toAiWorkerDTO(saved.worker) });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = ownerCaller();
  const idParsed = IdParams.safeParse(await ctx.params);
  if (!idParsed.success) return apiError('bad_input', 'invalid id');
  const saved = await saveAiWorkerDelete(user.id, idParsed.data.id);
  if (!saved.ok) return aiWorkerRefused(saved);
  return NextResponse.json({ ok: true });
}
