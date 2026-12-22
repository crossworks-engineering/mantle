/**
 * Manifest-driven seeder — the single seeding path for the default system.
 *
 * `applyManifest(ownerId, opts)` idempotently brings the DB in line with the
 * manifest: builtin tool rows → skills → specialist agents → delegation wiring
 * → the persona's skill attach. It REPLACES the per-script wiring
 * (seedSpecialistStack + linkAssistantSkills + each seed's grant function), and
 * the CLI `bun run seed:*` scripts are now thin wrappers over it.
 *
 * Two modes:
 *   - 'gap-fill' (default, onboarding): create what's absent; for an EXISTING
 *     agent never overwrite its prompt/model/params (operator customisations) —
 *     only union skillSlugs, set toolSlugs if empty, and ensure enabled. Existing
 *     skills are left untouched. Re-running the wizard can't clobber edits.
 *   - 'overwrite' (CLI seed:*): upsert rows to the canonical manifest definition.
 *
 * The persona agent itself is NOT created here (onboarding-provision creates it
 * with the persona-bank prompt + the chosen voice/key); applyManifest only
 * attaches the persona's manifest skills + wires delegation to it.
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import { InputError, errorMessage } from '@mantle/std';
import { log } from '@mantle/tracing';
import { findProviderKeyId, findProviderKeyIds } from '@mantle/api-keys';
import {
  onFullSystemRoute,
  db,
  agents,
  heartbeats,
  profiles,
  skills,
  toolGroups,
  tools,
  type AgentMemoryConfig,
  type AgentParams,
  type AiWorkerKind,
} from '@mantle/db';
import { seedBuiltinTools, createTool, updateTool, installPipeline } from '@mantle/tools';
import { computeNextFireAt } from '@mantle/runtime/heartbeats';
import { agentWorkspaceKind } from '@mantle/runtime/agent';
import { createAiWorker, updateAiWorker, listAiWorkers } from '@/lib/ai-workers';
import {
  MANIFEST_AGENTS,
  MANIFEST_HEARTBEATS,
  MANIFEST_HTTP_TOOLS,
  MANIFEST_RECALL_MAPS,
  MANIFEST_SKILLS,
  MANIFEST_SKILL_SLUGS,
  MANIFEST_TOOL_GROUPS,
  MANIFEST_ADMIN_ONLY_GROUPS,
  MANIFEST_WORKERS,
  PERSONA_SLUG,
  PERSONA_TOOL_GROUP_SLUGS,
  DELEGATE_SLUGS,
  EDITION_PACK,
  type ManifestAgent,
  type ManifestHttpTool,
  type ManifestSkill,
  type ManifestToolGroup,
} from './manifest';
import {
  convergeManifestSkills,
  specialistParamsTarget,
  TEAM_RESPONDER_SLUG,
} from './reconcile-util';
import { EDITION_MANIFEST } from './edition';
import {
  createRecallMap,
  deleteRecallMap,
  loadProfilePreferences,
  putRecallCard,
  updateProfilePreferences,
} from '@mantle/content';
import { adoptWorkerParams, resolveWorkerRoute } from './worker-route';
import { resolveEffectivePersona } from './persona';
import { seedCuratedModelPools } from '../model-pools-seed';
import type { AdoptKind } from '@mantle/client-types';
import { envDynamic } from '@mantle/config';

export type { AdoptKind };

export type ApplyMode = 'gap-fill' | 'overwrite';
export type ApplyManifestOpts = {
  /** Restrict to these AGENT slugs (CLI per-agent seeds). Omitted = all specialists. */
  only?: string[];
  /** Restrict to these SKILL slugs (CLI per-skill seeds). Omitted = all skills. */
  onlySkills?: string[];
  mode?: ApplyMode;
  /** Override the mode for SKILLS only. Lets the boot reconcile force-sync
   *  manifest-owned skill bodies ('overwrite') while leaving agents gap-filled
   *  (prompts/params/model untouched, no OpenRouter key required). Defaults to
   *  `mode`. Operator-authored skills (not in MANIFEST_SKILLS) are never seen
   *  by this loop, so they're never touched. */
  skillMode?: ApplyMode;
};
export type ApplyManifestResult = {
  seededSkills: string[];
  seededAgents: string[];
  /** Heartbeats CREATED this run. Empty when they already existed — the seeder
   *  is create-only, so this is "what's new", not "what's installed". */
  seededHeartbeats: string[];
};

async function resolveOpenRouterKeyId(ownerId: string): Promise<string> {
  const id = await findProviderKeyId(ownerId, 'openrouter');
  if (!id) {
    throw new InputError(
      "No 'openrouter' API key found. Add one under Settings → Provider keys (/settings/keys) first.",
    );
  }
  return id;
}

/** service to api_key id for this owner: the key an unpinned lookup uses
 *  ('default' first, else the oldest). */
async function keyIdByService(ownerId: string): Promise<Record<string, string>> {
  return Object.fromEntries(await findProviderKeyIds(ownerId));
}

export type SeedWorkersResult = {
  created: { kind: string; name: string; provider: string; model: string }[];
  skipped: string[];
};

