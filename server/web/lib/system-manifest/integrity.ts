/**
 * Live config-integrity checker — diffs the real agent/skill/tool/worker rows
 * against the manifest and validates referential integrity, catching the
 * silent-drop cases the runtime resolvers hide (resolveAgentSkills /
 * resolveAgentTools just omit a missing/disabled link with no error).
 *
 * Read-only. Surfaced in /debug/integrity (System tab) and reused by the
 * onboarding Check step. Returns severity-tagged findings (same vocabulary as
 * the corpus audit) — green when every vital link resolves.
 */

import {
  db,
  agents,
  heartbeats,
  skills,
  toolGroups,
  tools,
  eq,
  type AgentMemoryConfig,
} from '@mantle/db';
import { listBuiltins } from '@mantle/tools';
import { listAiWorkers } from '@/lib/ai-workers';
import type { SystemCheck, SystemReport, SystemSample } from '@mantle/client-types/types/integrity';
import {
  MANIFEST_AGENTS,
  MANIFEST_TOOL_GROUPS,
  MANIFEST_HEARTBEATS,
  MANIFEST_WORKERS,
  DELEGATE_SLUGS,
  PERSONA_SLUG,
} from './manifest';
import { resolveEffectivePersona } from './persona';
import { computeGroupToolFindings } from './group-checks';

function delegateTo(memoryConfig: unknown): string[] {
  const dt = (memoryConfig as AgentMemoryConfig | null)?.delegate_to;
  return Array.isArray(dt) ? (dt as string[]) : [];
}

