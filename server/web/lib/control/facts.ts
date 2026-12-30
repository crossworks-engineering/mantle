/**
 * The subject box's `facts` case (phase 3, the fleet matrix,
 * docs/control-center.md): what the Control Center shows of this box, read
 * only. A case on the signed route like the others (box.ts), so the same
 * two checks hold it and no agent, MCP client or API key on the box
 * reaches it.
 *
 * Numbers, settings and model ids only: box_status's own numbers (schema 1,
 * the same 30-second collection as the Status screen), the company sign-in
 * mode, each agent's role and each AI worker's kind with its provider and
 * model, two counts and the last backup's time and outcome. An agent's
 * slug goes only when it is one the system ships (the manifest's): any
 * other slug was made from a name someone gave it (a person's own
 * assistant, a custom agent), so it goes as null; a worker goes by its
 * kind alone. Never a name, a prompt, a key, a login's email or any user
 * data. The CC holds each string to a pattern of its own (run.ts), so a
 * box's free text never reaches it either way.
 *
 * `host`: the machine's own security checks (@mantle/config host-check.ts),
 * fixed words, numbers and dates.
 *
 * `keys` (key status on the fleet, @mantle/api-keys key-status.ts): one
 * line per provider key the box holds, with a short print of the key (its
 * head and its last 4, held to a strict pattern), never the key nor a hash
 * of it. Null with `keysReason`: `scope` while the box's scope line refuses
 * the CC (MANTLE_CONTROL_CENTER_SCOPE=none), `error` when the read failed
 * (logged here; the rest of the facts still go).
 */
import { readHostCheck } from '@mantle/config';
import { loadBackupStatus } from '@mantle/content';
import { agents, aiWorkers, apps, asc, db, getDefaultWorker, sql, workspaces } from '@mantle/db';
import { CONTROL_FACTS_MAX_ROWS, type ControlFacts } from '@mantle/db/schema';
import { errorMessage } from '@mantle/std';
import { log } from '@mantle/tracing';
import { oidcSettings } from '@/lib/oidc/settings';
import { MANIFEST_AGENTS } from '@/lib/system-manifest/manifest';
import { endpointPrint } from './endpoint';
import { controlScopeLine } from './env';
import { keyLines } from '@mantle/api-keys';

/** The agent slugs the system ships: the only slugs a facts answer names. */
const SHIPPED = new Set(MANIFEST_AGENTS.map((a) => a.slug));

/** This box's facts. `ownerId` is the brain's anchor (the control actor's
 *  id). The status and the backup are left out when they fail (null), so a
 *  slow probe never hides the rest; a failed read of the agents, workers or
 *  counts fails the call (the CC records its code). */
export async function collectFacts(ownerId: string): Promise<ControlFacts> {
  const [status, agentRows, workerRows, counts, backup, keys] = await Promise.all([
    readStatus(ownerId),
    db
      .select({
        slug: agents.slug,
        role: agents.role,
        provider: agents.provider,
        model: agents.model,
        enabled: agents.enabled,
        assigned: sql<boolean>`${agents.assignedUserId} is not null`,
        baseUrl: agents.baseUrl,
      })
      .from(agents)
      .orderBy(asc(agents.slug))
      .limit(CONTROL_FACTS_MAX_ROWS),
    db
      .select({
        id: aiWorkers.id,
        kind: aiWorkers.kind,
        provider: aiWorkers.provider,
        model: aiWorkers.model,
        enabled: aiWorkers.enabled,
        baseUrl: aiWorkers.baseUrl,
      })
      .from(aiWorkers)
      .orderBy(asc(aiWorkers.kind), asc(aiWorkers.slug))
      .limit(CONTROL_FACTS_MAX_ROWS),
    db
      .select({
        workspaces: sql<number>`(select count(*)::int from ${workspaces})`,
        apps: sql<number>`(select count(*)::int from ${apps})`,
      })
      .from(sql`(select 1) as one`),
    loadBackupStatus(ownerId).catch(() => null),
    readKeys(ownerId),
  ]);
  // The worker that runs each kind: the runtime's own pick (getDefaultWorker).
  const runs = new Set<string>();
  for (const kind of new Set(workerRows.map((w) => w.kind))) {
    const w = await getDefaultWorker(ownerId, kind);
    if (w) runs.add(w.id);
  }
  return {
    schema: 1,
    at: new Date().toISOString(),
    status,
    signIn: oidcSettings().mode,
    agents: agentRows.map(({ baseUrl, ...a }) => {
      const assigned = a.assigned === true;
      const slug = !assigned && SHIPPED.has(a.slug) ? a.slug : null;
      return { ...a, slug, role: String(a.role), assigned, endpoint: endpointPrint(baseUrl) };
    }),
    workers: workerRows.map(({ id, baseUrl, ...w }) => ({
      ...w,
      kind: String(w.kind),
      default: runs.has(id),
      endpoint: endpointPrint(baseUrl),
    })),
    counts: { workspaces: counts[0]?.workspaces ?? 0, apps: counts[0]?.apps ?? 0 },
    backup: backup
      ? { lastRunAt: backup.lastRunAt, ok: backup.ok, lastSuccessAt: backup.lastSuccessAt ?? null }
      : null,
    host: readHostCheck(),
    ...keys,
  };
}

/** The key part: the lines, or null and why. A failed read costs the key
 *  part only. */
async function readKeys(ownerId: string): Promise<Pick<ControlFacts, 'keys' | 'keysReason'>> {
  if (controlScopeLine().scope === null) return { keys: null, keysReason: 'scope' };
  try {
    return { keys: await keyLines(ownerId) };
  } catch (err) {
    log('control').warn('facts: no key lines:', errorMessage(err));
    return { keys: null, keysReason: 'error' };
  }
}

/** box_status's numbers (lazily loaded: the collectors live in the web
 *  process), or null. */
async function readStatus(ownerId: string): Promise<ControlFacts['status']> {
  try {
    const [{ boxStatus }, { shapeBoxStatus }] = await Promise.all([
      import('@/lib/box-status'),
      import('@mantle/tools/box-status'),
    ]);
    return shapeBoxStatus(await boxStatus(ownerId));
  } catch (err) {
    log('control').warn('facts: no box status:', errorMessage(err));
    return null;
  }
}
