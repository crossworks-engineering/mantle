/**
 * Pure helper for the boot reconcile. Dependency-free so it's unit-testable
 * (the vitest setup loads pure-logic modules only, not @/-aliased / DB code).
 */
import { createHash } from 'node:crypto';
// The leaf module of the runtime's slugs: no assistant runtime loads here.
import { TEAM_RESPONDER_SLUG } from '@mantle/runtime/slugs';
import { ORIGINAL_VERSION_NOTE } from '../studio/version-notes';

/**
 * The shipped prompt an agent should move to on upgrade, or null to leave its
 * prompt alone. A prompt is replaced only when it is, byte for byte, one of
 * the defaults the manifest shipped before (`retiredSha256`, see
 * ManifestAgent.retiredPromptSha256): nobody edited it, so the new default is
 * what the operator would have had. Any edit, even whitespace, keeps it.
 */
export function shippedPromptUpgrade(
  live: string | null | undefined,
  current: string | undefined,
  retiredSha256: readonly string[] | undefined,
): string | null {
  if (live == null || !current || !retiredSha256?.length || live === current) return null;
  const hash = createHash('sha256').update(live, 'utf8').digest('hex');
  return retiredSha256.includes(hash) ? current : null;
}

/** The start of the prose-version note the boot upgrade writes (reconcile.ts
 *  upgradeUneditedPrompts). The same words since v0.232.295, so the rows the
 *  fleet already holds carry it too. Never change it: the reader below keys
 *  on it. */
export const SHIPPED_UPGRADE_NOTE_PREFIX = 'Shipped default updated on upgrade';

/** The note the boot upgrade writes on the version it adds. */
export function shippedUpgradeNote(appVersion: string): string {
  return `${SHIPPED_UPGRADE_NOTE_PREFIX} to v${appVersion} (the prompt was unedited).`;
}

/**
 * Whether the boot upgrade may move an agent's prompt, from its prose history
 * (prompt_versions rows of agent.system_prompt). A matching hash is not enough:
 * an owner who reverts to an old default in the Studio writes that old text
 * back (revertProse saves it as a new version), and it hashes to a retired
 * default again. So the upgrade moves a prompt only while every row of its
 * history is one the upgrade itself wrote: v1, the original text saveProse
 * captured on the first save, and the versions it added. Any other row (an
 * edit, a revert, a save of any kind from the Studio) is the owner's word,
 * and the prompt is left as it is from then on: a revert in Studio sticks.
 *
 * A row is the upgrade's own when it has no author AND its note is the
 * original's or starts with SHIPPED_UPGRADE_NOTE_PREFIX. The Studio route
 * always saves with the signed-in author, so an owner's note can never pass
 * for one. No history at all (never saved) is the untouched case.
 */
export function promptHistoryIsShippedOnly(
  rows: readonly { note: string | null; author: string | null }[],
): boolean {
  return rows.every(
    (r) =>
      r.author === null &&
      r.note !== null &&
      (r.note === ORIGINAL_VERSION_NOTE || r.note.startsWith(SHIPPED_UPGRADE_NOTE_PREFIX)),
  );
}

/**
 * The manifest-persona groups an agent is MISSING. Reconcile uses this to UNION
 * new default groups onto an existing responder — it only ADDS, never removes,
 * so an operator's own grants (and removals of OTHER groups) are preserved. A
 * default group the operator deliberately removed will reappear after an update;
 * that's the manifest-as-capability-contract trade-off, and it's reversible.
 */
export function missingPersonaGroups(
  current: readonly string[] | null | undefined,
  manifestPersonaGroups: readonly string[],
): string[] {
  const have = new Set(current ?? []);
  return manifestPersonaGroups.filter((g) => !have.has(g));
}

/** The team responder's slug (manifest.ts): the Team workspace's assistant
 *  on a brain switched before 0286 (the 0251 attach rule). A newer brain has
 *  no Team: no workspace holds it until an Admin user attaches it. One
 *  source, the runtime's. */
export { TEAM_RESPONDER_SLUG };

/**
 * Of the groups reconcile would add, keep only those the agent may use: an
 * adminOnly group
 * (0254) is never added to the assistant of a workspace other than Admin,
 * nor to the team responder on no workspace (whose role is custom), nor to
 * a responder or assistant on no workspace: its turns never hold the Admin
 * workspace. Without this, every image update would re-add `team-read-admin`
 * to the team responder. Every other agent gets them all. A brain not on
 * workspaces does not start, so it needs no rule here.
 */
