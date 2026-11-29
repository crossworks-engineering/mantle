/**
 * The AI workers over MCP (Settings, AI workers; admin settings are never
 * screen-only): read the workers, make or change one, make one the default
 * of its kind, delete one. Each write calls the same save the
 * /api/ai-workers routes call (ai-workers.ts), so the box policy's model
 * block, the keys area for a key paired with a host, the live catalog
 * check, a missing key id and a slug taken answer the same on both
 * (docs/route-tool-bridge.md). The tool only maps its input to the save's
 * fields and the save's answer to its reply.
 *
 * `mcpOnly`: an Admin user's own client; no in-brain agent is granted them,
 * so no turn changes which model a worker runs on its own say-so. The
 * settings area, as the routes, run whole: they read and write ai_workers
 * rows only (and name a vault key by id, never read it), take no item id
 * and read no brain item. None of them runs a model: a worker's test
 * (POST /api/ai-workers/:id/test/*) is a person's paid call, not a tool.
 */
import { aiWorkerKind } from '@mantle/db';
import { isUuid } from '@mantle/std';
import {
  getAiWorker,
  listAiWorkers,
  saveAiWorkerDefault,
  saveAiWorkerDelete,
  saveAiWorkerPatch,
  saveNewAiWorker,
  toAiWorkerDTO,
  type AiWorkerPatch,
  type AiWorkerRefusal,
  type NewAiWorkerFields,
} from './ai-workers';
import { notFound, toolError } from './errors';
import { toolRouteWriter } from './model-routes';
import type { BuiltinToolDef, ToolHandlerResult } from './types';
import { CS } from './client-sourced-rule';

const LOOKUP = 'find the id with `ai_worker_list`';
const missing = (id: string) => notFound('AI worker', id, '`ai_worker_list`');

/** The tool's input names and the save's field names, with each field's
 *  kind: the one map both ways (a field absent stays absent). */
const FIELDS = {
  name: ['name', 'text'],
  provider: ['provider', 'text'],
  model: ['model', 'text'],
  api_key_id: ['apiKeyId', 'keyId'],
  system_prompt: ['systemPrompt', 'textOrNull'],
  params: ['params', 'object'],
  enabled: ['enabled', 'boolean'],
  priority: ['priority', 'integer'],
  backup_provider: ['backupProvider', 'textOrNull'],
  backup_model: ['backupModel', 'textOrNull'],
  backup_api_key_id: ['backupApiKeyId', 'keyId'],
  backup_enabled: ['backupEnabled', 'boolean'],
  base_url: ['baseUrl', 'textOrNull'],
  via_tailnet: ['viaTailnet', 'boolean'],
  backup_base_url: ['backupBaseUrl', 'textOrNull'],
  backup_via_tailnet: ['backupViaTailnet', 'boolean'],
} as const;

type FieldKind = (typeof FIELDS)[keyof typeof FIELDS][1];

/** Why `v` is not a value of `kind`, or null. */
function fieldProblem(name: string, kind: FieldKind, v: unknown): string | null {
  switch (kind) {
    case 'text':
      return typeof v === 'string' && v.trim() ? null : `\`${name}\` is a non-empty string.`;
    case 'textOrNull':
      return v === null || typeof v === 'string' ? null : `\`${name}\` is a string, or null.`;
    case 'keyId':
      return v === null || isUuid(v)
        ? null
        : `\`${name}\` is a vault key id (a uuid, as \`ai_worker_list\` shows on a worker), or null for the provider's own key.`;
    case 'object':
      return v && typeof v === 'object' && !Array.isArray(v) ? null : `\`${name}\` is an object.`;
    case 'boolean':
      return typeof v === 'boolean' ? null : `\`${name}\` is true or false.`;
    case 'integer':
      return Number.isInteger(v) ? null : `\`${name}\` is a whole number.`;
  }
}

/** The save's fields from the tool's input, or the first problem. */
function readFields(
  input: Record<string, unknown>,
): { ok: true; fields: Record<string, unknown> } | { ok: false; error: string } {
  const fields: Record<string, unknown> = {};
  for (const [name, [field, kind]] of Object.entries(FIELDS)) {
    if (input[name] === undefined) continue;
    const problem = fieldProblem(name, kind, input[name]);
    if (problem) return { ok: false, error: problem };
    fields[field] = input[name];
  }
  return { ok: true, fields };
}

/** The tool's own input problem (T15 code `bad_input`). */
const refusal = (error: string): ToolHandlerResult => ({ ok: false, error, code: 'bad_input' });

/** A save's refusal, with its code; a worker not found names the lookup. */
const refusedSave = (id: string | null, r: AiWorkerRefusal): ToolHandlerResult =>
  r.code === 'not_found' && id ? missing(id) : { ok: false, error: r.error, code: r.code };

