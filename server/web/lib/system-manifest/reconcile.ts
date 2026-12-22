/**
 * Boot-time manifest reconcile — closes the "updated the image but never ran the
 * seed scripts" gap for self-hosters.
 *
 * An update is `docker compose pull && up -d` (the in-app updater runs exactly
 * that — it does NOT refresh docker-compose.yml). That re-seeds builtins on boot
 * but does NOT seed new HTTP tools, new skills, updated tool-GROUP membership, or
 * grant new default groups to the responder — so a new capability silently never
 * reaches an existing brain (we hit this shipping 0.28.0: route_map/mapbox_directions
 * were added to the `location` group but the live group stayed stale).
 *
 * This runs from server/web/instrumentation.ts on web-server boot (carried IN the
 * image, so a stale compose file can't skip it), and brings an already-provisioned
 * brain in line with the manifest, once per version:
 *   1. seedToolCapabilities(overwrite) — sync HTTP tools + tool-group MEMBERSHIP
 *      (gap-fill, the onboarding mode, deliberately won't touch an existing group).
 *   2. applyManifest(only:[], gap-fill, skillMode:overwrite) — force-sync the
 *      manifest-owned skill BODIES to the canonical text (so a shipped skill edit —
 *      e.g. the search_chunks retrieval policy in tool_grounding — actually reaches an
 *      existing brain on update, the same way tool-group membership does in step 1).
 *      `only:[]` still means NO specialist agents are created/overwritten (no OpenRouter
 *      key required) and the persona's own prompt is untouched; skillMode scopes the
 *      overwrite to MANIFEST_SKILLS, so operator-AUTHORED skills are never touched.
 *      In overwrite this also CONVERGES the persona's skill LINKS — detaching a
 *      manifest-owned skill the persona no longer carries (e.g. rich_writing after
 *      the chat_writing split). Operator-authored skill links are left attached.
 *   3. Reconcile the manifest persona's default capabilities onto enabled
 *      responders — BY ROLE, so an operator persona (Saskia/telegram-default) is
 *      reached, not just the `assistant` slug. Tool groups UNION (add-only); skill
 *      links CONVERGE (add new + drop a retired manifest skill like rich_writing;
 *      operator-authored skills kept). See reconcilePersonaCapabilitiesByRole.
 *      Then the content-kind groups (Present) onto the assistant of EVERY
 *      workspace, once per agent: reconcileAssistantContentKinds; and, after
 *      step 4's provision, the delegation group and the workspace delegates
 *      onto the assistant of every workspace other than Admin (the Team
 *      responder too), once per agent: reconcileWorkspaceDelegation.
 *   4. Provision any specialist agent that this version of the manifest ships but
 *      the brain is MISSING (e.g. `appsmith` in 0.31) — create-only, and wire the
 *      persona's delegation to it. This closes the same gap step 1 closes for
 *      tool groups, but for whole NEW specialists: a `docker compose pull && up`
 *      update never runs `seed:<agent>`, so without this a shipped specialist
 *      (and the persona's ability to delegate to it) silently never reaches an
 *      existing brain. gap-fill never overwrites an existing agent's
 *      prompt/model/params, and we key on EXISTENCE (not enabled), so a specialist
 *      the operator DISABLED is left alone — disable to opt out, don't delete.
 *      Needs the OpenRouter key a provisioned brain already has; if absent the
 *      whole reconcile is caught + retried on the next boot (self-healing).
 *
 * Safety: production-only, opt-out via MANTLE_DISABLE_BOOT_RECONCILE=1, skips a
 * fresh/unprovisioned brain (onboarding owns that), runs once per process and once
 * per reconcile key (a marker in profile prefs: APP_VERSION, and with a loaded
 * settings pack its id, version and hash, pack.ts reconcileKey), and is fully best-effort — it can
 * NEVER throw into boot (a failure must not take the server down).
 */
import { and, eq, inArray } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import { db, agents, skills, toolGroups, tools, workspaces, type AgentParams } from '@mantle/db';
import { loadProfilePreferences, updateProfilePreferences } from '@mantle/content';
import { APP_VERSION } from '@mantle/client-types/version';
import {
  addAgentDelegates,
  applyManifest,
  seedToolCapabilities,
  installEditionPipelines,
  seedManifestRecallMaps,
  seedManifestWorkers,
} from './seed';
import {
  ASSISTANT_CONTENT_KIND_GROUPS,
  MANIFEST_AGENTS,
  MANIFEST_WORKERS,
  MANIFEST_SKILL_SLUGS,
  PERSONA_MANIFEST,
  PERSONA_TOOL_GROUP_SLUGS,
  RETIRED_BUILTIN_TOOL_SLUGS,
  RETIRED_TOOL_GROUP_SLUGS,
  WORKSPACE_DELEGATE_SLUGS,
  WORKSPACE_DELEGATION_GROUP,
  EDITION_PACK,
} from './manifest';
import { reconcileKey } from './pack';
import {
  convergeManifestSkills,
  deciderParamsWithMissingUses,
  groupsForAgent,
  missingPersonaGroups,
  promptHistoryIsShippedOnly,
  shippedPromptUpgrade,
  shippedUpgradeNote,
  sameTopLevel,
  specialistParamsTarget,
  TEAM_RESPONDER_SLUG,
} from './reconcile-util';
import { listProseVersions, saveProse } from '../studio/prompt-versions';
import { listAiWorkers, updateAiWorker } from '@/lib/ai-workers';
import { env, feature } from '@mantle/config';
import { errorMessage } from '@mantle/std';
import { log } from '@mantle/tracing';

