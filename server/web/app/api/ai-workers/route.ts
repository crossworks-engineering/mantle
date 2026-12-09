import { NextResponse } from '@/server/http-compat';
import { z } from 'zod';
import { ownerCaller } from '@/lib/auth';
import { routeWriterFor } from '@/lib/model-route-pair';
import { aiWorkerRefused, listAiWorkers, saveNewAiWorker, toAiWorkerDTO } from '@/lib/ai-workers';
import { readBody } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';

export const policy = routePolicy({
  GET: { class: 'area', area: 'settings' },
  POST: {
    class: 'area',
    area: 'settings',
    item: { none: 'manages the settings area: the Admin step checks it' },
  },
});

const KIND = z.enum([
  'reflector',
  'extractor',
  'summarizer',
  'tts',
  'stt',
  'vision',
  'document',
  'image_gen',
  'embedding',
  'search',
  'search_advanced',
  'narrator',
  'suggester',
  'decider',
  'translator',
  'scan_reader',
  'reranker',
  'doclang_reader',
]);

/** Connection/route fields shared by create + patch (all optional on patch). */
const workerFields = {
  name: z.string().min(1).max(120),
  provider: z.string().min(1),
  model: z.string().min(1),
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
};

const CreateBody = z.object({
  kind: KIND,
  slug: z.string().min(1).max(120).optional(),
  isDefault: z.boolean().optional(),
  ...workerFields,
});

/** All workers for the owner, ordered by kind then priority. */
export async function GET() {
  const user = ownerCaller();
  const rows = await listAiWorkers(user.id);
  return NextResponse.json({ workers: rows.map(toAiWorkerDTO) });
}

export async function POST(req: Request) {
  const user = ownerCaller();
  const body = await readBody(req, CreateBody);
  // Every save rule is in the save (@mantle/tools ai-workers.ts), the one
  // the ai_worker_set tool runs: the box policy's model block, the keys area
  // for a key paired with a host, the live catalog, the row. A slug taken
  // throws a ConflictError (409) and a key id that names no key an
  // InputError (400): the one table answers them.
  const saved = await saveNewAiWorker(user.id, routeWriterFor(user), body);
  if (!saved.ok) return aiWorkerRefused(saved);
  return NextResponse.json({ worker: toAiWorkerDTO(saved.worker) });
}
