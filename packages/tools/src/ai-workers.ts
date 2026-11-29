/**
 * The AI workers: their rows and their saves, in one place for the HTTP
 * routes (server/web/app/api/ai-workers) and the tools (builtins-ai-workers.ts),
 * so the two cannot drift (docs/route-tool-bridge.md).
 *
 * Two layers:
 *
 *  - The row functions (createAiWorker, updateAiWorker, setDefaultWorker,
 *    getAiWorker, listAiWorkers ...): plain reads and
 *    writes. The seed, onboarding and model combos call them for the
 *    brain's own work.
 *  - The saves (saveNewAiWorker, saveAiWorkerPatch, saveAiWorkerDefault,
 *    saveAiWorkerDelete): what a person or their agent does to a worker,
 *    with every save rule inside: the box policy's model block, the keys
 *    area for a key paired with a host and the configured_by stamp, the
 *    live catalog check, a missing key id, a slug taken, and the embedder
 *    cache. A route and a tool call the save, and only map its answer to
 *    their own reply. The area gate (settings) is the surface's, asked
 *    before the save runs: the save adds no second rights check.
 *
 * `setDefaultWorker` is atomic: it clears the prior default in the same
 * transaction before it flips the new one. Without that, the partial unique
 * index `ai_workers_default_per_kind_uq` would refuse the flip.
 *
 * Slug: the caller may pass one, or `createAiWorker` derives
 * `<kind>-<slugified-name>` (e.g. 'tts-saskia-natural'), so a log line
 * carries the kind.
 */
import { and, desc, eq } from 'drizzle-orm';
import {
  db,
  aiWorkers,
  conflictOnUnique,
  inputOnMissingRef,
  onFullSystemRoute,
  onNarrowSpots,
  type AiWorker,
  type AiWorkerKind,
  type AiWorkerParams,
  type NewAiWorker,
} from '@mantle/db';
import { modelPolicySet } from '@mantle/config';
import { clearEmbeddingModelCache } from '@mantle/embeddings';
import type { AiWorkerDTO } from '@mantle/client-types';
import { slugify } from '@mantle/client-types/slugify';
import { poolModelIssue } from '@mantle/client-types/model-pools';
import {
  AGENT_ROUTES,
  ROUTE_KEY_REFS,
  modelPolicyIssue,
  modelRoutesPolicyIssue,
  modelRoutesRepaired,
  modelRoutesTouched,
  type RouteWriter,
} from './model-routes';

/**
 * Serialize a worker row to its API/wire shape (dates to ISO strings). The
 * explicit `AiWorkerDTO` return type makes this the drift checkpoint: if the
 * db row (or the `ai_worker_kind` enum) diverges from the client contract,
 * this mapping stops compiling. The routes and the tools return this.
 */
export function toAiWorkerDTO(w: AiWorker): AiWorkerDTO {
  return {
    id: w.id,
    slug: w.slug,
    name: w.name,
    kind: w.kind,
    provider: w.provider,
    model: w.model,
    apiKeyId: w.apiKeyId,
    systemPrompt: w.systemPrompt,
    params: w.params as Record<string, unknown>,
    enabled: w.enabled,
    priority: w.priority,
    isDefault: w.isDefault,
    backupProvider: w.backupProvider,
    backupModel: w.backupModel,
    backupApiKeyId: w.backupApiKeyId,
    backupEnabled: w.backupEnabled,
    baseUrl: w.baseUrl,
    viaTailnet: w.viaTailnet,
    backupBaseUrl: w.backupBaseUrl,
    backupViaTailnet: w.backupViaTailnet,
    usageCount: w.usageCount,
    lastUsedAt: w.lastUsedAt ? w.lastUsedAt.toISOString() : null,
    createdAt: w.createdAt.toISOString(),
    updatedAt: w.updatedAt.toISOString(),
  };
}

// ─── The rows ────────────────────────────────────────────────────────────────