let ranThisProcess = false;

/** Single-owner system: prefer the configured id, else the sole auth.users row. */
async function resolveOwnerId(): Promise<string | null> {
  const fromEnv = env('ALLOWED_USER_ID')?.trim();
  if (fromEnv) return fromEnv;
  // Multi-admin (actor/anchor split, v0.111) leaves several rows in auth.users
  // on a fully-provisioned brain, but ALL content still hangs off ONE anchor
  // owner — so count distinct owners on `agents` (the cheapest provisioned-
  // brain marker), not user rows. Counting auth.users here made every
  // multi-admin brain skip the boot reconcile silently from v0.111 on (caught
  // on a multi-admin production brain at v0.118.0: "no single owner" with 4 users / 1 anchor).
  const agentOwners = (await db.execute(
    sql`select distinct owner_id as id from agents limit 2`,
  )) as unknown;
  const ownerRows = (
    Array.isArray(agentOwners) ? agentOwners : ((agentOwners as { rows?: unknown[] }).rows ?? [])
  ) as { id: string }[];
  if (ownerRows.length === 1) return ownerRows[0]!.id;
  // No agents yet (fresh install mid-onboarding): a single auth.users row is
  // still unambiguous. Anything else genuinely can't be resolved.
  const res = (await db.execute(sql`select id from auth.users limit 2`)) as unknown;
  const rows = (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])) as {
    id: string;
  }[];
  return rows.length === 1 ? (rows[0]!.id as string) : null;
}

/**
 * Reconcile the manifest persona's default CAPABILITIES onto every enabled
 * responder — the canonical `assistant` AND an operator persona (telegram-default
 * / Saskia), keyed by ROLE so a renamed responder is still reached. Tool groups
 * UNION (add-only); skill links CONVERGE — attach new manifest skills AND drop a
 * manifest-owned skill the persona no longer carries (e.g. `rich_writing` after
 * the chat_writing split), while operator-authored skills stay attached. The
 * by-ROLE reach (not just the `assistant` slug) is what lets a default-behaviour
 * change land on an operator-persona box WITHOUT a manual SQL detach. Returns the
 * `slug:+added -removed` strings changed.
 */
/** The adminOnly tool groups (0254), for the workspace check on reconcile
 *  grants (groupsForAgent). */
async function adminOnlyGroups(ownerId: string): Promise<Set<string>> {
  const rows = await db
    .select({ slug: toolGroups.slug })
    .from(toolGroups)
    .where(and(eq(toolGroups.ownerId, ownerId), eq(toolGroups.adminOnly, true)));
  return new Set(rows.map((r) => r.slug));
}

/** The manifest's own agents other than the persona (team-responder and
 *  the specialists): the persona reconcile never reaches them, their own
 *  manifest entry does (grantSpecialistCapabilities). */
const MANIFEST_NON_PERSONA_SLUGS: ReadonlySet<string> = new Set(
  MANIFEST_AGENTS.filter((a) => !a.isPersona).map((a) => a.slug),
);

/** The persona's default groups the persona reconcile unions: all but the
 *  content-kind groups, which every workspace assistant (Admin's persona
 *  too) is granted once instead (reconcileAssistantContentKinds). */
const PERSONA_UNION_GROUP_SLUGS: readonly string[] = PERSONA_TOOL_GROUP_SLUGS.filter(
  (g) => !ASSISTANT_CONTENT_KIND_GROUPS.includes(g),
);

/**
 * Add `add` to an agent's tool groups, the ones it does not hold, in their
 * order after its own: ONE update that reads the row it writes (an array
 * union in SQL), so a Studio edit that lands between the reconcile's read
 * and this write is never overwritten. Every reconcile grant goes through
 * here. True when the row changed.
 */
async function addAgentGroups(agentId: string, add: readonly string[]): Promise<boolean> {
  if (add.length === 0) return false;
  const want = sql`ARRAY[${sql.join(
    add.map((g) => sql`${g}`),
    sql`, `,
  )}]::text[]`;
  const changed = await db
    .update(agents)
    .set({
      toolGroupSlugs: sql`${agents.toolGroupSlugs} || array(
        select g from unnest(${want}) with ordinality as u(g, i)
         where not (g = any(${agents.toolGroupSlugs})) order by i)`,
      updatedAt: new Date(),
    })
    .where(and(eq(agents.id, agentId), sql`not (${agents.toolGroupSlugs} @> ${want})`))
    .returning({ id: agents.id });
  return changed.length > 0;
}