/**
 * Seed AI workers from MANIFEST_WORKERS — the single source for worker
 * models/params/routing, shared by onboarding and the boot reconcile. Idempotent:
 * a kind that already has a worker is left untouched (never re-models an existing
 * worker — operator cost choices stand). Picks each worker's route via
 * resolveWorkerRoute (voice upgrades to xAI when that key exists) and skips a
 * worker whose route has no key. `requiredOnly` (the reconcile path) seeds just
 * the always-on indexing workers, leaving optional media workers to onboarding.
 */
export async function seedManifestWorkers(
  ownerId: string,
  opts: { requiredOnly?: boolean } = {},
): Promise<SeedWorkersResult> {
  const [keys, existing] = await Promise.all([keyIdByService(ownerId), listAiWorkers(ownerId)]);
  const keyServices = new Set(Object.keys(keys));
  const haveKind = new Set(existing.map((w) => w.kind));
  const created: SeedWorkersResult['created'] = [];
  const skipped: string[] = [];
  for (const w of MANIFEST_WORKERS) {
    if (haveKind.has(w.kind)) continue;
    if (opts.requiredOnly && !w.required) continue;
    const route = resolveWorkerRoute(w, keyServices);
    if (!route) {
      skipped.push(`${w.kind} (no ${w.provider} key)`);
      continue;
    }
    await createAiWorker({
      ownerId,
      kind: w.kind,
      name: w.name,
      provider: route.provider,
      model: route.model,
      apiKeyId: keys[route.keyService]!,
      params: route.params,
      enabled: w.enabled ?? true,
      isDefault: true,
    });
    created.push({ kind: w.kind, name: w.name, provider: route.provider, model: route.model });
    haveKind.add(w.kind);
  }
  return { created, skipped };
}

/** The host fields a manifest route writes over a stored one (the Studio
 *  reset, the config adopt): no base URL and no tailnet on either route, so
 *  the vault key it sets goes to the provider's own host, and configured_by
 *  null (nothing is paired, the anchor's). The backup's base URL is cleared
 *  too: configured_by covers both routes, and a null stamp must not vouch
 *  for a backup host some other login paired. With its host gone the backup
 *  is switched off: a backup left on would send its
 *  key to the provider's own host, a route nobody chose. */
const MANIFEST_ROUTE_HOST = {
  baseUrl: null,
  viaTailnet: false,
  backupEnabled: false,
  backupBaseUrl: null,
  backupViaTailnet: false,
  configuredBy: null,
} as const;

function union(a: readonly string[], b: readonly string[]): string[] {
  const out = [...a];
  for (const x of b) if (!out.includes(x)) out.push(x);
  return out;
}

async function upsertSkill(ownerId: string, def: ManifestSkill, mode: ApplyMode): Promise<void> {
  const [existing] = await db
    .select({ id: skills.id })
    .from(skills)
    .where(and(eq(skills.ownerId, ownerId), eq(skills.slug, def.slug)))
    .limit(1);
  if (existing) {
    // gap-fill leaves an existing (possibly operator-edited) skill untouched.
    if (mode === 'overwrite') {
      await db
        .update(skills)
        .set({
          name: def.name,
          description: def.description,
          instructions: def.instructions,
          // Converge the state template alongside the body it belongs to, but
          // ONLY when the manifest declares one. Omitted means no opinion, so
          // an operator's value survives rather than being wiped to {}.
          ...(def.defaultState ? { defaultState: def.defaultState } : {}),
          enabled: true,
          updatedAt: new Date(),
        })
        .where(eq(skills.id, existing.id));
    }
    return;
  }
  await db.insert(skills).values({
    ownerId,
    slug: def.slug,
    name: def.name,
    description: def.description,
    instructions: def.instructions,
    defaultState: def.defaultState ?? {},
    enabled: true,
  });
}

/** Seed a tool group row. Capability-only bundle (docs/tools-and-skills.md).
 *  Like skills: gap-fill leaves an existing (operator-edited) group untouched;
 *  overwrite upserts to the canonical manifest membership. */
async function upsertToolGroup(
  ownerId: string,
  def: ManifestToolGroup,
  mode: ApplyMode,
): Promise<void> {
  const [existing] = await db
    .select({ id: toolGroups.id, adminOnly: toolGroups.adminOnly })
    .from(toolGroups)
    .where(and(eq(toolGroups.ownerId, ownerId), eq(toolGroups.slug, def.slug)))
    .limit(1);
  // adminOnly only ever turns ON from the manifest, in every
  // mode: it narrows who may run the group, never widens.
  const adminOnly = MANIFEST_ADMIN_ONLY_GROUPS.includes(def.slug);
  if (existing && adminOnly && !existing.adminOnly) {
    await db
      .update(toolGroups)
      .set({ adminOnly: true, updatedAt: new Date() })
      .where(eq(toolGroups.id, existing.id));
  }
  if (existing) {
    if (mode === 'overwrite') {
      await db
        .update(toolGroups)
        .set({
          name: def.name,
          description: def.description,
          toolSlugs: def.toolSlugs,
          enabled: true,
          updatedAt: new Date(),
        })
        .where(eq(toolGroups.id, existing.id));
    }
    return;
  }
  await db.insert(toolGroups).values({
    ownerId,
    slug: def.slug,
    name: def.name,
    description: def.description,
    toolSlugs: def.toolSlugs,
    adminOnly,
    enabled: true,
  });
}