export const ai_worker_list: BuiltinToolDef = {
  slug: 'ai_worker_list',
  mcpOnly: true,
  policy: {
    matrix: { none: 'an AI worker is not an item' },
    effect: 'read',
    spends: 'none',
    scope: { area: 'settings', systemWhole: true },
    recipe: { step: 'forbidden' },
  },
  name: 'List the AI workers',
  description:
    "Read this brain's AI workers (Settings, AI workers): the background models that summarize, extract, read images and scans, speak, transcribe, embed, search the web, translate and decide. Each gives its `id`, `kind`, `provider`, `model`, `isDefault` (the one that answers its kind), `enabled`, `priority`, backup route, base URL, vault key ids (never the key) and usage. With `id`, the one worker. Read-only. To change one use `ai_worker_set`.",
  inputSchema: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: 'One worker id, e.g. from an earlier list. Omit for all.',
      },
    },
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    try {
      if (input.id !== undefined) {
        if (!isUuid(input.id)) return refusal(`\`id\` is a worker id (a uuid); ${LOOKUP}.`);
        const worker = await getAiWorker(ctx.ownerId, input.id);
        if (!worker) return missing(input.id);
        return { ok: true, output: { worker: toAiWorkerDTO(worker) } };
      }
      const rows = await listAiWorkers(ctx.ownerId);
      return { ok: true, output: { workers: rows.map(toAiWorkerDTO) } };
    } catch (err) {
      return toolError(err, 'ai_worker_list');
    }
  },
};

