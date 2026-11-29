/**
 * The AI workers' rows and saves live in @mantle/tools (ai-workers.ts), so
 * the /api/ai-workers routes and the ai_worker_* tools run the same save
 * rules (docs/route-tool-bridge.md). Kept as a module so the existing
 * `@/lib/ai-workers` imports stand.
 */
import type { AiWorkerRefusal } from '@mantle/tools/ai-workers';
import { apiError } from '@/lib/api-error';
import { NextResponse } from '@/server/http-compat';

export {
  toAiWorkerDTO,
  createAiWorker,
  updateAiWorker,
  setDefaultWorker,
  getAiWorker,
  listAiWorkers,
  listAiWorkersByKind,
  openRouterModelIssue,
  saveNewAiWorker,
  saveAiWorkerPatch,
  saveAiWorkerDefault,
  saveAiWorkerDelete,
  type CreateAiWorkerInput,
  type UpdateAiWorkerInput,
  type AiWorkerRefusal,
  type AiWorkerSaved,
} from '@mantle/tools/ai-workers';

/** A refused save's reply (T15): `{ error, code }` at the code's status
 *  through apiError; the box policy's model block keeps its own code, the
 *  one the client reads. */
export function aiWorkerRefused({ status, error, code }: AiWorkerRefusal) {
  if (code === 'model_policy') return NextResponse.json({ error, code }, { status });
  return apiError(code, error);
}

// Resolution helpers live in @mantle/db so server/api can use them
// without depending on server/web. Re-exported here for convenience.
export { getDefaultWorker, bumpWorkerUsage } from '@mantle/db';