/** The agents of `ownerId` with their workspace's kind: 'admin', 'other'
 *  (a live or archived workspace other than Admin), or 'none'. */
async function agentRows(ownerId: string, roles?: ('responder' | 'assistant')[]) {
  const rows = await db
    .select({
      id: agents.id,
      slug: agents.slug,
      role: agents.role,
      groups: agents.toolGroupSlugs,
      skills: agents.skillSlugs,
      memoryConfig: agents.memoryConfig,
      wsIsAdmin: workspaces.isAdmin,
      workspaceId: agents.workspaceId,
    })
    .from(agents)
    .leftJoin(workspaces, eq(workspaces.id, agents.workspaceId))
    .where(
      and(
        eq(agents.ownerId, ownerId),
        eq(agents.enabled, true),
        ...(roles ? [inArray(agents.role, roles)] : []),
      ),
    );
  return rows.map((r) => ({
    ...r,
    workspace: !r.workspaceId
      ? ('none' as const)
      : r.wsIsAdmin
        ? ('admin' as const)
        : ('other' as const),
  }));
}

export async function reconcilePersonaCapabilitiesByRole(ownerId: string): Promise<string[]> {
  const adminOnly = await adminOnlyGroups(ownerId);
  // The persona and the operator's own personas, never a manifest agent with
  // its own entry: the Admin workspace's assistants only, never a responder
  // on no workspace nor another workspace's assistant. A brain not on
  // workspaces does not start, so it needs no rule here.
  const responders = (await agentRows(ownerId, ['responder', 'assistant'])).filter(
    (a) => !MANIFEST_NON_PERSONA_SLUGS.has(a.slug) && a.workspace === 'admin',
  );
  // Persona skills safe to ATTACH: manifest persona skills whose row exists + is
  // enabled. (The DROP side needs no existence check.)
  const wantSkills = PERSONA_MANIFEST.skillSlugs;
  const present = wantSkills.length
    ? await db
        .select({ slug: skills.slug })
        .from(skills)
        .where(
          and(
            eq(skills.ownerId, ownerId),
            eq(skills.enabled, true),
            inArray(skills.slug, wantSkills),
          ),
        )
    : [];
  const addable = present.map((p) => p.slug);
  const changes: string[] = [];
  for (const a of responders) {
    const missingGroups = groupsForAgent(
      missingPersonaGroups(a.groups, PERSONA_UNION_GROUP_SLUGS),
      a,
      adminOnly,
    );
    const curSkills = a.skills ?? [];
    const nextSkills = convergeManifestSkills(curSkills, wantSkills, MANIFEST_SKILL_SLUGS, addable);
    const skillsChanged =
      nextSkills.length !== curSkills.length || nextSkills.some((s, i) => s !== curSkills[i]);
    if (missingGroups.length === 0 && !skillsChanged) continue;
    await addAgentGroups(a.id, missingGroups);
    if (skillsChanged) {
      await db
        .update(agents)
        .set({ skillSlugs: nextSkills, updatedAt: new Date() })
        .where(eq(agents.id, a.id));
    }
    const added = [...missingGroups, ...nextSkills.filter((s) => !curSkills.includes(s))];
    const removed = curSkills.filter((s) => !nextSkills.includes(s));
    changes.push(
      `${a.slug}:${added.length ? `+${added.join(',')}` : ''}${removed.length ? ` -${removed.join(',')}` : ''}`,
    );
  }
  return changes;
}

/**
 * Grant the content-kind groups (ASSISTANT_CONTENT_KIND_GROUPS: Present's
 * read and write) ONCE to the assistant of every workspace: Admin's
 * persona and the assistants of the other workspaces, which were copied
 * from the persona before Present shipped and so hold neither. The persona
 * reconcile reaches Admin's assistants alone (the rest of the persona's
 * groups stay each workspace's own choice); this is the one declared
 * exception, for a workspace content kind every assistant writes where its
 * turn's login may (the row rules decide, not the group).
 *
 * Grant once, never again (decision 2026-10-26): the anchor's preferences
 * hold `contentKindGroupsGranted`, agent id to the groups this step has
 * granted that agent. A group reaches an agent only while its id does not
 * list it, and is listed then, added or already held. So:
 *  - an owner who removes one later keeps it removed (it is listed);
 *  - a group added to the list in a later release reaches every assistant
 *    once (no id lists it yet);
 *  - an assistant made after the first run, or attached to a workspace
 *    later, gets them at the next reconcile (its id is not listed);
 *  - a group it may not hold (adminOnly outside Admin, groupsForAgent) is
 *    neither added nor listed, and ids of deleted agents are dropped.
 * The persona union leaves these groups out (PERSONA_UNION_GROUP_SLUGS),
 * so Admin's persona keeps an owner's removal too. The grant is one SQL
 * array union per agent (addAgentGroups). Not a responder or assistant on
 * no workspace, and not a manifest agent with its own entry (the team
 * responder, the specialists): their entry owns their groups. Returns the
 * `slug:+added` strings changed.
 */