export type CreateAiWorkerInput = {
  ownerId: string;
  kind: AiWorkerKind;
  name: string;
  provider: string;
  model: string;
  apiKeyId?: string | null;
  systemPrompt?: string | null;
  params?: AiWorkerParams;
  enabled?: boolean;
  priority?: number;
  isDefault?: boolean;
  slug?: string;
  /** Optional BACKUP chat route (chat-shaped workers; migration 0062). A chat
   *  backup may be a different provider+model. */
  backupProvider?: string | null;
  backupModel?: string | null;
  backupApiKeyId?: string | null;
  backupEnabled?: boolean;
  /** Per-route host + tailnet flag (migration 0063). */
  baseUrl?: string | null;
  viaTailnet?: boolean;
  backupBaseUrl?: string | null;
  backupViaTailnet?: boolean;
  /** The login that paired a route's vault key with its base URL
   *  (model-routes.ts); null for the brain owner. */
  configuredBy?: string | null;
};

/** Build a default slug that includes the kind, so logs are
 *  self-explanatory. Falls back to a uuid stem if the name is empty
 *  after slugification (e.g. all unicode). */
function defaultSlug(kind: AiWorkerKind, name: string): string {
  const tail = slugify(name, { maxLength: 60 }) || crypto.randomUUID().slice(0, 8);
  return `${kind}-${tail}`;
}

export async function createAiWorker(input: CreateAiWorkerInput): Promise<AiWorker> {
  const row: NewAiWorker = {
    ownerId: input.ownerId,
    slug: input.slug ?? defaultSlug(input.kind, input.name),
    name: input.name.trim().slice(0, 120) || 'Unnamed worker',
    kind: input.kind,
    provider: input.provider,
    model: input.model,
    apiKeyId: input.apiKeyId ?? null,
    systemPrompt: input.systemPrompt ?? null,
    params: (input.params ?? {}) as AiWorkerParams,
    enabled: input.enabled ?? true,
    priority: input.priority ?? 100,
    isDefault: false, // set below if requested
    backupProvider: input.backupProvider ?? null,
    backupModel: input.backupModel ?? null,
    backupApiKeyId: input.backupApiKeyId ?? null,
    backupEnabled: input.backupEnabled ?? false,
    baseUrl: input.baseUrl ?? null,
    viaTailnet: input.viaTailnet ?? false,
    backupBaseUrl: input.backupBaseUrl ?? null,
    backupViaTailnet: input.backupViaTailnet ?? false,
    configuredBy: input.configuredBy ?? null,
  };
  // A worker made names its provider, base URL and vault key: the narrow
  // login holds no INSERT (access-matrix.ts NARROW_NEVER_INSERT), so it is
  // made at the full-route spot model-route.
  return await onFullSystemRoute('model-route', () =>
    db.transaction(async (tx) => {
      const [inserted] = await tx.insert(aiWorkers).values(row).returning();
      if (!inserted) throw new Error('createAiWorker: insert returned no row');
      if (input.isDefault) {
        // Clear any existing default for this kind, then set this one.
        await tx
          .update(aiWorkers)
          .set({ isDefault: false, updatedAt: new Date() })
          .where(
            and(
              eq(aiWorkers.ownerId, inserted.ownerId),
              eq(aiWorkers.kind, inserted.kind),
              eq(aiWorkers.isDefault, true),
            ),
          );
        const [updated] = await tx
          .update(aiWorkers)
          .set({ isDefault: true, updatedAt: new Date() })
          .where(eq(aiWorkers.id, inserted.id))
          .returning();
        return updated ?? inserted;
      }
      return inserted;
    }),
  );
}

export type UpdateAiWorkerInput = Partial<
  Pick<
    AiWorker,
    | 'name'
    | 'provider'
    | 'model'
    | 'apiKeyId'
    | 'systemPrompt'
    | 'params'
    | 'enabled'
    | 'priority'
    | 'backupProvider'
    | 'backupModel'
    | 'backupApiKeyId'
    | 'backupEnabled'
    | 'baseUrl'
    | 'viaTailnet'
    | 'backupBaseUrl'
    | 'backupViaTailnet'
    | 'configuredBy'
  >