/** Seed a manifest HTTP tool (e.g. Mapbox geocoding). Like skills/groups:
 *  gap-fill leaves an existing tool untouched (operator may have edited it);
 *  overwrite re-syncs it to the manifest. Never clobbers a non-http tool that
 *  happens to share the slug (a human-authored shell tool, say). The tool sits
 *  dormant until the user adds the `{{secret:…}}` key it references. */
async function upsertHttpTool(
  ownerId: string,
  def: ManifestHttpTool,
  mode: ApplyMode,
): Promise<void> {
  const [existing] = await db
    .select({ id: tools.id, handler: tools.handler })
    .from(tools)
    .where(and(eq(tools.ownerId, ownerId), eq(tools.slug, def.slug)))
    .limit(1);
  if (existing) {
    if (mode === 'overwrite' && existing.handler?.kind === 'http') {
      await updateTool(ownerId, existing.id, {
        name: def.name,
        description: def.description,
        inputSchema: def.inputSchema,
        handler: def.handler,
        requiresConfirm: def.requiresConfirm ?? false,
        enabled: true,
      });
    }
    return;
  }
  await createTool(ownerId, {
    slug: def.slug,
    name: def.name,
    description: def.description,
    inputSchema: def.inputSchema,
    handler: def.handler,
    requiresConfirm: def.requiresConfirm ?? false,
    enabled: true,
  });
}

async function upsertAgent(
  ownerId: string,
  def: ManifestAgent,
  apiKeyId: string,
  mode: ApplyMode,
): Promise<void> {
  const model = (def.envModelVar ? envDynamic(def.envModelVar) : undefined) || def.model;
  // P6: manifest agents are authored as pure tool GROUPS — the runtime effective
  // set is the union of the granted groups' tools. (The `agents.tool_slugs`
  // column was dropped in migration 0083.)
  const groupSlugs = def.toolGroupSlugs ?? [];
  const [existing] = await db
    .select({
      id: agents.id,
      skillSlugs: agents.skillSlugs,
      toolGroupSlugs: agents.toolGroupSlugs,
    })
    .from(agents)
    .where(and(eq(agents.ownerId, ownerId), eq(agents.slug, def.slug)))
    .limit(1);

  if (!existing) {
    const [made] = await db
      .insert(agents)
      .values({
        ownerId,
        slug: def.slug,
        name: def.name,
        description: def.description,
        role: def.role,
        provider: 'openrouter',
        model,
        apiKeyId,
        systemPrompt: def.systemPrompt ?? '',
        skillSlugs: def.skillSlugs,
        toolGroupSlugs: groupSlugs,
        params: def.params as AgentParams,
        memoryConfig: (def.memoryConfig ?? {}) as AgentMemoryConfig,
        priority: def.priority,
        enabled: true,
      })
      .returning({ id: agents.id });
    // The Team responder's paid `translate` is granted once
    // (reconcileWorkspaceDelegation): a responder made holding it is
    // recorded as granted, so an owner's removal before the first reconcile
    // sticks too.
    if (
      made &&
      def.slug === TEAM_RESPONDER_SLUG &&
      groupSlugs.includes('translate') &&
      // Only onto a profile that exists: the stamp never makes the owner's
      // profile row ahead of onboarding.
      (
        await db
          .select({ id: profiles.userId })
          .from(profiles)
          .where(eq(profiles.userId, ownerId))
          .limit(1)
      ).length > 0
    ) {
      const granted = (await loadProfilePreferences(ownerId)).workspaceDelegationGranted ?? {};
      const listed = granted[made.id] ?? [];
      if (!listed.includes('group:translate')) {
        await updateProfilePreferences(ownerId, {
          workspaceDelegationGranted: { ...granted, [made.id]: [...listed, 'group:translate'] },
        });
      }
    }
    return;
  }

  if (mode === 'overwrite') {
    await db
      .update(agents)
      .set({
        name: def.name,
        description: def.description,
        role: def.role,
        // The manifest route is the provider's own host: a reset must not
        // leave the manifest key paired with a stored base URL. With no base URL on either route nothing is paired, so the
        // configurer is the anchor's (null).
        ...MANIFEST_ROUTE_HOST,
        provider: 'openrouter',
        model,
        apiKeyId,
        systemPrompt: def.systemPrompt ?? '',
        skillSlugs: def.skillSlugs,
        toolGroupSlugs: groupSlugs,
        params: def.params as AgentParams,
        memoryConfig: (def.memoryConfig ?? {}) as AgentMemoryConfig,
        enabled: true,
        updatedAt: new Date(),
      })
      .where(eq(agents.id, existing.id));
    return;
  }

  // gap-fill: additive only — never touch prompt/model/params.
  const mergedSkills = union(existing.skillSlugs ?? [], def.skillSlugs);
  const mergedGroups = union(existing.toolGroupSlugs ?? [], groupSlugs);
  const set: Record<string, unknown> = { enabled: true, updatedAt: new Date() };
  if (mergedSkills.length !== (existing.skillSlugs ?? []).length) set.skillSlugs = mergedSkills;
  if (mergedGroups.length !== (existing.toolGroupSlugs ?? []).length)
    set.toolGroupSlugs = mergedGroups;
  await db.update(agents).set(set).where(eq(agents.id, existing.id));
}