export function groupsForAgent(
  groups: readonly string[],
  agent: { workspace: 'admin' | 'other' | 'none'; role?: string | null; slug?: string | null },
  adminOnlyGroups: ReadonlySet<string>,
): string[] {
  const outsideAdmin =
    agent.workspace === 'other' ||
    (agent.workspace === 'none' &&
      (agent.slug === TEAM_RESPONDER_SLUG ||
        agent.role === 'responder' ||
        agent.role === 'assistant'));
  return outsideAdmin ? groups.filter((g) => !adminOnlyGroups.has(g)) : [...groups];
}

/**
 * Converge an agent's skill links toward the manifest — the remove-capable
 * counterpart to missingPersonaGroups (which only adds).
 *
 * The manifest authoritatively owns which of ITS OWN skills an agent carries.
 * So: keep every operator-authored skill (a slug the manifest doesn't own) and
 * every manifest skill the agent still wants; DROP a manifest-owned skill the
 * agent no longer wants — a RETIRED default, e.g. `rich_writing` once the persona
 * moved to `chat_writing`. Then attach any still-wanted skill not yet present.
 *
 * @param current        the agent's current skill_slugs
 * @param wanted         the skills the manifest assigns to THIS agent
 * @param manifestOwned  every slug the manifest owns (MANIFEST_SKILL_SLUGS)
 * @param addable        wanted slugs whose skill row exists + is enabled — the
 *                       only ones safe to attach. Defaults to `wanted` (caller
 *                       guarantees existence). The DROP side ignores this: a
 *                       wanted skill is never dropped just for being disabled.
 * @returns kept-current (operator + still-wanted) followed by newly-added wanted
 */
export function convergeManifestSkills(
  current: readonly string[] | null | undefined,
  wanted: readonly string[],
  manifestOwned: ReadonlySet<string>,
  addable: readonly string[] = wanted,
): string[] {
  const wantedSet = new Set(wanted);
  const kept = (current ?? []).filter((s) => !manifestOwned.has(s) || wantedSet.has(s));
  const have = new Set(kept);
  const added = addable.filter((s) => wantedSet.has(s) && !have.has(s));
  return [...kept, ...added];
}

/**
 * Agent params the OWNER sets per agent: switches, not tuning. The boot
 * reconcile and the per-item Adopt keep the stored value of these keys; the
 * manifest owns the rest (temperature, max_tokens). Decided 2026-10-05 ("keep
 * switches"): before, a tool_loading 'deferred' set on a specialist went back
 * to the manifest params on the next version's reconcile.
 */
export const OWNER_PARAM_KEYS = ['tool_loading', 'suggest_follow_up', 'top_p'] as const;

/** The params a specialist should hold after reconcile: the manifest's, with
 *  each OWNER_PARAM_KEYS value the live row carries laid on top. */
export function specialistParamsTarget(
  manifest: Record<string, unknown> | null | undefined,
  live: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(manifest ?? {}) };
  for (const k of OWNER_PARAM_KEYS) {
    if (live?.[k] !== undefined) out[k] = live[k];
  }
  return out;
}

/** Equal as stored jsonb: top-level key order does not count (Postgres jsonb
 *  re-orders keys, so a plain JSON.stringify compare of a row against a
 *  literal can differ on order alone). */
export function sameTopLevel(
  a: Record<string, unknown> | null | undefined,
  b: Record<string, unknown> | null | undefined,
): boolean {
  const norm = (o: Record<string, unknown> | null | undefined) =>
    JSON.stringify(Object.entries(o ?? {}).sort(([x], [y]) => x.localeCompare(y)));
  return norm(a) === norm(b);
}

/**
 * The decider's params with every use the manifest names and the live row
 * lacks added (owner, 2026-12-10). A use the row has, on, off, live or in
 * shadow, is the owner's and stays as it is. Null: nothing is missing.
 * Pure.
 */
export function deciderParamsWithMissingUses(
  manifest: Record<string, unknown> | null | undefined,
  live: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  const shipped = (manifest?.uses ?? {}) as Record<string, unknown>;
  const have = (live?.uses ?? {}) as Record<string, unknown>;
  const missing = Object.keys(shipped).filter((use) => have[use] === undefined);
  if (missing.length === 0) return null;
  const uses = { ...have };
  for (const use of missing) uses[use] = shipped[use];
  return { ...(live ?? {}), uses };
}