>;

export async function updateAiWorker(
  ownerId: string,
  id: string,
  patch: UpdateAiWorkerInput,
): Promise<AiWorker | null> {
  const set = { ...patch, updatedAt: new Date() };
  const write = () =>
    db
      .update(aiWorkers)
      .set(set)
      .where(and(eq(aiWorkers.id, id), eq(aiWorkers.ownerId, ownerId)))
      .returning();
  // Its prompt and params (what it runs, a kind's extraction prompt and
  // limits): skill-text; its vault key, base URL, configuring login,
  // provider or model: model-route; an edit of both enters both
  // (narrow-spots.ts NARROW_TABLE_SPOTS).
  const [row] = await onNarrowSpots(aiWorkers, 'update', set, write);
  return row ?? null;
}

/** Atomic default swap. Clears the prior default for (ownerId, kind)
 *  before flipping the new one, otherwise the partial unique index
 *  refuses the update. Returns the updated row or null if the id is
 *  not found / not owned. */
export async function setDefaultWorker(ownerId: string, id: string): Promise<AiWorker | null> {
  // The kind's default (which worker answers it) is not the narrow login's
  // (0324: is_default only off): the full-route spot model-route.
  return await onFullSystemRoute('model-route', () => setDefaultWorkerTx(ownerId, id));
}

async function setDefaultWorkerTx(ownerId: string, id: string): Promise<AiWorker | null> {
  return await db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(aiWorkers)
      .where(and(eq(aiWorkers.id, id), eq(aiWorkers.ownerId, ownerId)))
      .limit(1);
    if (!target) return null;
    await tx
      .update(aiWorkers)
      .set({ isDefault: false, updatedAt: new Date() })
      .where(
        and(
          eq(aiWorkers.ownerId, ownerId),
          eq(aiWorkers.kind, target.kind),
          eq(aiWorkers.isDefault, true),
        ),
      );
    const [updated] = await tx
      .update(aiWorkers)
      .set({ isDefault: true, updatedAt: new Date() })
      .where(eq(aiWorkers.id, id))
      .returning();
    return updated ?? null;
  });
}

export async function getAiWorker(ownerId: string, id: string): Promise<AiWorker | null> {
  const [row] = await db
    .select()
    .from(aiWorkers)
    .where(and(eq(aiWorkers.id, id), eq(aiWorkers.ownerId, ownerId)))
    .limit(1);
  return row ?? null;
}

export async function listAiWorkers(ownerId: string): Promise<AiWorker[]> {
  return await db
    .select()
    .from(aiWorkers)
    .where(eq(aiWorkers.ownerId, ownerId))
    .orderBy(aiWorkers.kind, desc(aiWorkers.priority), desc(aiWorkers.updatedAt));
}

export async function listAiWorkersByKind(
  ownerId: string,
  kind: AiWorkerKind,
): Promise<AiWorker[]> {
  return await db
    .select()
    .from(aiWorkers)
    .where(and(eq(aiWorkers.ownerId, ownerId), eq(aiWorkers.kind, kind)))
    .orderBy(desc(aiWorkers.priority), desc(aiWorkers.updatedAt));
}

// ─── The live catalog check ──────────────────────────────────────────────────

/** Worker kinds whose models come from OpenRouter's chat catalog, the set
 *  `/api/v1/models` actually enumerates. TTS/STT/embedding/image ids live in
 *  other rosters, so checking them here would false-reject valid config. */
const CHAT_CATALOG_KINDS = new Set([
  'reflector',
  'extractor',
  'summarizer',
  'vision',
  'document',
  'scan_reader',
  'search',
  'search_advanced',
  'narrator',
  'suggester',
  // The decider's model is in the same catalog (OpenRouter lists Jev with
  // output modality `decisions`); the existence check applies, and the
  // `decider` pool refuses a chat model and a decision model that cannot
  // take the request (decision-models.ts).
  'decider',
  // The translator runs a plain chat model; its pool's contract (text out)
  // is its fit check.
  'translator',
]);