/**
 * Add `add` to an agent's memory_config.delegate_to, the slugs it does not
 * list, in their order after its own: ONE update that reads the row it
 * writes (a jsonb array union in SQL), so nothing the list holds is ever
 * dropped and a Studio edit between the read and the write is kept. A
 * delegate is a grant (memory_config's delegate_to, 0321): the full route's
 * assistant-grant spot, as wireDelegation. True when the row changed.
 */
export async function addAgentDelegates(agentId: string, add: readonly string[]): Promise<boolean> {
  if (add.length === 0) return false;
  const want = sql`ARRAY[${sql.join(
    add.map((s) => sql`${s}`),
    sql`, `,
  )}]::text[]`;
  const cur = sql`(case when jsonb_typeof(${agents.memoryConfig}->'delegate_to') = 'array'
    then ${agents.memoryConfig}->'delegate_to' else '[]'::jsonb end)`;
  const changed = await onFullSystemRoute('assistant-grant', () =>
    db
      .update(agents)
      .set({
        memoryConfig: sql`jsonb_set(coalesce(${agents.memoryConfig}, '{}'::jsonb), '{delegate_to}',
          ${cur} || coalesce((select jsonb_agg(d order by i) from unnest(${want})
            with ordinality as u(d, i) where not (${cur} ? d)), '[]'::jsonb))`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(agents.id, agentId),
          sql`exists (select 1 from unnest(${want}) as u(d) where not (${cur} ? d))`,
        ),
      )
      .returning({ id: agents.id }),
  );
  return changed.length > 0;
}

/**
 * Wire each in-scope delegate specialist into the delegate_to of every enabled
 * entry-point agent (responder/assistant) of the Admin workspace or of no
 * workspace: additive, slug-agnostic (so it works whether the persona is the
 * manifest 'assistant' or an operator persona like 'telegram-default'). Only
 * adds when missing. The assistant of a workspace other than Admin is never
 * reached here: its delegates are granted once by
 * reconcileWorkspaceDelegation (the `workspaceDelegationGranted` marker), so
 * a delegate its owner removed stays removed through a specialist's reset or
 * adopt, which call this.
 */
async function wireDelegation(ownerId: string, delegateSlugs: string[]): Promise<void> {
  if (delegateSlugs.length === 0) return;
  const entryRows = await db
    .select({
      id: agents.id,
      ownerId: agents.ownerId,
      role: agents.role,
      memoryConfig: agents.memoryConfig,
      workspaceId: agents.workspaceId,
    })
    .from(agents)
    .where(and(eq(agents.ownerId, ownerId), eq(agents.enabled, true)));
  const entries = entryRows.filter((r) => r.role === 'responder' || r.role === 'assistant');
  for (const entry of entries) {
    // The agent's workspace kind, by the runtime's one reading of it; an
    // archived or missing workspace (a throw there) is skipped too.
    const kind = await agentWorkspaceKind(entry).catch(() => 'workspace' as const);
    if (kind === 'workspace') continue;
    const mc = (entry.memoryConfig ?? {}) as AgentMemoryConfig & { delegate_to?: string[] };
    const current = Array.isArray(mc.delegate_to) ? mc.delegate_to : [];
    const missing = delegateSlugs.filter((s) => !current.includes(s));
    if (missing.length === 0) continue;
    // The one delegate merge (a grant, at assistant-grant): a jsonb union
    // that keeps every entry the row holds when it writes.
    await addAgentDelegates(entry.id, missing);
  }
}

/**
 * Sync the persona's manifest skill links to the persona agent.
 *
 * - gap-fill (onboarding / per-agent CLI seeds): ADD-only — attach the persona's
 *   manifest skills, never remove (a stale-but-attached skill is left alone).
 * - overwrite (boot reconcile / operator "adopt from template"): CONVERGE — also
 *   DROP a manifest-owned skill the persona no longer carries in the manifest
 *   (e.g. `rich_writing` after the chat_writing split). Operator-authored skills
 *   (not in MANIFEST_SKILL_SLUGS) are never touched.
 *
 * Either way, only skills whose row exists + is enabled are attached.
 */
async function syncPersonaSkills(
  ownerId: string,
  skillMode: ApplyMode = 'gap-fill',
  targetSlug: string = PERSONA_SLUG,
): Promise<void> {
  const persona = MANIFEST_AGENTS.find((a) => a.isPersona);
  if (!persona) return;
  const [row] = await db
    .select({ id: agents.id, skillSlugs: agents.skillSlugs })
    .from(agents)
    .where(and(eq(agents.ownerId, ownerId), eq(agents.slug, targetSlug)))
    .limit(1);
  if (!row) return; // persona created by onboarding-provision; absent on operator brains
  // Only attach skills whose row exists + is enabled.
  const present = persona.skillSlugs.length
    ? await db
        .select({ slug: skills.slug })
        .from(skills)
        .where(
          and(
            eq(skills.ownerId, ownerId),
            eq(skills.enabled, true),
            inArray(skills.slug, persona.skillSlugs),
          ),
        )
    : [];
  const addable = present.map((p) => p.slug);
  const next =
    skillMode === 'overwrite'
      ? convergeManifestSkills(row.skillSlugs, persona.skillSlugs, MANIFEST_SKILL_SLUGS, addable)
      : union(row.skillSlugs ?? [], addable);
  const current = row.skillSlugs ?? [];
  const changed = next.length !== current.length || next.some((s, i) => s !== current[i]);
  if (!changed) return;
  await db
    .update(agents)
    .set({ skillSlugs: next, updatedAt: new Date() })
    .where(eq(agents.id, row.id));
}