export async function reconcileAssistantContentKinds(ownerId: string): Promise<string[]> {
  const adminOnly = await adminOnlyGroups(ownerId);
  const assistants = (await agentRows(ownerId, ['responder', 'assistant'])).filter(
    (a) => !MANIFEST_NON_PERSONA_SLUGS.has(a.slug) && a.workspace !== 'none',
  );
  const granted = (await loadProfilePreferences(ownerId)).contentKindGroupsGranted ?? {};
  const next: Record<string, string[]> = { ...granted };
  const changes: string[] = [];
  let marked = false;
  for (const a of assistants) {
    const listed = granted[a.id] ?? [];
    const due = groupsForAgent(
      ASSISTANT_CONTENT_KIND_GROUPS.filter((g) => !listed.includes(g)),
      a,
      adminOnly,
    );
    if (due.length === 0) continue;
    const missing = missingPersonaGroups(a.groups, due);
    if (await addAgentGroups(a.id, missing)) changes.push(`${a.slug}:+${missing.join(',')}`);
    next[a.id] = [...listed, ...due];
    marked = true;
  }
  // Drop the ids of deleted agents (a disabled one keeps its list).
  const live = new Set(
    (await db.select({ id: agents.id }).from(agents).where(eq(agents.ownerId, ownerId))).map(
      (r) => r.id,
    ),
  );
  for (const id of Object.keys(next)) {
    if (!live.has(id)) {
      delete next[id];
      marked = true;
    }
  }
  if (marked) await updateProfilePreferences(ownerId, { contentKindGroupsGranted: next });
  return changes;
}

/** The record's token for the delegation group, and for one delegate. */
const GROUP_TOKEN = `group:${WORKSPACE_DELEGATION_GROUP}`;
/** The `translate` group of every workspace assistant other than Admin's
 *  (owner's decision 2026-11-19: "every workspace"), the shipped Team
 *  responder and hand-made assistants alike: it spends, so it is granted
 *  once like `delegation` and an owner's removal sticks. Admin's assistants
 *  get it with the persona's default groups. */
const TEAM_TRANSLATE_GROUP = 'translate';
const TRANSLATE_TOKEN = `group:${TEAM_TRANSLATE_GROUP}`;
const delegateToken = (slug: string) => `delegate:${slug}`;

/**
 * Give the assistant of every workspace other than Admin (and the shipped
 * Team responder, when a workspace holds it) the `delegation` group and the
 * workspace delegates (WORKSPACE_DELEGATE_SLUGS: Draftsman, Presenter,
 * Appsmith) in its delegate_to, ONCE per agent (owner decision 2026-10-26),
 * the pattern of reconcileAssistantContentKinds: the anchor's preferences
 * hold `workspaceDelegationGranted`, agent id to what this step granted it
 * (`group:delegation`, `delegate:<slug>`). An item reaches an agent only
 * while its id does not list it, and is listed then, added or already
 * held, so an owner who removes the group or a delegate later keeps it
 * removed; an assistant made or attached later gets them at the next
 * reconcile. A delegate whose agent the brain does not have is neither
 * added nor listed (it is, once provisioned). Admin's persona is not
 * reached (wireDelegation owns its list); neither is a disabled agent, an
 * agent on no workspace or another manifest agent. The delegate_to merge
 * keeps every entry it had (addAgentDelegates). What the turn may call of
 * the list is the delegation gateway's (turnDelegates): a workspace
 * assistant's older delegate_to (copied from the persona) reaches nothing
 * off WORKSPACE_DELEGATE_SLUGS. Returns the `slug:+added` strings changed.
 */