export const ai_worker_set: BuiltinToolDef = {
  slug: 'ai_worker_set',
  mcpOnly: true,
  policy: {
    matrix: { none: 'an AI worker is not an item' },
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings', systemWhole: true },
    peerRisky: true,
    recipe: { step: 'forbidden' },
    clientSourced: CS.always('changes which model an AI worker runs, and where its key goes'),
  },
  name: 'Make or change an AI worker',
  description:
    "Make an AI worker, or change one (Settings, AI workers). Without `id` it makes one: `kind`, `name`, `provider` and `model` are needed. With `id` it changes only the fields given; `kind` and `slug` never change. `is_default: true` makes the worker the one that answers its kind (the prior default steps down). Checked as the screen checks a save: the box policy's model block, the live catalog (a model id that does not exist or does the wrong job is refused), and a base URL paired with a vault key needs the keys area. Takes effect on the next call the worker answers; it runs no model now. To remove one use `ai_worker_delete`.",
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The worker to change. Omit to make a new one.' },
      kind: {
        type: 'string',
        enum: [...aiWorkerKind.enumValues],
        description: 'What the new worker does, e.g. `summarizer` or `vision`.',
      },
      slug: { type: 'string', description: "A new worker's slug; omit for `<kind>-<name>`." },
      name: { type: 'string', minLength: 1, description: 'e.g. "Fast summarizer".' },
      provider: { type: 'string', description: "The route's provider, e.g. 'openrouter'." },
      model: { type: 'string', description: "That provider's model id, e.g. 'openai/gpt-5-mini'." },
      api_key_id: {
        type: ['string', 'null'],
        description:
          "A vault key id, as a listed worker shows it; null for the provider's own key.",
      },
      system_prompt: { type: ['string', 'null'], description: "The worker's instructions." },
      params: { type: 'object', description: "The kind's settings, e.g. a voice or a limit." },
      enabled: { type: 'boolean', description: 'false: the worker answers nothing.' },
      priority: { type: 'integer', description: 'Higher answers first when no default is set.' },
      backup_provider: { type: ['string', 'null'], description: "The backup route's provider." },
      backup_model: { type: ['string', 'null'], description: "The backup route's model id." },
      backup_api_key_id: {
        type: ['string', 'null'],
        description: "The backup route's vault key id, or null.",
      },
      backup_enabled: { type: 'boolean', description: 'true: a failed call tries the backup.' },
      base_url: {
        type: ['string', 'null'],
        description: "A host of your own for the route; null for the provider's.",
      },
      via_tailnet: { type: 'boolean', description: 'true: reach base_url over the tailnet.' },
      backup_base_url: { type: ['string', 'null'], description: "The backup route's host." },
      backup_via_tailnet: {
        type: 'boolean',
        description: 'true: reach backup_base_url over the tailnet.',
      },
      is_default: {
        type: 'boolean',
        description:
          'true: this worker answers its kind. To change the default, set it on another.',
      },
    },
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    const read = readFields(input);
    if (!read.ok) return refusal(read.error);
    const { fields } = read;
    if (input.is_default !== undefined && typeof input.is_default !== 'boolean') {
      return refusal('`is_default` is true or false.');
    }
    const writer = toolRouteWriter(ctx.ownerId);
    try {
      if (input.id === undefined) {
        const kind = input.kind;
        if (
          typeof kind !== 'string' ||
          !(aiWorkerKind.enumValues as readonly string[]).includes(kind)
        ) {
          return refusal(`\`kind\` must be one of: ${aiWorkerKind.enumValues.join(', ')}.`);
        }
        for (const need of ['name', 'provider', 'model'] as const) {
          if (fields[need] === undefined) {
            return refusal(
              `\`${need}\` is needed to make a worker (or pass \`id\` to change one).`,
            );
          }
        }
        if (input.slug !== undefined && (typeof input.slug !== 'string' || !input.slug.trim())) {
          return refusal('`slug` is a non-empty string; omit it for `<kind>-<name>`.');
        }
        const saved = await saveNewAiWorker(ctx.ownerId, writer, {
          ...(fields as Omit<NewAiWorkerFields, 'kind'>),
          kind: kind as NewAiWorkerFields['kind'],
          ...(input.slug !== undefined ? { slug: input.slug as string } : {}),
          ...(input.is_default !== undefined ? { isDefault: input.is_default } : {}),
        });
        if (!saved.ok) return refusedSave(null, saved);
        return { ok: true, output: { worker: toAiWorkerDTO(saved.worker), made: true } };
      }

      if (!isUuid(input.id)) return refusal(`\`id\` is a worker id (a uuid); ${LOOKUP}.`);
      const id = input.id;
      if (input.kind !== undefined || input.slug !== undefined) {
        return refusal(
          "A worker's `kind` and `slug` never change: make a new worker (omit `id`) and delete this one with `ai_worker_delete`.",
        );
      }
      if (input.is_default === false) {
        return refusal(
          'To change the default, set `is_default: true` on the worker that should answer.',
        );
      }
      if (Object.keys(fields).length === 0 && input.is_default !== true) {
        return refusal('Nothing to change: give at least one field, or `is_default: true`.');
      }
      // The change and the default are two saves, each in its own
      // transaction: the change first, so a refused change moves nothing.
      let worker = null;
      const patched = Object.keys(fields).length > 0;
      if (patched) {
        const saved = await saveAiWorkerPatch(ctx.ownerId, writer, id, fields as AiWorkerPatch);
        if (!saved.ok) return refusedSave(id, saved);
        worker = saved.worker;
      }
      if (input.is_default === true) {
        const saved = await saveAiWorkerDefault(ctx.ownerId, id);
        if (!saved.ok) {
          const gone = refusedSave(id, saved);
          // Only a worker deleted in between gets here after a change.
          return patched && !gone.ok
            ? {
                ...gone,
                error: `The change was saved, but the default did not move: ${gone.error}`,
              }
            : gone;
        }
        worker = saved.worker;
      }
      return { ok: true, output: { worker: worker && toAiWorkerDTO(worker), changed: true } };
    } catch (err) {
      return toolError(err, 'ai_worker_set');
    }
  },
};

export const ai_worker_delete: BuiltinToolDef = {
  slug: 'ai_worker_delete',
  mcpOnly: true,
  policy: {
    riskClass: 'delete', // removes the worker row
    matrix: { none: 'an AI worker is not an item' },
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings', systemWhole: true },
    peerRisky: true,
    recipe: { step: 'forbidden' },
    clientSourced: CS.always('removes an AI worker the brain runs'),
  },
  name: 'Delete an AI worker',
  description:
    'Delete one AI worker (Settings, AI workers), by `id` from `ai_worker_list`. It cannot be undone: make it again with `ai_worker_set`. To stop a worker for now, set `enabled: false` with `ai_worker_set` instead.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The worker to delete.' },
    },
    required: ['id'],
  },
  handler: async (input, ctx): Promise<ToolHandlerResult> => {
    if (!isUuid(input.id)) return refusal(`\`id\` is a worker id (a uuid); ${LOOKUP}.`);
    const id = input.id;
    try {
      const saved = await saveAiWorkerDelete(ctx.ownerId, id);
      if (!saved.ok) return refusedSave(id, saved);
      return {
        ok: true,
        output: { deleted: true, id, kind: saved.worker.kind, name: saved.worker.name },
      };
    } catch (err) {
      return toolError(err, 'ai_worker_delete');
    }
  },
};

/** Registered on the MCP surface (build-server.ts); no agent is granted
 *  them. */
export const AI_WORKER_TOOLS: readonly BuiltinToolDef[] = [
  ai_worker_list,
  ai_worker_set,
  ai_worker_delete,
];