/**
 * Seed the capability SUBSTRATE that agent tool-grants resolve against: the
 * builtin tool ROWS + the manifest tool GROUPS (P6: groups are the sole grant).
 * Idempotent. MUST run before any agent is granted those groups — onboarding
 * seeds this before the persona so a group grant never dangles (resolves to 0
 * tools) even if a later step fails. applyManifest runs it as its first step.
 */
/** The builtin tool rows and the tool groups (onboarding's provision): a
 *  tool made names its handler and a group
 *  its tools, neither the narrow login's to write, so the seed runs at the
 *  full-route spot tool-group-grant. */
export async function seedToolCapabilities(
  ownerId: string,
  mode: ApplyMode = 'gap-fill',
): Promise<{ builtinsSkipped: number }> {
  return onFullSystemRoute('tool-group-grant', () => seedToolCapabilitiesHere(ownerId, mode));
}

async function seedToolCapabilitiesHere(
  ownerId: string,
  mode: ApplyMode,
): Promise<{ builtinsSkipped: number }> {
  // Builtin tool rows must exist for the slugs the groups/agents reference.
  const { skipped: builtinsSkipped } = await seedBuiltinTools(ownerId);
  // Seeded HTTP tools (e.g. Mapbox geocoding) — referenced by tool groups too,
  // so they must exist before group upserts (a group bundling mapbox_* would
  // otherwise resolve short at runtime). Dormant until the user adds the key.
  for (const def of MANIFEST_HTTP_TOOLS) await upsertHttpTool(ownerId, def, mode);
  // Tool groups (capability bundles) — the unit every agent grants.
  for (const def of MANIFEST_TOOL_GROUPS) await upsertToolGroup(ownerId, def, mode);
  return { builtinsSkipped };
}

/**
 * Seed the manifest heartbeats. **CREATE-ONLY, on purpose.**
 *
 * Every other manifest section converges: reconcile overwrites the body, the
 * membership, the route. A heartbeat must not, because its row mixes three
 * things the product does not own:
 *
 *   - an operator DECISION (`status` — paused means the owner switched it off),
 *   - operator TUNING (`schedule`, `quiet_hours`, `surface`),
 *   - live RUNTIME state (`next_fire_at`, `fire_count`, `last_fired_at`).
 *
 * Converging any of those on a boot reconcile is a bug with teeth: re-arming
 * `next_fire_at` every boot means a box that redeploys weekly never fires at
 * all, and resetting `status` silently un-pauses something the owner turned
 * off. Both are worse than the heartbeat simply being out of date.
 *
 * So an existing row is left alone, with ONE exception: a `skill_slug` that no
 * longer names a real skill is re-pointed, because the fire loop auto-pauses a
 * heartbeat whose skill is missing (fire.ts) and a manifest rename would
 * otherwise quietly kill it.
 *
 * The answering agent is the brain's EFFECTIVE persona, not the literal slug
 * `assistant` — a brain whose persona was renamed still gets a working
 * heartbeat instead of a dangling `agent_slug`.
 */
/** The manifest's heartbeats made (their schedule, assistant, skill and
 *  maker): the full-route spot heartbeat-maker. */
export async function seedManifestHeartbeats(ownerId: string): Promise<string[]> {
  return onFullSystemRoute('heartbeat-maker', () => seedManifestHeartbeatsHere(ownerId));
}

async function seedManifestHeartbeatsHere(ownerId: string): Promise<string[]> {
  if (MANIFEST_HEARTBEATS.length === 0) return [];

  const personaRows = await db
    .select({
      slug: agents.slug,
      role: agents.role,
      enabled: agents.enabled,
      priority: agents.priority,
    })
    .from(agents)
    .where(eq(agents.ownerId, ownerId));
  const persona = resolveEffectivePersona(personaRows);
  if (!persona) return []; // no responder yet (pre-onboarding) — nothing to attach to.

  const created: string[] = [];
  for (const def of MANIFEST_HEARTBEATS) {
    const [existing] = await db
      .select({ id: heartbeats.id, skillSlug: heartbeats.skillSlug })
      .from(heartbeats)
      .where(and(eq(heartbeats.ownerId, ownerId), eq(heartbeats.slug, def.slug)))
      .limit(1);

    if (existing) {
      // Only heal a dangling skill reference. Everything else is the owner's.
      if (existing.skillSlug !== def.skillSlug) {
        const [skillRow] = await db
          .select({ slug: skills.slug })
          .from(skills)
          .where(and(eq(skills.ownerId, ownerId), eq(skills.slug, existing.skillSlug)))
          .limit(1);
        if (!skillRow) {
          await db
            .update(heartbeats)
            .set({ skillSlug: def.skillSlug, updatedAt: new Date() })
            .where(eq(heartbeats.id, existing.id));
        }
      }
      continue;
    }

    const schedule = {
      kind: def.scheduleKind,
      every_minutes: def.everyMinutes,
      jitter_minutes: def.jitterMinutes,
    } as const;
    const now = new Date();
    await db.insert(heartbeats).values({
      ownerId,
      slug: def.slug,
      name: def.name,
      description: def.description,
      agentSlug: persona.slug,
      skillSlug: def.skillSlug,
      scheduleKind: def.scheduleKind,
      schedule,
      // Anchor on now, so a freshly provisioned brain waits a full interval
      // before its first fire rather than firing into an empty brain on day one.
      nextFireAt: computeNextFireAt({ schedule, anchor: now, seed: `${ownerId}:${def.slug}` }),
      surface: { kind: 'web' },
      minIdleMinutes: def.minIdleMinutes,
      quietHours: def.quietHours,
      cooldownMinutes: def.cooldownMinutes,
      status: 'active',
    });
    created.push(def.slug);
  }
  return created;
}