export async function reconcileWorkspaceDelegation(ownerId: string): Promise<string[]> {
  const adminOnly = await adminOnlyGroups(ownerId);
  const rows = await agentRows(ownerId);
  const assistants = rows.filter(
    (a) =>
      a.workspace === 'other' &&
      (a.slug === TEAM_RESPONDER_SLUG ||
        ((a.role === 'responder' || a.role === 'assistant') &&
          !MANIFEST_NON_PERSONA_SLUGS.has(a.slug))),
  );
  const present = new Set(
    (
      await db
        .select({ slug: agents.slug })
        .from(agents)
        .where(
          and(eq(agents.ownerId, ownerId), inArray(agents.slug, [...WORKSPACE_DELEGATE_SLUGS])),
        )
    ).map((r) => r.slug),
  );
  const granted = (await loadProfilePreferences(ownerId)).workspaceDelegationGranted ?? {};
  const next: Record<string, string[]> = { ...granted };
  const changes: string[] = [];
  let marked = false;
  for (const a of assistants) {
    const listed = granted[a.id] ?? [];
    const groupDue =
      !listed.includes(GROUP_TOKEN) &&
      groupsForAgent([WORKSPACE_DELEGATION_GROUP], a, adminOnly).length > 0;
    // Every workspace assistant's `translate`, once (it spends: the
    // owner's removal sticks).
    const translateDue =
      !listed.includes(TRANSLATE_TOKEN) &&
      groupsForAgent([TEAM_TRANSLATE_GROUP], a, adminOnly).length > 0;
    const delegatesDue = WORKSPACE_DELEGATE_SLUGS.filter(
      (d) => present.has(d) && !listed.includes(delegateToken(d)),
    );
    if (!groupDue && !translateDue && delegatesDue.length === 0) continue;
    const added: string[] = [];
    const groupsDue = [
      ...(groupDue ? [WORKSPACE_DELEGATION_GROUP] : []),
      ...(translateDue ? [TEAM_TRANSLATE_GROUP] : []),
    ];
    if (groupsDue.length) {
      const missing = missingPersonaGroups(a.groups, groupsDue);
      if (await addAgentGroups(a.id, missing)) added.push(...missing);
    }
    const cur = (a.memoryConfig as { delegate_to?: unknown } | null)?.delegate_to;
    const listedNow = Array.isArray(cur) ? cur : [];
    const delegatesMissing = delegatesDue.filter((d) => !listedNow.includes(d));
    if (await addAgentDelegates(a.id, delegatesMissing)) added.push(...delegatesMissing);
    if (added.length) changes.push(`${a.slug}:+${added.join(',')}`);
    next[a.id] = [
      ...listed,
      ...(groupDue ? [GROUP_TOKEN] : []),
      ...(translateDue ? [TRANSLATE_TOKEN] : []),
      ...delegatesDue.map(delegateToken),
    ];
    marked = true;
  }
  // Drop the ids of deleted agents (a disabled one keeps its list).
  const live = new Set(
    (await db.select({ id: agents.id }).from(agents).where(eq(agents.ownerId, ownerId))).map(
      (r) => r.id,
    ),
  );
  for (const id of Object.keys(next)) {
    if (!live.has(id)) {
      delete next[id];
      marked = true;
    }
  }
  if (marked) await updateProfilePreferences(ownerId, { workspaceDelegationGranted: next });
  return changes;
}

/**
 * Reconcile each manifest specialist's product-owned capability links onto the
 * EXISTING specialist agent: UNION tool groups (additive — operator group adds
 * survive) and CONVERGE skills (add new manifest skills AND drop a manifest-owned
 * skill the specialist no longer carries in the manifest, while operator-authored
 * skills are untouched — mirrors syncPersonaSkills). Closes the gap where a NEW
 * group/skill added to an existing specialist (e.g. Appsmith gaining `research`)
 * — or a RETIRED default skill — never reaches an already-provisioned brain:
 * provisionMissingSpecialists only CREATES absent agents, and reconcile's
 * applyManifest runs with only:[] so it touches no existing specialist. Keyed on
 * enabled — a disabled specialist is an opt-out and is left alone. Returns the
 * `slug:+added -removed` strings changed.
 */
async function grantSpecialistCapabilities(ownerId: string): Promise<string[]> {
  const adminOnly = await adminOnlyGroups(ownerId);
  const rows = await agentRows(ownerId);
  const bySlug = new Map(rows.map((r) => [r.slug, r] as const));
  const changes: string[] = [];
  for (const a of MANIFEST_AGENTS) {
    if (a.isPersona) continue;
    const row = bySlug.get(a.slug);
    if (!row) continue; // absent (or disabled) → provisionMissingSpecialists owns it
    // The team responder's `delegation` and `translate` are granted once
    // instead (reconcileWorkspaceDelegation), so an owner's removal sticks.
    const unionGroups =
      a.slug === TEAM_RESPONDER_SLUG
        ? (a.toolGroupSlugs ?? []).filter(
            (g) => g !== WORKSPACE_DELEGATION_GROUP && g !== TEAM_TRANSLATE_GROUP,
          )
        : (a.toolGroupSlugs ?? []);
    const missingGroups = groupsForAgent(
      missingPersonaGroups(row.groups, unionGroups),
      row,
      adminOnly,
    );
    const curSkills = row.skills ?? [];
    const nextSkills = convergeManifestSkills(curSkills, a.skillSlugs, MANIFEST_SKILL_SLUGS);
    const skillsChanged =
      nextSkills.length !== curSkills.length || nextSkills.some((s, i) => s !== curSkills[i]);
    if (missingGroups.length === 0 && !skillsChanged) continue;
    await addAgentGroups(row.id, missingGroups);
    if (skillsChanged) {
      await db
        .update(agents)
        .set({ skillSlugs: nextSkills, updatedAt: new Date() })
        .where(eq(agents.id, row.id));
    }
    const added = [...missingGroups, ...nextSkills.filter((s) => !curSkills.includes(s))];
    const removed = curSkills.filter((s) => !nextSkills.includes(s));
    changes.push(
      `${a.slug}:${added.length ? `+${added.join(',')}` : ''}${removed.length ? ` -${removed.join(',')}` : ''}`,
    );
  }
  return changes;
}