/**
 * Validate an OpenRouter model id against the LIVE catalog at save time.
 * Returns the error message to reject with, or null to allow.
 *
 * Exists because a bad id fails SILENTLY at call time: the 2026-08-31
 * incident put a nonexistent id on a vision worker and nine drawing sheets
 * indexed with no text while every trace read "success". Fail-open by
 * design: an unloaded/unreachable catalog allows the save (a provider
 * outage must never lock an operator out of their own config); only a
 * loaded catalog that positively lacks the id rejects. `~`-prefixed
 * auto-updating aliases are real catalog entries and pass.
 *
 * The box policy's model block is checked first, for every provider.
 *
 * Two checks: the id must EXIST, and it must do the kind's job (see the
 * modality note below, which is what keeps an image generator off a vision
 * worker).
 */
export async function openRouterModelIssue(opts: {
  kind: string;
  provider: string | null | undefined;
  model: string | null | undefined;
}): Promise<string | null> {
  // The box policy's model block first (docs/policy.md), on every provider:
  // a blocked model is never saved by hand.
  const blocked = modelPolicyIssue(opts.provider, opts.model);
  if (blocked) return blocked;
  if (opts.provider !== 'openrouter' || !opts.model) return null;
  if (!CHAT_CATALOG_KINDS.has(opts.kind)) return null;
  const { refreshModelCatalog, catalogHasModel, catalogModalities, catalogSuggestions } =
    await import('@mantle/tracing');
  await refreshModelCatalog();
  if (catalogHasModel(opts.model) === false) {
    const suggestions = catalogSuggestions(opts.model);
    return (
      `Model '${opts.model}' is not in OpenRouter's catalog — a worker saved with it fails silently at call time.` +
      (suggestions.length ? ` Did you mean: ${suggestions.join(', ')}?` : '')
    );
  }
  // Second failure mode, same silence: an id that EXISTS but does the wrong
  // job. Image generators (google/gemini-3-pro-image, openai/gpt-5-image)
  // accept image input exactly like a vision model does, so they pass every
  // input-side check, then bill image-generation tokens and hand back a
  // picture where the worker expected text. Only `output_modalities` catches
  // it. Every kind in CHAT_CATALOG_KINDS is also a curated-pool id, so the
  // pool's own modality contract is the check. Routers are exempt: their
  // modalities are the UNION over everything they might route to, which says
  // nothing about the model that actually answers.
  if (!isRouterSlug(opts.model)) {
    const issue = poolModelIssue(opts.kind, catalogModalities(opts.model), opts.model);
    if (issue) return `Model '${opts.model}' does not fit a ${opts.kind} worker: ${issue}`;
  }
  return null;
}

/** OpenRouter's meta-routers (`openrouter/auto`, `…/auto-beta`). */
function isRouterSlug(model: string): boolean {
  return /^openrouter\/auto/i.test(model.trim());
}

// ─── The saves ───────────────────────────────────────────────────────────────

/** A save refused, with the HTTP status a route answers it with and the
 *  code both surfaces send (@mantle/std error-codes.ts; `model_policy` is
 *  the box policy's model block, the code the client already reads). A
 *  slug taken (ConflictError, 409) and a key id that names no key
 *  (InputError, 400) are thrown: the one domain error table answers them
 *  on both surfaces (@mantle/std domain-errors.ts). */
export type AiWorkerRefusal = {
  ok: false;
  status: 400 | 403 | 404;
  error: string;
  code: 'bad_input' | 'forbidden' | 'not_found' | 'model_policy';
};

export type AiWorkerSaved = { ok: true; worker: AiWorker } | AiWorkerRefusal;

const NOT_FOUND: AiWorkerRefusal = {
  ok: false,
  status: 404,
  error: 'not found',
  code: 'not_found',
};
const badInput = (error: string): AiWorkerRefusal => ({
  ok: false,
  status: 400,
  error,
  code: 'bad_input',
});
const forbidden = (error: string): AiWorkerRefusal => ({
  ok: false,
  status: 403,
  error,
  code: 'forbidden',
});