export async function applyManifest(
  ownerId: string,
  opts: ApplyManifestOpts = {},
): Promise<ApplyManifestResult> {
  // The manifest makes assistants and tool groups and sets their grants
  // (tool groups, tools, roles): on a narrow exit (studio reset) it runs at
  // the full-route spot assistant-grant; at boot, in a script or in the
  // login's own scope it runs where it is.
  return onFullSystemRoute('assistant-grant', () => applyManifestHere(ownerId, opts));
}

async function applyManifestHere(
  ownerId: string,
  opts: ApplyManifestOpts,
): Promise<ApplyManifestResult> {
  const mode: ApplyMode = opts.mode ?? 'gap-fill';

  // 1. Capability substrate: builtin tool rows + tool groups, before anything
  //    that grants them. See docs/tools-and-skills.md.
  await seedToolCapabilities(ownerId, mode);

  // 2. Skills (filtered by onlySkills). `skillMode` lets a caller force-sync
  //    manifest skill bodies (boot reconcile) without overwriting agents.
  const skillMode = opts.skillMode ?? mode;
  const skillDefs = opts.onlySkills
    ? MANIFEST_SKILLS.filter((s) => opts.onlySkills!.includes(s.slug))
    : MANIFEST_SKILLS;
  for (const def of skillDefs) await upsertSkill(ownerId, def, skillMode);

  // 3. Specialist agents (filtered by `only`; the persona is created elsewhere).
  const agentDefs = MANIFEST_AGENTS.filter(
    (a) => !a.isPersona && (!opts.only || opts.only.includes(a.slug)),
  );
  const seededAgents: string[] = [];
  if (agentDefs.length > 0) {
    const apiKeyId = await resolveOpenRouterKeyId(ownerId);
    for (const def of agentDefs) {
      await upsertAgent(ownerId, def, apiKeyId, mode);
      seededAgents.push(def.name);
    }
  }

  // 4. Delegation wiring for the in-scope delegate specialists.
  await wireDelegation(
    ownerId,
    agentDefs.filter((a) => a.isDelegate).map((a) => a.slug),
  );

  // 5. The persona's shared behaviour skills — converge in overwrite (reconcile)
  //    so a default skill REMOVED from the persona (e.g. rich_writing) detaches;
  //    add-only in gap-fill (onboarding / CLI).
  await syncPersonaSkills(ownerId, skillMode);

  // 6. Heartbeats — LAST, because the row points at the persona (step 3/5) and
  //    the skill (step 2), both of which must exist first. Create-only.
  const seededHeartbeats = await seedManifestHeartbeats(ownerId);

  // 7. Curated model pools — the repo-shipped template, seeded ONLY when the
  //    owner has zero curated entries (their curation is never touched).
  //    Advisory data, so best-effort: a failure must not fail provisioning.
  try {
    await seedCuratedModelPools(ownerId);
  } catch (err) {
    console.warn('[applyManifest] curated-pool seed failed (non-fatal):', err);
  }

  return { seededSkills: skillDefs.map((s) => s.slug), seededAgents, seededHeartbeats };
}

// ─── per-item adopt (the /settings/config "Adopt from template" action) ──────
//
// Applies the manifest version of ONE item to the brain on demand — the same
// writes the boot reconcile makes on a version bump, but for a single item the
// operator picked. Semantics match reconcile exactly (see ./CLAUDE.md):
//   - skill / tool-group: overwrite the body / membership to the manifest.
//   - specialist agent: MERGE — overwrite prompt/model/params (the owner's
//     param switches tool_loading / suggest_follow_up / top_p kept), UNION groups,
//     CONVERGE skills (add manifest skills + drop a retired one; operator skills
//     survive); a missing one is created + wired.
//   - persona: STRUCTURE only — union default groups + delegation, CONVERGE skills
//     (detaches a retired default like rich_writing); never the prompt/model/params.
//   - worker: create the missing one, or re-model an existing one to the route
//     (an explicit click MAY overwrite an operator-tuned model).