/**
 * Sync each EXISTING manifest specialist's TUNING — params + memoryConfig — to
 * the manifest. The `delegate_to` key is excepted: the additive delegation
 * grants own it (operator-added delegates must survive), so the live
 * delegate_to is always preserved verbatim. The owner's param SWITCHES
 * (tool_loading, suggest_follow_up, top_p; OWNER_PARAM_KEYS) are kept the same
 * way (decision 2026-10-05).
 *
 * ⚠ Deliberately NOT synced (decision 2026-07-29): **systemPrompt, model,
 * provider, apiKeyId**. The route and the prompt/persona are OPERATOR-OWNED on
 * every agent — a model switch (e.g. via the Models tab) or a prompt edit must
 * survive upgrades. Pre-v0.212.0 this function force-synced prompt + model,
 * which silently reverted operator model changes AND could strand an
 * incoherent triple (it restored `model` but never `provider`). Shipped
 * prompt/model improvements now reach existing brains only through the
 * operator's own pull — Studio's reset-to-default — while fresh installs and
 * newly provisioned specialists get them via seed/gap-fill as before.
 *
 * The PERSONA is never touched at all; tool groups, skills, and delegation are
 * left to the additive grants so operator ADDITIONS survive; a disabled
 * specialist is skipped (opt-out). Returns the slugs whose tuning changed.
 */