/** The longest name or slug a worker takes (the route's body says so too). */
const NAME_MAX = 120;

/** The name and slug caps, on a make and a change alike. */
function lengthIssue(fields: { name?: string; slug?: string }): AiWorkerRefusal | null {
  for (const key of ['name', 'slug'] as const) {
    const v = fields[key];
    if (v !== undefined && v.length > NAME_MAX) {
      return badInput(`${key} is at most ${NAME_MAX} characters (got ${v.length}).`);
    }
  }
  return null;
}

const policyRefusal = (error: string): AiWorkerRefusal => ({
  ok: false,
  status: 403,
  error,
  code: 'model_policy',
});

/** What a new worker's save takes: the row's fields, with no owner and no
 *  configurer (the save stamps it). */
export type NewAiWorkerFields = Omit<CreateAiWorkerInput, 'ownerId' | 'configuredBy' | 'params'> & {
  params?: Record<string, unknown>;
};

/** What a patch takes: kind and slug never change; the default flips with
 *  saveAiWorkerDefault. A field absent keeps the stored value. */
export type AiWorkerPatch = Omit<UpdateAiWorkerInput, 'configuredBy' | 'params'> & {
  params?: Record<string, unknown>;
};

/** The embedder resolves its model through a cache: a save of an embedding
 *  worker drops it NOW (the next ingest or recall would otherwise use the
 *  old model for about 60 s). */
function afterSave(ownerId: string, worker: Pick<AiWorker, 'kind'> | null): void {
  if (worker?.kind === 'embedding') clearEmbeddingModelCache(ownerId);
}

/** Make a worker. The order of the rules is the route's: the policy
 *  block, the keys area for a key paired with a host, the catalog, then
 *  the row (a slug taken: ConflictError; a key id that names no key:
 *  InputError). */
export async function saveNewAiWorker(
  ownerId: string,
  writer: RouteWriter,
  input: NewAiWorkerFields,
): Promise<AiWorkerSaved> {
  const tooLong = lengthIssue(input);
  if (tooLong) return tooLong;
  // A backup that is off runs nothing: not checked.
  const blocked = modelRoutesPolicyIssue([
    [input.provider, input.model, input.baseUrl],
    [input.backupEnabled ? input.backupProvider : null, input.backupModel, input.backupBaseUrl],
  ]);
  if (blocked) return policyRefusal(blocked);
  const pairs = modelRoutesRepaired(null, input, AGENT_ROUTES);
  if (pairs) {
    const refused = await writer.vaultPairRefusal();
    if (refused) return forbidden(refused);
  }
  // Save-time catalog check: a bad OpenRouter id fails SILENTLY at call
  // time, so the save is where it must be caught. Fail-open when the
  // catalog is unreachable.
  for (const [provider, model] of [
    [input.provider, input.model],
    [input.backupProvider, input.backupModel],
  ] as const) {
    const issue = await openRouterModelIssue({ kind: input.kind, provider, model });
    if (issue) return badInput(issue);
  }
  return await conflictOnUnique('A worker with that slug already exists.', async () => {
    const { params, ...rest } = input;
    // createAiWorker honours isDefault atomically in its own transaction.
    const worker = await inputOnMissingRef(ROUTE_KEY_REFS.aiWorkers, () =>
      createAiWorker({
        ownerId,
        ...rest,
        ...(pairs ? { configuredBy: writer.maker } : {}),
        ...(params !== undefined ? { params: params as AiWorkerParams } : {}),
      }),
    );
    afterSave(ownerId, worker);
    return { ok: true as const, worker };
  });
}

/** Change a worker. The rules run on the worker as it will be after the
 *  patch: the keys area when the patch pairs a key with a host, the policy
 *  block, the catalog, then the row (a key id that names no key:
 *  InputError). */