/** MERGE a manifest specialist onto the brain: overwrite product-owned fields,
 *  union grants. Missing → create + wire delegation. Mirrors the boot reconcile
 *  (syncSpecialistDefs + grantSpecialistCapabilities) for one agent. */
async function adoptSpecialist(ownerId: string, def: ManifestAgent): Promise<void> {
  const [row] = await db
    .select({
      id: agents.id,
      skills: agents.skillSlugs,
      groups: agents.toolGroupSlugs,
      params: agents.params,
    })
    .from(agents)
    .where(and(eq(agents.ownerId, ownerId), eq(agents.slug, def.slug)))
    .limit(1);
  if (!row) {
    await applyManifest(ownerId, { only: [def.slug], mode: 'gap-fill' });
    return;
  }
  const model = (def.envModelVar ? envDynamic(def.envModelVar) : undefined) || def.model;
  await db
    .update(agents)
    .set({
      systemPrompt: def.systemPrompt ?? '',
      model,
      // The owner's param switches stay, as in the boot reconcile.
      params: specialistParamsTarget(
        def.params,
        row.params as Record<string, unknown> | null,
      ) as AgentParams,
      // Skills converge (drop a retired manifest skill); groups stay additive.
      skillSlugs: convergeManifestSkills(row.skills, def.skillSlugs, MANIFEST_SKILL_SLUGS),
      toolGroupSlugs: union(row.groups ?? [], def.toolGroupSlugs ?? []),
      enabled: true,
      updatedAt: new Date(),
    })
    .where(eq(agents.id, row.id));
  if (def.isDelegate) await wireDelegation(ownerId, [def.slug]);
}

/** Union the manifest persona's default tool groups + delegation onto the
 *  effective persona and attach its manifest skills. Never touches the
 *  operator-owned prompt/model/params. */
async function adoptPersonaStructure(ownerId: string): Promise<void> {
  const rows = await db
    .select({
      id: agents.id,
      slug: agents.slug,
      enabled: agents.enabled,
      role: agents.role,
      priority: agents.priority,
      groups: agents.toolGroupSlugs,
      memoryConfig: agents.memoryConfig,
    })
    .from(agents)
    .where(eq(agents.ownerId, ownerId));
  const persona = resolveEffectivePersona(
    rows.map((r) => ({ slug: r.slug, enabled: r.enabled, role: r.role, priority: r.priority })),
  );
  if (!persona) throw new InputError('No persona agent to adopt onto.');
  const row = rows.find((r) => r.slug === persona.slug)!;
  const mc = (row.memoryConfig ?? {}) as AgentMemoryConfig & { delegate_to?: string[] };
  const current = Array.isArray(mc.delegate_to) ? mc.delegate_to : [];
  await db
    .update(agents)
    .set({
      toolGroupSlugs: union(row.groups ?? [], [...PERSONA_TOOL_GROUP_SLUGS]),
      memoryConfig: { ...mc, delegate_to: union(current, [...DELEGATE_SLUGS]) },
      updatedAt: new Date(),
    })
    .where(eq(agents.id, row.id));
  // Explicit operator "adopt" → converge (also detaches retired manifest skills).
  // Target the EFFECTIVE persona (an operator persona like Saskia, not necessarily
  // the `assistant` slug) so adopt actually clears what /settings/config flagged.
  await syncPersonaSkills(ownerId, 'overwrite', persona.slug);
}

/** Create the missing worker, or re-model an existing one to its manifest route. */
async function adoptWorker(ownerId: string, kind: AiWorkerKind): Promise<void> {
  const w = MANIFEST_WORKERS.find((x) => x.kind === kind);
  if (!w) throw new InputError(`Unknown manifest worker '${kind}'.`);
  const keys = await keyIdByService(ownerId);
  const route = resolveWorkerRoute(w, new Set(Object.keys(keys)));
  if (!route) {
    throw new InputError(
      `Can't adopt the '${kind}' worker — no API key for ${w.provider}. Add one under Settings → Provider keys (/settings/keys).`,
    );
  }
  const existing = (await listAiWorkers(ownerId)).find((x) => x.kind === kind);
  if (existing) {
    await updateAiWorker(ownerId, existing.id, {
      provider: route.provider,
      model: route.model,
      apiKeyId: keys[route.keyService]!,
      // The manifest route is the provider's own host (see MANIFEST_ROUTE_HOST).
      ...MANIFEST_ROUTE_HOST,
      // The decider keeps its operator switchboard (uses, gates); see adoptWorkerParams.
      params: adoptWorkerParams(kind, existing.params, route.params),
    });
  } else {
    await createAiWorker({
      ownerId,
      kind: w.kind,
      name: w.name,
      provider: route.provider,
      model: route.model,
      apiKeyId: keys[route.keyService]!,
      params: route.params,
      enabled: w.enabled ?? true,
      isDefault: true,
    });
  }
}

/** Apply the manifest version of one config item to the brain (the /settings/config
 *  adopt action). Throws on an unknown slug or a worker with no key. */
export async function adoptManifestItem(
  ownerId: string,
  kind: AdoptKind,
  slug: string,
): Promise<void> {
  // An adopted assistant or tool group is made or its grants overwritten:
  // the full-route spot assistant-grant on a narrow exit (/api/config/adopt).
  return onFullSystemRoute('assistant-grant', () => adoptManifestItemHere(ownerId, kind, slug));
}