async function syncSpecialistDefs(ownerId: string): Promise<string[]> {
  const rows = await db
    .select({
      id: agents.id,
      slug: agents.slug,
      enabled: agents.enabled,
      params: agents.params,
      memoryConfig: agents.memoryConfig,
    })
    .from(agents)
    .where(eq(agents.ownerId, ownerId));
  const bySlug = new Map(rows.map((r) => [r.slug, r] as const));
  // memoryConfig comparison ignores delegate_to (grant-owned, preserved as-is).
  const mcForCompare = (mc: unknown): Record<string, unknown> => {
    const { delegate_to: _dt, ...rest } = (mc ?? {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(rest).sort(([x], [y]) => x.localeCompare(y)));
  };
  const synced: string[] = [];
  for (const a of MANIFEST_AGENTS) {
    if (a.isPersona || !a.systemPrompt) continue;
    const row = bySlug.get(a.slug);
    if (!row || !row.enabled) continue;
    // Owner switches (tool_loading, suggest_follow_up, top_p) stay as stored;
    // the manifest owns the rest of params (OWNER_PARAM_KEYS).
    const liveParams = (row.params ?? {}) as Record<string, unknown>;
    const targetParams = specialistParamsTarget(a.params, liveParams);
    const paramsChanged = !sameTopLevel(liveParams, targetParams);
    const mcChanged =
      JSON.stringify(mcForCompare(row.memoryConfig)) !==
      JSON.stringify(mcForCompare(a.memoryConfig));
    if (!paramsChanged && !mcChanged) continue;
    const liveDelegateTo = ((row.memoryConfig ?? {}) as { delegate_to?: string[] }).delegate_to;
    await db
      .update(agents)
      .set({
        params: targetParams as AgentParams,
        memoryConfig: {
          ...((a.memoryConfig ?? {}) as Record<string, unknown>),
          ...(liveDelegateTo !== undefined ? { delegate_to: liveDelegateTo } : {}),
        } as typeof agents.$inferSelect.memoryConfig,
        updatedAt: new Date(),
      })
      .where(eq(agents.id, row.id));
    synced.push(a.slug);
  }
  return synced;
}

/**
 * Move an agent whose prompt is still an EARLIER shipped default to the
 * current one (ManifestAgent.retiredPromptSha256). The exception to "prompts
 * are operator-owned" is exactly that: nobody edited it, so it is the product's
 * text, not the operator's. An edited prompt is never touched. The write goes
 * through the Studio's prose versioning (saveProse), so the old default is
 * kept as v1 and one revert brings it back. Disabled agents are upgraded too:
 * the text is the same product default either way. Returns the slugs moved.
 *
 * The hash alone does not say "untouched": a Studio revert to the old default
 * writes that exact text back. So a prompt whose prose history holds any row
 * the upgrade did not write (an edit, a revert) is the owner's and is left
 * alone for good: a revert in Studio sticks (promptHistoryIsShippedOnly). A
 * row that fails is logged and skipped; the others still move.
 */
export async function upgradeUneditedPrompts(ownerId: string): Promise<string[]> {
  const defs = MANIFEST_AGENTS.filter((a) => !a.isPersona && a.retiredPromptSha256?.length);
  if (defs.length === 0) return [];
  const rows = await db
    .select({ id: agents.id, slug: agents.slug, systemPrompt: agents.systemPrompt })
    .from(agents)
    .where(
      and(
        eq(agents.ownerId, ownerId),
        inArray(
          agents.slug,
          defs.map((d) => d.slug),
        ),
      ),
    );
  const upgraded: string[] = [];
  for (const row of rows) {
    try {
      const def = defs.find((d) => d.slug === row.slug)!;
      const next = shippedPromptUpgrade(
        row.systemPrompt,
        def.systemPrompt,
        def.retiredPromptSha256,
      );
      if (next === null) continue;
      const history = await listProseVersions(ownerId, 'agent', row.id, 'system_prompt');
      if (!promptHistoryIsShippedOnly(history)) continue;
      await saveProse({
        ownerId,
        entityType: 'agent',
        entityId: row.id,
        field: 'system_prompt',
        body: next,
        note: shippedUpgradeNote(APP_VERSION),
      });
      upgraded.push(row.slug);
    } catch (err) {
      // The slug and the error only: never the prompt text.
      log('reconcile').warn(`prompt upgrade skipped for ${row.slug}: ${errorMessage(err)}`);
    }
  }
  return upgraded;
}

/**
 * Disable the tool groups and builtin tools the manifest retired
 * (RETIRED_TOOL_GROUP_SLUGS / RETIRED_BUILTIN_TOOL_SLUGS). Only rows still
 * enabled change, and only builtin tool rows (an operator's own http tool that
 * happens to share a slug is left alone). Returns what was disabled.
 */
export async function disableRetiredManifestItems(ownerId: string): Promise<string[]> {
  const groups = RETIRED_TOOL_GROUP_SLUGS.length
    ? await db
        .update(toolGroups)
        .set({ enabled: false, updatedAt: new Date() })
        .where(
          and(
            eq(toolGroups.ownerId, ownerId),
            inArray(toolGroups.slug, [...RETIRED_TOOL_GROUP_SLUGS]),
            eq(toolGroups.enabled, true),
          ),
        )
        .returning({ slug: toolGroups.slug })
    : [];
  const retiredTools = RETIRED_BUILTIN_TOOL_SLUGS.length
    ? await db
        .update(tools)
        .set({ enabled: false, updatedAt: new Date() })
        .where(
          and(
            eq(tools.ownerId, ownerId),
            inArray(tools.slug, [...RETIRED_BUILTIN_TOOL_SLUGS]),
            eq(tools.enabled, true),
            sql`${tools.handler}->>'kind' = 'builtin'`,
          ),
        )
        .returning({ slug: tools.slug })
    : [];
  return [...groups.map((g) => `group ${g.slug}`), ...retiredTools.map((t) => `tool ${t.slug}`)];
}

/**
 * Give each decider every use the manifest names and it lacks (owner,
 * 2026-12-10): a decider made before a use was shipped never had it, so
 * the use was off on that box. A use the row has is the owner's and is kept
 * (deciderParamsWithMissingUses). Returns the deciders changed.
 */
export async function fillDeciderUses(ownerId: string): Promise<string[]> {
  const shipped = MANIFEST_WORKERS.find((w) => w.kind === 'decider')?.params ?? null;
  const changed: string[] = [];
  for (const w of await listAiWorkers(ownerId)) {
    if (w.kind !== 'decider') continue;
    const next = deciderParamsWithMissingUses(shipped, w.params as Record<string, unknown> | null);
    if (!next) continue;
    await updateAiWorker(ownerId, w.id, { params: next as typeof w.params });
    changed.push(w.id);
  }
  return changed;
}

/**
 * Create any manifest specialist agent the brain is missing (a NEW specialist
 * shipped this version), and wire the persona's delegation to it. Keyed on
 * existence (not enabled) so an operator-disabled specialist is never recreated.
 * gap-fill: never overwrites an existing agent's prompt/model/params. Returns the
 * slugs created.
 */
async function provisionMissingSpecialists(ownerId: string): Promise<string[]> {
  const rows = await db
    .select({ slug: agents.slug })
    .from(agents)
    .where(eq(agents.ownerId, ownerId));
  const have = new Set(rows.map((r) => r.slug));
  const missing = MANIFEST_AGENTS.filter((a) => !a.isPersona && !have.has(a.slug)).map(
    (a) => a.slug,
  );
  if (missing.length === 0) return [];
  // only:<missing> seeds just those agents (create) + wires delegation for the
  // ones that are isDelegate. Existing agents are untouched.
  await applyManifest(ownerId, { only: missing, mode: 'gap-fill' });
  return missing;
}

/**
 * One brain's reconcile, the steps of the boot reconcile (the propagation
 * contract in ./CLAUDE.md) without its production, owner and once-per-version
 * gates. Exported for the tests: an existing brain gets what this version
 * ships.
 */
export async function reconcileOwner(ownerId: string) {
  const { builtinsSkipped } = await seedToolCapabilities(ownerId, 'overwrite');
  const { seededHeartbeats } = await applyManifest(ownerId, {
    only: [],
    mode: 'gap-fill',
    skillMode: 'overwrite',
  });
  const personaChanges = await reconcilePersonaCapabilitiesByRole(ownerId);
  const contentKindChanges = await reconcileAssistantContentKinds(ownerId);
  const provisioned = await provisionMissingSpecialists(ownerId);
  // After the provision: a delegate is granted only once its agent exists.
  const delegationChanges = await reconcileWorkspaceDelegation(ownerId);
  const specialistGrants = await grantSpecialistCapabilities(ownerId);
  const defsSynced = await syncSpecialistDefs(ownerId);
  const promptsUpgraded = await upgradeUneditedPrompts(ownerId);
  const retired = await disableRetiredManifestItems(ownerId);
  // Create any MISSING required worker (a new always-on worker shipped this
  // version). Provision-only: an existing worker's model/provider is never
  // overwritten (operator cost choices stand); optional media workers are left
  // to onboarding.
  const { created: workersCreated } = await seedManifestWorkers(ownerId, { requiredOnly: true });
  // A decider made before a use shipped: the use it lacks, as shipped.
  const deciderUsesFilled = await fillDeciderUses(ownerId);
  // The shipped Recall maps, once per brain (seedManifestRecallMaps). Last,
  // and never in the way of the steps above: a failure is retried on the
  // next version's reconcile.
  let recallMapsSeeded: string[] = [];
  try {
    recallMapsSeeded = await seedManifestRecallMaps(ownerId);
  } catch (err) {
    log('reconcile').warn(`recall maps not seeded (non-fatal): ${errorMessage(err)}`);
  }
  // The edition's own pipelines (installEditionPipelines): none in base.
  // Last, and never in the way of the steps above: it logs a failure and
  // does not throw.
  const editionPipelines = await installEditionPipelines(ownerId);

  return {
    builtinsSkipped,
    seededHeartbeats,
    personaChanges,
    contentKindChanges,
    provisioned,
    delegationChanges,
    specialistGrants,
    defsSynced,
    promptsUpgraded,
    retired,
    workersCreated,
    deciderUsesFilled,
    recallMapsSeeded,
    editionPipelines,
  };
}

export async function reconcileManifestOnBoot(): Promise<void> {
  if (ranThisProcess) return;
  ranThisProcess = true;

  // Production update mechanism only — in dev you run `bun run seed:*` by hand, and
  // dev may point at the prod DB (the tailnet workflow), which we must not mutate
  // on a `bun run dev` boot.
  if (env('NODE_ENV') !== 'production') return;
  if (feature('bootReconcileOff')) {
    console.log('[reconcile] disabled via MANTLE_DISABLE_BOOT_RECONCILE');
    return;
  }

  try {
    const ownerId = await resolveOwnerId();
    if (!ownerId) {
      console.log('[reconcile] no single owner — skipping (fresh/unprovisioned install)');
      return;
    }

    // Only reconcile an ALREADY-provisioned brain; onboarding seeds a fresh one.
    const [responder] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.ownerId, ownerId),
          eq(agents.enabled, true),
          inArray(agents.role, ['responder', 'assistant']),
        ),
      )
      .limit(1);
    if (!responder) {
      console.log('[reconcile] no provisioned responder — skipping (onboarding will seed)');
      return;
    }

    // Once per key: a normal restart on an already-synced brain is a no-op. A
    // changed settings pack changes the key, so it is seeded at a restart.
    const key = reconcileKey(APP_VERSION, EDITION_PACK);
    const prefs = await loadProfilePreferences(ownerId);
    if (prefs.lastReconciledVersion === key) return;

    const {
      builtinsSkipped,
      seededHeartbeats,
      personaChanges,
      contentKindChanges,
      provisioned,
      delegationChanges,
      specialistGrants,
      defsSynced,
      promptsUpgraded,
      retired,
      workersCreated,
      recallMapsSeeded,
      editionPipelines,
    } = await reconcileOwner(ownerId);
    await updateProfilePreferences(ownerId, { lastReconciledVersion: key });

    console.log(
      `[reconcile] synced manifest to v${APP_VERSION}` +
        (personaChanges.length ? `; persona ${personaChanges.join('; ')}` : ' (persona current)') +
        (contentKindChanges.length ? `; assistants ${contentKindChanges.join('; ')}` : '') +
        (provisioned.length ? `; provisioned ${provisioned.join(', ')}` : '') +
        (delegationChanges.length ? `; delegation ${delegationChanges.join('; ')}` : '') +
        (specialistGrants.length ? `; specialists ${specialistGrants.join('; ')}` : '') +
        (defsSynced.length ? `; defs synced ${defsSynced.join(', ')}` : '') +
        (promptsUpgraded.length ? `; prompts upgraded ${promptsUpgraded.join(', ')}` : '') +
        (retired.length ? `; retired ${retired.join(', ')}` : '') +
        (workersCreated.length ? `; workers +${workersCreated.map((w) => w.kind).join(',')}` : '') +
        (seededHeartbeats.length ? `; heartbeats +${seededHeartbeats.join(',')}` : '') +
        (recallMapsSeeded.length ? `; recall maps +${recallMapsSeeded.join(',')}` : '') +
        (editionPipelines.length ? `; edition pipelines ${editionPipelines.join(',')}` : '') +
        (builtinsSkipped ? `; builtins skipped ${builtinsSkipped}` : ''),
    );
  } catch (err) {
    // Best-effort: a reconcile failure must never take the server down.
    console.error('[reconcile] skipped (non-fatal):', err instanceof Error ? err.message : err);
  }
}