export async function checkSystemIntegrity(ownerId: string): Promise<SystemReport> {
  const [agentRows, skillRows, toolGroupRows, toolRows, workers] = await Promise.all([
    db
      .select({
        slug: agents.slug,
        enabled: agents.enabled,
        role: agents.role,
        priority: agents.priority,
        skillSlugs: agents.skillSlugs,
        toolGroupSlugs: agents.toolGroupSlugs,
        memoryConfig: agents.memoryConfig,
      })
      .from(agents)
      .where(eq(agents.ownerId, ownerId)),
    db
      .select({ slug: skills.slug, enabled: skills.enabled })
      .from(skills)
      .where(eq(skills.ownerId, ownerId)),
    db
      .select({
        slug: toolGroups.slug,
        enabled: toolGroups.enabled,
        toolSlugs: toolGroups.toolSlugs,
      })
      .from(toolGroups)
      .where(eq(toolGroups.ownerId, ownerId)),
    db
      .select({ slug: tools.slug, handler: tools.handler, enabled: tools.enabled })
      .from(tools)
      .where(eq(tools.ownerId, ownerId)),
    listAiWorkers(ownerId),
  ]);

  const agentBySlug = new Map(agentRows.map((a) => [a.slug, a] as const));
  const enabledToolSlugs = new Set(toolRows.filter((t) => t.enabled).map((t) => t.slug));
  const enabledSkillSlugs = new Set(skillRows.filter((s) => s.enabled).map((s) => s.slug));
  const enabledToolGroupSlugs = new Set(toolGroupRows.filter((g) => g.enabled).map((g) => g.slug));
  const toolGroupBySlug = new Map(toolGroupRows.map((g) => [g.slug, g] as const));

  /** P6: an agent's effective tool set = the tools conferred by its ENABLED
   *  granted groups (tool groups are the sole grant mechanism). */
  const effectiveAgentTools = (a: { toolGroupSlugs?: string[] | null }): Set<string> => {
    const set = new Set<string>();
    for (const g of a.toolGroupSlugs ?? []) {
      const grp = toolGroupBySlug.get(g);
      if (grp?.enabled) for (const t of grp.toolSlugs ?? []) set.add(t);
    }
    return set;
  };

  const checks: SystemCheck[] = [];

  // A builtin's slug, an MCP-only one too, that a tool of another kind holds, on
  // or off: the seed skips it, and that name means the builtin in an approval.
  {
    const builtins = new Set(listBuiltins().map((d) => d.slug));
    const samples = toolRows
      .filter((t) => builtins.has(t.slug) && t.handler.kind !== 'builtin')
      .map((t) => ({ id: t.slug, detail: `a ${t.handler.kind} tool holds this slug` }));
    checks.push({
      key: 'builtin-slugs',
      label: 'Built-in tool slugs',
      severity: 'medium',
      ok: samples.length === 0,
      detail:
        samples.length === 0
          ? 'no other tool holds a built-in slug'
          : `${samples.length} built-in slugs held by another tool: rename or delete that tool`,
      samples,
    });
  }

  // 1. Persona — exists, enabled, can act, can delegate, carries grounding skills.
  //    Slug-flexible: anchor on the canonical slug `assistant`, but on a brain
  //    hand-built before onboarding (persona = an operator slug like
  //    telegram-default/Saskia) fall back to the real responder so it's measured
  //    against the persona it actually has. See ./persona.ts.
  const persona = resolveEffectivePersona(agentRows);
  const personaSlug = persona?.slug ?? PERSONA_SLUG;
  {
    const samples: SystemSample[] = [];
    let ok = true;
    if (!persona || !persona.enabled) {
      ok = false;
      samples.push({
        id: personaSlug,
        detail: persona
          ? 'disabled'
          : 'no persona agent (no slug `assistant`, no enabled responder)',
      });
    } else {
      const eff = effectiveAgentTools(persona);
      if (eff.size === 0) {
        ok = false;
        samples.push({
          id: personaSlug,
          detail: 'no tools attached (no groups granted) — cannot act',
        });
      } else if (!eff.has('invoke_agent')) {
        ok = false;
        samples.push({ id: personaSlug, detail: 'missing invoke_agent — cannot delegate' });
      }
      const skillSet = new Set(persona.skillSlugs ?? []);
      for (const s of ['tool_grounding', 'voice_reply']) {
        if (!skillSet.has(s)) {
          ok = false;
          samples.push({ id: s, detail: 'behaviour skill not attached to the persona' });
        }
      }
    }
    checks.push({
      key: 'persona',
      label: `Persona agent (${personaSlug})`,
      severity: 'high',
      ok,
      detail: ok
        ? `${effectiveAgentTools(persona!).size} tools · can delegate · grounded`
        : 'the persona is missing or can’t act — fix before relying on the assistant',
      samples,
    });
  }

  // 2. Specialist agents present + enabled.
  {
    const samples: SystemSample[] = [];
    for (const a of MANIFEST_AGENTS) {
      if (a.isPersona) continue;
      const row = agentBySlug.get(a.slug);
      if (!row || !row.enabled) {
        samples.push({ id: a.slug, detail: row ? 'disabled' : 'not seeded' });
      }
    }
    checks.push({
      key: 'specialists',
      label: 'Specialist agents',
      severity: 'high',
      ok: samples.length === 0,
      detail:
        samples.length === 0
          ? `${MANIFEST_AGENTS.length - 1} specialists seeded + enabled`
          : `${samples.length} missing/disabled — delegation + editor Assist degrade`,
      samples,
    });
  }

  // 3. Delegation wiring — persona delegates to every specialist that exists.
  {
    const dt = new Set(persona ? delegateTo(persona.memoryConfig) : []);
    const samples: SystemSample[] = [];
    for (const slug of DELEGATE_SLUGS) {
      const exists = agentBySlug.get(slug)?.enabled;
      if (exists && !dt.has(slug)) {
        samples.push({ id: slug, detail: 'agent exists but is not in the persona’s delegate_to' });
      }
    }
    checks.push({
      key: 'delegation',
      label: 'Delegation wiring',
      severity: 'medium',
      ok: samples.length === 0,
      detail:
        samples.length === 0
          ? 'the persona delegates to every available specialist'
          : `${samples.length} specialist(s) not wired into delegate_to`,
      samples,
    });
  }

  // 4. Specialist skills — each manifest agent carries its manifest skillSlugs.
  {
    const samples: SystemSample[] = [];
    for (const a of MANIFEST_AGENTS) {
      const row = agentBySlug.get(a.slug);
      if (!row) continue;
      const have = new Set(row.skillSlugs ?? []);
      for (const s of a.skillSlugs) {
        if (!have.has(s))
          samples.push({ id: `${a.slug}:${s}`, detail: `${a.slug} is missing skill '${s}'` });
      }
    }
    checks.push({
      key: 'agent-skills',
      label: 'Agent ↔ skill links',
      severity: 'medium',
      ok: samples.length === 0,
      detail:
        samples.length === 0
          ? 'every agent carries its expected skills'
          : `${samples.length} expected skill link(s) missing`,
      samples,
    });
  }

  // 5. (P6: agents reference tools only via tool groups — the per-agent
  //    dangling-tool check is gone; group→tool resolution + dangling-group refs
  //    below (checks 7 / 7c) cover it.)

  // 6. Dangling skill links — ANY agent referencing a missing/disabled skill.
  {
    const samples: SystemSample[] = [];
    for (const a of agentRows) {
      for (const s of a.skillSlugs ?? []) {
        if (!enabledSkillSlugs.has(s))
          samples.push({
            id: `${a.slug}:${s}`,
            detail: `${a.slug} → skill '${s}' missing or disabled`,
          });
      }
    }
    checks.push({
      key: 'dangling-skills',
      label: 'Dangling skill references',
      severity: 'high',
      ok: samples.length === 0,
      detail:
        samples.length === 0
          ? 'every agent skill slug resolves to an enabled skill'
          : `${samples.length} dangling skill ref(s) — the behaviour silently drops`,
      samples: samples.slice(0, 25),
    });
  }

  // 7. Tool group → tool links — manifest groups must be seeded + enabled, and
  //    every enabled group's (manifest OR custom) bundled tools must resolve.
  //    Surfaces two silent-loss paths the runtime hides: a DISABLED manifest
  //    group (M1 — the self-heal floor + grants lose its tools with no error)
  //    and a CUSTOM group referencing a disabled tool (M2). Pure logic in
  //    group-checks.ts. (Skills carry no tools as of P4 — no skill→tool check.)
  {
    const samples: SystemSample[] = computeGroupToolFindings(
      new Set(MANIFEST_TOOL_GROUPS.map((g) => g.slug)),
      toolGroupRows,
      enabledToolSlugs,
    );
    checks.push({
      key: 'group-tools',
      label: 'Tool group ↔ tool links',
      severity: 'medium',
      ok: samples.length === 0,
      detail:
        samples.length === 0
          ? 'every tool group is seeded, enabled, and its tools resolve'
          : `${samples.length} tool-group issue(s)`,
      samples: samples.slice(0, 25),
    });
  }

  // 7c. Dangling tool-group references — ANY agent granting a missing/disabled group.
  {
    const samples: SystemSample[] = [];
    for (const a of agentRows) {
      for (const g of a.toolGroupSlugs ?? []) {
        if (!enabledToolGroupSlugs.has(g))
          samples.push({
            id: `${a.slug}:${g}`,
            detail: `${a.slug} → tool group '${g}' missing or disabled`,
          });
      }
    }
    checks.push({
      key: 'dangling-groups',
      label: 'Dangling tool-group references',
      severity: 'high',
      ok: samples.length === 0,
      detail:
        samples.length === 0
          ? 'every agent tool-group grant resolves to an enabled group'
          : `${samples.length} dangling tool-group ref(s) — the capability silently drops`,
      samples: samples.slice(0, 25),
    });
  }

  // 8. Baseline workers — a default, enabled worker for each required kind.
  {
    const defaultEnabledKinds = new Set(
      workers.filter((w) => w.enabled && w.isDefault).map((w) => w.kind),
    );
    const requiredKinds = MANIFEST_WORKERS.filter((w) => w.required).map((w) => w.kind);
    const samples: SystemSample[] = [];
    for (const w of MANIFEST_WORKERS) {
      if (w.required && !defaultEnabledKinds.has(w.kind)) {
        samples.push({
          id: w.kind,
          detail: `no default+enabled '${w.kind}' worker — the memory core won’t ${w.kind === 'extractor' ? 'index' : 'run that step'}`,
        });
      }
    }
    checks.push({
      key: 'workers',
      label: 'Baseline workers',
      severity: 'high',
      ok: samples.length === 0,
      // Derive the ready list from the required kinds so it never drifts as the
      // baseline set grows (e.g. the narrator).
      detail:
        samples.length === 0
          ? `${requiredKinds.join(' · ')} ready`
          : `${samples.length} required worker(s) missing`,
      samples,
    });
  }

  // 9. Baseline heartbeats — installed, pointed at a real agent + skill, and
  //    the answering agent actually holds the tool group the heartbeat needs.
  //    A heartbeat that fires without its tools burns a turn and fails on the
  //    first call, which looks like a model problem and is a grant problem.
  {
    const rows = await db
      .select({
        slug: heartbeats.slug,
        agentSlug: heartbeats.agentSlug,
        skillSlug: heartbeats.skillSlug,
        status: heartbeats.status,
      })
      .from(heartbeats)
      .where(eq(heartbeats.ownerId, ownerId));
    const bySlug = new Map(rows.map((r) => [r.slug, r]));
    // Enabled only — the fire loop requires skills.enabled=true, so a
    // disabled skill would read green here and auto-pause on the next fire.
    const skillSlugs = new Set(skillRows.filter((sk) => sk.enabled).map((sk) => sk.slug));
    const samples: SystemSample[] = [];

    for (const def of MANIFEST_HEARTBEATS) {
      const row = bySlug.get(def.slug);
      if (!row) {
        samples.push({ id: def.slug, detail: `not installed — run reconcile or applyManifest` });
        continue;
      }
      // A PAUSED heartbeat is an operator decision, not a defect. Never flag it.
      if (row.status === 'paused') continue;
      const agent = agentRows.find((a) => a.slug === row.agentSlug);
      if (!agent) {
        samples.push({
          id: def.slug,
          detail: `points at agent '${row.agentSlug}', which does not exist — it will auto-pause on the next fire`,
        });
        continue;
      }
      if (!skillSlugs.has(row.skillSlug)) {
        samples.push({
          id: def.slug,
          detail: `skill '${row.skillSlug}' missing or disabled — the fire loop auto-pauses on it`,
        });
        continue;
      }
      if (!(agent.toolGroupSlugs ?? []).includes(def.requiresToolGroup)) {
        samples.push({
          id: def.slug,
          detail: `agent '${row.agentSlug}' lacks the '${def.requiresToolGroup}' group — it will fire, then fail on its first tool call`,
        });
      }
    }

    checks.push({
      key: 'heartbeats',
      label: 'Baseline heartbeats',
      // Medium, not high: a missing heartbeat degrades self-monitoring; it does
      // not break a turn the user is waiting on.
      severity: 'medium',
      ok: samples.length === 0,
      detail:
        samples.length === 0
          ? MANIFEST_HEARTBEATS.map((h) => h.slug).join(' · ') + ' ready'
          : `${samples.length} heartbeat problem(s)`,
      samples,
    });
  }

  // (There is no per-surface Assist binding to check anymore: no surface
  // pre-selects an agent — the responder delegates to the specialists via
  // invoke_agent, and check 3's delegation wiring covers that path.)

  return {
    generatedAt: new Date().toISOString(),
    checks,
    problems: checks.filter((c) => !c.ok).length,
  };
}