export async function saveAiWorkerPatch(
  ownerId: string,
  writer: RouteWriter,
  id: string,
  patch: AiWorkerPatch,
): Promise<AiWorkerSaved> {
  const { params, ...rest } = patch;
  const tooLong = lengthIssue(rest);
  if (tooLong) return tooLong;
  const stored = await getAiWorker(ownerId, id);
  if (!stored) return NOT_FOUND;
  // A vault key (the key id, or the provider's key a route without one
  // falls back to) with a base URL of the writer's choosing is the keys
  // area's, and the row records who paired them (model-routes.ts).
  let configuredBy: { configuredBy?: string | null } = {};
  if (modelRoutesTouched(rest, AGENT_ROUTES) && modelRoutesRepaired(stored, rest, AGENT_ROUTES)) {
    const refused = await writer.vaultPairRefusal();
    if (refused) return forbidden(refused);
    configuredBy = { configuredBy: writer.maker };
  }
  // The box policy's model block on the routes as they will be after the
  // patch, each with its own base URL.
  if (
    modelPolicySet() &&
    (rest.provider !== undefined ||
      rest.model !== undefined ||
      rest.baseUrl !== undefined ||
      rest.backupProvider !== undefined ||
      rest.backupModel !== undefined ||
      rest.backupBaseUrl !== undefined ||
      rest.backupEnabled !== undefined)
  ) {
    const blocked = modelRoutesPolicyIssue([
      [
        rest.provider ?? stored.provider,
        rest.model ?? stored.model,
        rest.baseUrl !== undefined ? rest.baseUrl : stored.baseUrl,
      ],
      // A backup that is off runs nothing: not checked.
      [
        (rest.backupEnabled ?? stored.backupEnabled)
          ? rest.backupProvider !== undefined
            ? rest.backupProvider
            : stored.backupProvider
          : null,
        rest.backupModel !== undefined ? rest.backupModel : stored.backupModel,
        rest.backupBaseUrl !== undefined ? rest.backupBaseUrl : stored.backupBaseUrl,
      ],
    ]);
    if (blocked) return policyRefusal(blocked);
  }
  // Save-time catalog check against the EFFECTIVE post-patch config: a
  // patch may change only the model, only the provider, or both. Fail-open
  // when the catalog is unreachable (openRouterModelIssue).
  if (
    rest.model !== undefined ||
    rest.provider !== undefined ||
    rest.backupProvider !== undefined ||
    rest.backupModel !== undefined
  ) {
    for (const [provider, model] of [
      [rest.provider ?? stored.provider, rest.model ?? stored.model],
      [
        rest.backupProvider !== undefined ? rest.backupProvider : stored.backupProvider,
        rest.backupModel !== undefined ? rest.backupModel : stored.backupModel,
      ],
    ] as const) {
      const issue = await openRouterModelIssue({ kind: stored.kind, provider, model });
      if (issue) return badInput(issue);
    }
  }
  // A key id the vault has no key for is the caller's 400.
  const worker = await inputOnMissingRef(ROUTE_KEY_REFS.aiWorkers, () =>
    updateAiWorker(ownerId, id, {
      ...rest,
      ...configuredBy,
      ...(params !== undefined ? { params: params as AiWorkerParams } : {}),
    }),
  );
  if (!worker) return NOT_FOUND;
  afterSave(ownerId, worker);
  return { ok: true, worker };
}

/** Make a worker the default for its kind (an atomic swap: the prior
 *  default is cleared in the same transaction). */
export async function saveAiWorkerDefault(ownerId: string, id: string): Promise<AiWorkerSaved> {
  const worker = await setDefaultWorker(ownerId, id);
  if (!worker) return NOT_FOUND;
  afterSave(ownerId, worker);
  return { ok: true, worker };
}

/** Delete a worker. Answers the row as it was (one statement: the
 *  delete returns it, so the embedder cache drops for one). */
export async function saveAiWorkerDelete(ownerId: string, id: string): Promise<AiWorkerSaved> {
  const [gone] = await db
    .delete(aiWorkers)
    .where(and(eq(aiWorkers.id, id), eq(aiWorkers.ownerId, ownerId)))
    .returning();
  if (!gone) return NOT_FOUND;
  afterSave(ownerId, gone);
  return { ok: true, worker: gone };
}