async function adoptManifestItemHere(
  ownerId: string,
  kind: AdoptKind,
  slug: string,
): Promise<void> {
  switch (kind) {
    case 'skill': {
      const def = MANIFEST_SKILLS.find((s) => s.slug === slug);
      if (!def) throw new InputError(`Unknown manifest skill '${slug}'.`);
      await upsertSkill(ownerId, def, 'overwrite');
      return;
    }
    case 'tool-group': {
      const def = MANIFEST_TOOL_GROUPS.find((g) => g.slug === slug);
      if (!def) throw new InputError(`Unknown manifest tool group '${slug}'.`);
      await upsertToolGroup(ownerId, def, 'overwrite');
      return;
    }
    case 'agent': {
      const def = MANIFEST_AGENTS.find((a) => a.slug === slug && !a.isPersona);
      if (!def) throw new InputError(`Unknown manifest specialist '${slug}'.`);
      await adoptSpecialist(ownerId, def);
      return;
    }
    case 'persona':
      await adoptPersonaStructure(ownerId);
      return;
    case 'worker':
      await adoptWorker(ownerId, slug as AiWorkerKind);
      return;
  }
}

/** The shipped maps are the product's, written as the brain's owner: the
 *  map is published and its prompt confirmed, as a person's would be. */
const SYSTEM_RECALL_ACTOR = { kind: 'owner' as const, id: null, name: 'system' };

/**
 * The shipped Recall maps (MANIFEST_RECALL_MAPS), each once per brain: a map
 * whose key `recallMapsSeeded` does not list is made (published, its prompt
 * confirmed), then listed. A listed key is never made again, so an owner who
 * edits or deletes the map keeps that. A map whose cards could not be
 * written is deleted again, so the next run makes it whole. Two seeds at
 * the same moment (a double onboarding submit) could make the map twice:
 * accepted, the owner deletes one. Returns the keys
 * seeded. The prompt's vector is written after the commit (and on the next
 * recall_match, if the embedder was down).
 */
export async function seedManifestRecallMaps(ownerId: string): Promise<string[]> {
  const done = (await loadProfilePreferences(ownerId)).recallMapsSeeded ?? [];
  const seeded: string[] = [];
  for (const m of MANIFEST_RECALL_MAPS.filter((x) => !done.includes(x.key))) {
    const made = await createRecallMap(
      ownerId,
      { title: m.title, enterWhen: m.enterWhen },
      SYSTEM_RECALL_ACTOR,
    );
    try {
      const card = await putRecallCard(
        ownerId,
        made.mapId,
        null,
        { ...m.prompt, prompt: true, after: 'start' },
        SYSTEM_RECALL_ACTOR,
        made.version,
      );
      await putRecallCard(
        ownerId,
        made.mapId,
        'start',
        {
          title: m.title,
          bodyMd: m.entryBody,
          options: [
            { label: m.prompt.title, useWhen: m.prompt.useWhen, targetSlug: card.cardSlug! },
          ],
        },
        SYSTEM_RECALL_ACTOR,
        card.version,
      );
    } catch (err) {
      // The first error is the one to see: a failed clean-up is logged.
      await deleteRecallMap(ownerId, made.mapId, SYSTEM_RECALL_ACTOR).catch((e: unknown) => {
        log('recall-seed').warn(`half-made map not deleted: ${errorMessage(e)}`);
      });
      throw err;
    }
    seeded.push(m.key);
    await updateProfilePreferences(ownerId, { recallMapsSeeded: [...done, ...seeded] });
  }
  return seeded;
}

/**
 * The edition's own pipelines (EDITION_MANIFEST.pipelines, docs/editions.md;
 * none in base), then the settings pack's (pack.ts, when one is loaded). Each is installed as an Admin installs one: installPipeline,
 * the one function of POST /api/pipelines and `pipeline_install`, with every
 * check it has (the curated switch, the mount, the package, the id and
 * extension rules, the version rule). So a run on a brain that holds the
 * package changes nothing, a higher version in a later edition release
 * replaces it, and a higher version an Admin installed is kept. No record of
 * its own: the stored package is the record. An install starts no run and
 * reads no file that is on the box (docs/pipelines.md, "Nothing starts by
 * itself"). A package that is refused, or whose install fails, is logged
 * and the next one goes on: this never throws. Returns the ids the installs
 * answered for.
 */
export async function installEditionPipelines(ownerId: string): Promise<string[]> {
  const held: string[] = [];
  // A package is named by its place in the list: a refused one has no id
  // that is safe to read.
  const pipelines = [...EDITION_MANIFEST.pipelines, ...EDITION_PACK.lists.pipelines];
  for (const [at, pkg] of pipelines.entries()) {
    const which = `edition pipeline ${at + 1} of ${pipelines.length}`;
    try {
      const res = await installPipeline(ownerId, null, pkg);
      if (res.ok) held.push(res.answer.row?.id ?? '(no row)');
      else log('edition-pipelines').warn(`${which} was not installed: ${res.error}`);
    } catch (err) {
      log('edition-pipelines').warn(`${which}: the install failed: ${errorMessage(err)}`);
    }
  }
  return held;
}
