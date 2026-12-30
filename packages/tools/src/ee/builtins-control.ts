/**
 * Builtins: the Control Center's tools (docs/control-center.md), the same
 * acts as the Fleet screen (server/web app/api/(ee)/fleet). On a Control Center
 * only (the edition switch control-center): the registry imports this module and
 * registers them on a CC alone (registry.ts), so elsewhere no control_*
 * tool exists and none of this is loaded. Admin only (the settings area);
 * the writes are peerRisky, so an API key must name them. In no shipped
 * agent's grant.
 *
 * They only write the CC's own rows. The calls to the boxes are made by the
 * control service alone, from these rows: no tool here signs anything.
 */
import { CONTROL_CENTER_SWITCH, editionFeature, env } from '@mantle/config';
import { seal } from '@mantle/crypto';
import {
  askControlKeyTests,
  keptKeyBox,
  keyTestBoxes,
  listControlKeys,
  selfKeyBox,
  addControlBox,
  checkKeyInput,
  checkModelChanges,
  checkSettingChanges,
  controlKeyAad,
  queueControlKey,
  queueControlWrites,
  checkBan,
  checkBoxUrl,
  broadcastTargets,
  checkBroadcast,
  listControlBroadcasts,
  makeControlBroadcast,
  controlServiceState,
  liftControlBan,
  listControlBans,
  listControlBoxes,
  listControlMatrix,
  listControlResults,
  makeControlBan,
  previewControlBan,
  removeControlBox,
} from '@mantle/db/ee/control-center';
import { authUsers, db, eq } from '@mantle/db';
import { ownKeyLines } from '@mantle/api-keys';
import type { FleetKeyBox } from '@mantle/client-types';
import { isUuid } from '@mantle/std';
import { withHostIps } from '@mantle/std/host-ips';
import { readFleetDefaultModel, setFleetDefaultModel } from './fleet-default-model';
import {
  readFleetSecwall,
  SECWALL_MAX_BLOCKS,
  SECWALL_MAX_HOURS,
  SECWALL_REASONS,
} from './fleet-secwall';
import { areaSystem } from '../admin-gate';
import { CS } from '../client-sourced-rule';
import { actingLoginId } from '../surface';
import type { BuiltinToolDef, ToolHandlerContext, ToolHandlerResult } from '../types';
import { control_tool_call, control_tool_list } from './builtins-control-tools';
import { toolError, notFound } from '../errors';

const NOT_A_CC: ToolHandlerResult = {
  ok: false,
  error: 'This box is not a Control Center (the control-center switch is not on).',
};

/** Runs `fn` on a CC, in the settings area, with its errors said plainly. */
export async function onCc(
  slug: string,
  fn: () => Promise<ToolHandlerResult>,
): Promise<ToolHandlerResult> {
  if (!editionFeature(CONTROL_CENTER_SWITCH)) return NOT_A_CC;
  try {
    return await areaSystem('settings', fn);
  } catch (err) {
    return toolError(err, slug);
  }
}

export const by = (ctx: ToolHandlerContext) => `mcp:${actingLoginId(ctx.surface) ?? ctx.ownerId}`;
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** Who sends a broadcast, as the route names them: the acting login's
 *  email (the name on every box's line and push), never an id. */
async function senderOf(ctx: ToolHandlerContext): Promise<string> {
  const id = actingLoginId(ctx.surface) ?? ctx.ownerId;
  const [row] = await db
    .select({ email: authUsers.email })
    .from(authUsers)
    .where(eq(authUsers.id, id))
    .limit(1);
  return row?.email?.toLowerCase() || 'IT';
}

const control_public_key: BuiltinToolDef = {
  slug: 'control_public_key',
  policy: { effect: 'read', spends: 'none', scope: { area: 'settings' } },
  name: 'Control Center key',
  description:
    "The Control Center's public key, its fingerprint, and the two .env lines each subject box sets (MANTLE_CONTROL_CENTER and MANTLE_CONTROL_CENTER_KEY). The public key is safe to show. `key: null` until the control service has started once.",
  inputSchema: { type: 'object', properties: {} },
  handler: () =>
    onCc('control_public_key', async () => {
      const s = await controlServiceState();
      const url = (env('MANTLE_PUBLIC_URL') ?? '').trim().replace(/\/+$/, '');
      return {
        ok: true,
        output: s
          ? {
              key: s.publicKey,
              fingerprint: s.fingerprint,
              lastTickAt: s.lastTickAt,
              envLines: [
                `MANTLE_CONTROL_CENTER=${url}`,
                `MANTLE_CONTROL_CENTER_KEY=${s.publicKey}`,
              ],
            }
          : { key: null },
      };
    }),
};

const control_box_list: BuiltinToolDef = {
  slug: 'control_box_list',
  policy: { effect: 'read', spends: 'none', scope: { area: 'settings' } },
  name: 'List fleet boxes',
  description:
    'The boxes linked to this Control Center: URL, label, `ips` (the IPs this Control Center resolves the URL host to, IPv4 first; empty when the host is an IP or DNS gave no answer), last run, last good run, and `lastReason` when the last run failed (off: the box has no control lines in its .env; time: clock skew; sig: the box holds another key; unreachable; http-NNN). `lastResult` holds what the last run did there, with `owner`: box owners a ban matched, which stay live.',
  inputSchema: { type: 'object', properties: {} },
  handler: () =>
    onCc('control_box_list', async () => ({
      ok: true,
      output: { boxes: await withHostIps(await listControlBoxes()) },
    })),
};

const control_box_add: BuiltinToolDef = {
  slug: 'control_box_add',
  policy: {
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    matrix: { none: "names no item: a row of the Control Center's box list" },
    clientSourced: CS.always('it points the fleet ban at another box'),
  },
  name: 'Link a fleet box',
  description:
    'Link a subject box by its https origin (no path). The box must also carry the two .env lines from `control_public_key`; until then its runs fail with `off`. Its first run starts at once.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The box origin, e.g. https://box.example.com' },
      label: { type: 'string', description: 'A short name for the box (optional).' },
    },
    required: ['url'],
  },
  handler: (input, ctx) =>
    onCc('control_box_add', async () => {
      const url = checkBoxUrl(str(input.url) ?? '');
      if (!url.ok) return { ok: false, error: url.error };
      const box = await addControlBox(url.value, str(input.label) ?? null, by(ctx));
      return box
        ? { ok: true, output: { box } }
        : { ok: false, error: 'That box is already linked.' };
    }),
};

const control_box_remove: BuiltinToolDef = {
  slug: 'control_box_remove',
  policy: {
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    destructive: true,
    // A remove is a delete (risk-class-snapshot.test.ts), though a box row
    // is no item: control_box_add links it again.
    riskClass: 'delete',
    idempotent: true,
    matrix: { none: "names no item: a row of the Control Center's box list" },
    clientSourced: CS.always('it stops the fleet ban reaching a box'),
  },
  name: 'Unlink a fleet box',
  description:
    'Stop every call from this Control Center to a box. What was done on the box stays as it is.',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'The box id from control_box_list.' } },
    required: ['id'],
  },
  handler: (input) =>
    onCc('control_box_remove', async () => {
      const id = str(input.id);
      if (!id || !isUuid(id)) return { ok: false, error: 'Give the box id from control_box_list.' };
      return (await removeControlBox(id.toLowerCase()))
        ? { ok: true, output: { removed: true } }
        : notFound('box', id, 'control_box_list');
    }),
};

const control_ban: BuiltinToolDef = {
  slug: 'control_ban',
  policy: {
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    matrix: { none: "names no item: a row of the Control Center's bans" },
    clientSourced: CS.always('it disables people on every linked box'),
  },
  name: 'Ban a person on the fleet',
  description:
    "Disable a person's logins on every linked box. Matched by email (lowercase, exact) and, when given, by a company sign-in issuer plus object id. control_ban_lift undoes it. `archive: true` makes it a permanent disable instead (the login never signs in again, nothing is deleted, only a box Admin restores it by hand): a person's act, so an agent may send only `archive: false`; ask the user to archive on the Fleet screen. A box owner is never disabled; it is reported. Call with `preview: true` first to see what the ban matches on each box, then again without it to make the ban; it runs at once.",
  inputSchema: {
    type: 'object',
    properties: {
      emails: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 50,
        description: "The person's email addresses, e.g. ['ann@example.com'].",
      },
      issuer: { type: 'string', description: 'Company sign-in issuer URL (optional, with oid).' },
      oid: { type: 'string', description: 'Company sign-in object id (optional, with issuer).' },
      archive: {
        type: 'boolean',
        description:
          "true: a permanent disable (a person's act). Left out or false: a disable the CC can lift.",
      },
      reason: { type: 'string', description: 'Why, for the record (optional).' },
      preview: { type: 'boolean', description: 'true: make nothing, show the matches.' },
    },
  },
  handler: (input, ctx) =>
    onCc('control_ban', async () => {
      const ban = checkBan({
        emails: Array.isArray(input.emails)
          ? input.emails.filter((e): e is string => typeof e === 'string')
          : [],
        issuer: str(input.issuer) ?? null,
        oid: str(input.oid) ?? null,
        kind: input.archive === true ? 'archive' : 'disable',
        reason: str(input.reason) ?? null,
      });
      if (!ban.ok) return { ok: false, error: ban.error };
      if (input.preview === true) {
        return { ok: true, output: { preview: await previewControlBan(ban.value) } };
      }
      return { ok: true, output: { ban: await makeControlBan(ban.value, by(ctx)) } };
    }),
};

const control_ban_list: BuiltinToolDef = {
  slug: 'control_ban_list',
  policy: { effect: 'read', spends: 'none', scope: { area: 'settings' } },
  name: 'List fleet bans',
  description:
    'The fleet bans: keys, kind, who made and lifted each, how many boxes and logins the last runs matched, and `ownerIds` (box owners a ban matched, never disabled). `lifted: true` lists lifted bans too. `results` gives the same per box.',
  inputSchema: {
    type: 'object',
    properties: { lifted: { type: 'boolean', description: 'true: lifted bans too.' } },
  },
  handler: (input) =>
    onCc('control_ban_list', async () => ({
      ok: true,
      output: {
        bans: await listControlBans({ lifted: input.lifted === true }),
        results: await listControlResults(),
      },
    })),
};

const control_ban_lift: BuiltinToolDef = {
  slug: 'control_ban_lift',
  policy: {
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    matrix: { none: "names no item: a row of the Control Center's bans" },
    clientSourced: CS.always('it lets banned people back in on every box'),
  },
  name: 'Lift a fleet ban',
  description:
    'Lift a fleet ban. A disable ban: the next run re-enables the logins it disabled that no other active ban matches, and never a login a box Admin disabled by hand. An archive ban is retired: its runs stop, and its logins stay archived until a box Admin restores them by hand.',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'The ban id from control_ban_list.' } },
    required: ['id'],
  },
  handler: (input, ctx) =>
    onCc('control_ban_lift', async () => {
      const id = str(input.id);
      if (!id || !isUuid(id)) return { ok: false, error: 'Give the ban id from control_ban_list.' };
      const ban = await liftControlBan(id.toLowerCase(), by(ctx));
      return ban
        ? { ok: true, output: { ban } }
        : { ok: false, error: 'No active ban with that id.' };
    }),
};

const control_key_set: BuiltinToolDef = {
  slug: 'control_key_set',
  policy: {
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    matrix: { none: "names no item: a key job on the Control Center's box rows" },
    clientSourced: CS.always('it sets a provider key on every box it names'),
  },
  redactInputFields: ['value'],
  name: 'Set a provider key on the fleet',
  description:
    "Set or replace one provider key (e.g. `openrouter`) on every linked box, or on the boxes `boxIds` names. Each box sets it as its Keys screen does, tests it, and answers ok or a reason (`service`: not on that box's list; `refused`: the name holds a password or the vault said no; `untested`: set, no test; `failed`: the provider refused it, and the box is put back as it was). The CC holds the key sealed until it is sent (seconds), an hour at most. See each box's `keyResult` in `control_box_list`.",
  inputSchema: {
    type: 'object',
    properties: {
      service: {
        type: 'string',
        description: "The provider's name on the boxes, e.g. openrouter.",
      },
      value: { type: 'string', description: 'The key itself.' },
      boxIds: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 500,
        description: 'Box ids from control_box_list (optional: every linked box).',
      },
    },
    required: ['service', 'value'],
  },
  handler: (input, ctx) =>
    onCc('control_key_set', async () => {
      const k = checkKeyInput({ service: str(input.service), value: str(input.value) });
      if (!k.ok) return { ok: false, error: k.error };
      // boxIds left out: every box. Present, it must be a list (fails closed).
      if (input.boxIds !== undefined && !Array.isArray(input.boxIds)) {
        return { ok: false, error: 'boxIds must be a list of box ids from control_box_list.' };
      }
      const ids = Array.isArray(input.boxIds)
        ? input.boxIds.filter((v): v is string => isUuid(v)).map((v) => v.toLowerCase())
        : undefined;
      const queued: string[] = await queueControlKey(
        k.value.service,
        (boxId) => seal(k.value.value, controlKeyAad(boxId)).ciphertext.toString('base64'),
        by(ctx),
        ids,
      );
      if (ids !== undefined && queued.length === 0) {
        return {
          ok: false,
          error: 'No linked box has those ids: find them with control_box_list.',
        };
      }
      return {
        ok: true,
        output: { service: k.value.service, queued: queued.length, boxIds: queued },
      };
    }),
};

const control_agent_model_set: BuiltinToolDef = {
  slug: 'control_agent_model_set',
  policy: {
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    matrix: { none: "names no item: a model job on the Control Center's box rows" },
    clientSourced: CS.always('it changes the model of agents on every box it names'),
  },
  name: 'Set agent models on the fleet',
  description:
    "Set the model of agents the system ships (e.g. `coder`) on every linked box, or on the boxes `boxIds` names. The model field only: each box keeps the agent's provider and key, checks its own model policy, and answers ok with the model it had (`was`) or a reason (`agent`: no shipped agent with that slug; `route`: the change named its source provider and endpoint and the box's agent runs on another; `policy`: the box's policy blocks it; or a call code such as `unreachable`, not confirmed). Sent at once; changes join what waits for a box. Read the current models first with `control_fleet_matrix`; see each box's `writeResult` in `control_box_list`.",
  inputSchema: {
    type: 'object',
    properties: {
      changes: {
        type: 'array',
        minItems: 1,
        maxItems: 20,
        items: {
          type: 'object',
          properties: {
            slug: { type: 'string', description: 'A shipped agent, e.g. coder.' },
            model: { type: 'string', description: 'The model id, e.g. vendor/model-name.' },
            provider: {
              type: 'string',
              description:
                "Optional, with endpoint: the agent's provider where the model comes from (from the matrix). A box whose agent runs on another provider or endpoint refuses (route).",
            },
            endpoint: {
              type: 'string',
              description:
                "Optional, with provider: the agent's endpoint print from the matrix (12 hex, or empty for the provider's own).",
            },
          },
          required: ['slug', 'model'],
        },
        description: 'Each agent and its new model.',
      },
      boxIds: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 500,
        description: 'Box ids from control_box_list (optional: every linked box).',
      },
    },
    required: ['changes'],
  },
  handler: (input, ctx) =>
    onCc('control_agent_model_set', async () => {
      if (!Array.isArray(input.changes)) {
        return { ok: false, error: 'changes must be a list of { slug, model }.' };
      }
      const c = checkModelChanges(input.changes);
      if (!c.ok) return { ok: false, error: c.error };
      // boxIds left out: every box. Present, it must be a list (fails closed).
      if (input.boxIds !== undefined && !Array.isArray(input.boxIds)) {
        return { ok: false, error: 'boxIds must be a list of box ids from control_box_list.' };
      }
      const ids = Array.isArray(input.boxIds)
        ? input.boxIds.filter((v): v is string => isUuid(v)).map((v) => v.toLowerCase())
        : undefined;
      const queued = await queueControlWrites(c.value, by(ctx), ids);
      if (ids !== undefined && queued.length === 0) {
        return {
          ok: false,
          error: 'No linked box has those ids: find them with control_box_list.',
        };
      }
      return { ok: true, output: { changes: c.value, queued: queued.length, boxIds: queued } };
    }),
};

const control_fleet_settings_set: BuiltinToolDef = {
  slug: 'control_fleet_settings_set',
  policy: {
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    matrix: { none: "names no item: a write job on the Control Center's box rows" },
    clientSourced: CS.always(
      'it changes pools, the update notice, worker groups or worker models on every box it names',
    ),
  },
  name: 'Set pool entries, the update notice, worker groups or worker models on the fleet',
  description:
    "Queue changes for every linked box, or the boxes `boxIds` names: a model pool entry (`poolEntry`, added or its routes updated by pool and name), the update notice (`updateNotice`, on blocks every login on the box for up to an hour), a worker group (`workerGroup`, made or updated by slug), or the model of the default AI worker of a shipped kind (`workerModel`, e.g. worker summarizer with its provider and endpoint print; the worker the box runs for the kind; never embedding; provider and key stay). Each box runs its own check and answers ok with `was` (added, updated, on, off, or the model it had) or a reason (`pool`, `fit`, `members`, `worker`, `route`, `policy`, `model`, or a call code such as `unreachable`, not confirmed). Sent at once. For agent models use `control_agent_model_set`; see each box's `writeResult` in `control_box_list`.",
  inputSchema: {
    type: 'object',
    properties: {
      changes: {
        type: 'array',
        minItems: 1,
        maxItems: 20,
        items: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: ['poolEntry', 'updateNotice', 'workerGroup', 'workerModel'],
            },
            pool: { type: 'string', description: 'poolEntry: the pool id, e.g. agents.' },
            name: {
              type: 'string',
              description:
                'poolEntry: the model name, e.g. Claude Sonnet 5. workerGroup: its display name.',
            },
            vendor: { type: 'string', description: 'poolEntry: the maker, e.g. Anthropic.' },
            routes: {
              type: 'array',
              minItems: 1,
              maxItems: 8,
              items: {
                type: 'object',
                properties: {
                  provider: { type: 'string', description: 'e.g. openrouter' },
                  model: {
                    type: 'string',
                    description: "That provider's id, e.g. vendor/model-name.",
                  },
                },
                required: ['provider', 'model'],
              },
              description: 'poolEntry: one row per provider route.',
            },
            on: { type: 'boolean', description: 'updateNotice: show (true) or hide (false).' },
            slug: {
              type: 'string',
              description: 'workerGroup: the group slug, e.g. review-panel.',
            },
            members: {
              type: 'array',
              minItems: 1,
              maxItems: 10,
              items: { type: 'string' },
              description: 'workerGroup: enabled worker slugs on each box.',
            },
            enabled: { type: 'boolean', description: 'workerGroup: whether the panel is live.' },
            worker: {
              type: 'string',
              description: 'workerModel: the worker kind, e.g. summarizer (from the matrix).',
            },
            provider: {
              type: 'string',
              description:
                "workerModel: the worker's provider, e.g. openrouter (from the matrix). A box whose worker runs on another provider or endpoint refuses (route).",
            },
            endpoint: {
              type: 'string',
              description:
                "workerModel: the worker's endpoint print from the matrix (12 hex, or empty for the provider's own).",
            },
            model: {
              type: 'string',
              description: 'workerModel: the model id, e.g. vendor/model-name.',
            },
          },
          required: ['kind'],
        },
        description: 'Each change, by kind.',
      },
      boxIds: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 500,
        description: 'Box ids from control_box_list (optional: every linked box).',
      },
    },
    required: ['changes'],
  },
  handler: (input, ctx) =>
    onCc('control_fleet_settings_set', async () => {
      if (!Array.isArray(input.changes)) {
        return { ok: false, error: 'changes must be a list of { kind, ... }.' };
      }
      const c = checkSettingChanges(input.changes);
      if (!c.ok) return { ok: false, error: c.error };
      if (input.boxIds !== undefined && !Array.isArray(input.boxIds)) {
        return { ok: false, error: 'boxIds must be a list of box ids from control_box_list.' };
      }
      const ids = Array.isArray(input.boxIds)
        ? input.boxIds.filter((v): v is string => isUuid(v)).map((v) => v.toLowerCase())
        : undefined;
      const queued = await queueControlWrites(c.value, by(ctx), ids);
      if (ids !== undefined && queued.length === 0) {
        return {
          ok: false,
          error:
            'No box was queued: no linked box has those ids (control_box_list), or 40 changes already wait for it.',
        };
      }
      return { ok: true, output: { changes: c.value, queued: queued.length, boxIds: queued } };
    }),
};

const control_fleet_matrix: BuiltinToolDef = {
  slug: 'control_fleet_matrix',
  policy: { effect: 'read', spends: 'none', scope: { area: 'settings' } },
  name: 'Read the fleet matrix',
  description:
    "Per linked box, its last good facts: box status numbers (version, health, CPU, memory, disk, services, spend, queues, logins by role, and `usage`: `active`, `quiet` or `stale`), the company sign-in mode, each agent's role, provider, model and on or off (its slug only when the system ships it, e.g. `coder`, else null; `assigned`: a person's own assistant), each AI worker's kind, provider and model, workspace and app counts, and the last backup. `facts.at` is the box's time of the read; `factsReason` says why the last read failed (the old facts stay). Read every 5 minutes. Never a prompt, a key or user data. For one box pass `boxId`; for links, bans and key results use `control_box_list`.",
  inputSchema: {
    type: 'object',
    properties: {
      boxId: { type: 'string', description: 'One box id from control_box_list (optional).' },
    },
  },
  handler: (input) =>
    onCc('control_fleet_matrix', async () => {
      const id = str(input.boxId);
      if (id !== undefined && !isUuid(id)) {
        return { ok: false, error: 'boxId must be a box id from control_box_list.' };
      }
      return { ok: true, output: { boxes: await listControlMatrix(id?.toLowerCase()) } };
    }),
};

/** A key status box for an agent: every line without its print (the print
 *  is for a person matching a key with the provider's dashboard, on the
 *  Fleet screen: GET /api/fleet/keys). */
const noPrints = (b: FleetKeyBox) => ({
  ...b,
  keys: b.keys ? b.keys.map(({ print: _print, ...l }) => l) : null,
});

const KEY_STATE_TEXT =
  '`state` per line: `works` (the last test passed, after the key was set), `failed`, `stale` (set again since its last test), `not-tested`, `no-test` (the service has no test). `keysReason` when a box has no lines: `old-box` (a release behind), `scope` (the box refuses the CC), `no-facts`.';

const control_key_status: BuiltinToolDef = {
  slug: 'control_key_status',
  policy: { effect: 'read', spends: 'none', scope: { area: 'settings' } },
  name: 'Read key status on the fleet',
  description: `Per box, this box first (\`id: self\`), one line for each provider key it holds: the service, when it was set (\`setAt\`), its last test (\`test\`: ok and when) and ${KEY_STATE_TEXT} A linked box's lines are from its last facts read (\`at\`, every 5 minutes); \`lastSet\` is the last key set from here. Never a key, nor its print (the Fleet screen shows the print to a person). To test now use \`control_key_test\`; to set a key, \`control_key_set\`.`,
  inputSchema: { type: 'object', properties: {} },
  handler: (_input, ctx) =>
    onCc('control_key_status', async () => {
      const [self, rows] = await Promise.all([ownKeyLines(ctx.ownerId), listControlKeys()]);
      return {
        ok: true,
        output: { boxes: [selfKeyBox(self), ...rows.map(keptKeyBox)].map(noPrints) },
      };
    }),
};

const control_key_test: BuiltinToolDef = {
  slug: 'control_key_test',
  policy: {
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    matrix: { none: "names no item: a key test call on the Control Center's box rows" },
    clientSourced: CS.always('each box sends its provider keys to their providers to test them'),
  },
  name: 'Test the provider keys on the fleet',
  description: `Ask this box and every linked box (or the boxes \`boxIds\` names, \`self\` for this box) to test the provider keys they hold now, at no cost (each provider's model list). Waits up to 25 seconds; answers each box's fresh lines (as \`control_key_status\`, never a key nor its print) and \`tested\`: \`ok\`, or a reason (\`scope\`, \`bad-call\`: a box a release behind, \`unreachable\`, \`busy\`, \`pending\`: read \`control_key_status\` again a little later). A failed test changes nothing on a box.`,
  inputSchema: {
    type: 'object',
    properties: {
      boxIds: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 500,
        description:
          'Box ids from control_box_list, or self (optional: this box and every linked box).',
      },
    },
  },
  handler: (input, ctx) =>
    onCc('control_key_test', async () => {
      if (input.boxIds !== undefined && !Array.isArray(input.boxIds)) {
        return {
          ok: false,
          error: 'boxIds must be a list of box ids from control_box_list, or self.',
        };
      }
      const asked = Array.isArray(input.boxIds) ? input.boxIds : undefined;
      const withSelf = !asked || asked.includes('self');
      const linked = asked?.filter((v): v is string => isUuid(v)).map((v) => v.toLowerCase());
      const who = {
        loginId: actingLoginId(ctx.surface) ?? null,
        email: by(ctx),
        via: 'mcp' as const,
      };
      const [self, tests] = await Promise.all([
        withSelf ? ownKeyLines(ctx.ownerId, who) : null,
        linked && linked.length === 0 ? [] : askControlKeyTests(linked, by(ctx)),
      ]);
      const boxes = await keyTestBoxes(self, tests);
      return { ok: true, output: { boxes: boxes.map(noPrints) } };
    }),
};

const control_secwall: BuiltinToolDef = {
  slug: 'control_secwall',
  policy: { effect: 'read', spends: 'none', scope: { area: 'settings' } },
  name: 'Read what the boxes refused (Secwall)',
  description:
    "What the edge guard of each box refused at its front door, read now from the company's own secwall server. `boxes`: every box of this Control Center and every box secwall knows, each with `secwall` (null: secwall does not know this box, so it reports nothing): `mode` (`on` blocks, `watch` only notes), `listSize`, `lastReport`, `reporting` (false: silent for 15 minutes) and `requestsRefused` (today, last7Days, last30Days, by reason). `blocks`: the refused callers, newest first: box, time, address, reason (`list`: a known attacker, `attack`: an attack request, `ban`: shut out after attacks), the lists it was on, and the count. `address` null: not set up. An Admin sets it on the Fleet screen, Secwall, or with `api_key_set`: name `secwall`, kind `token`, the read key as value, and the server's https address as the one target. `problem`: `address` (no single https address), `key` (secwall refused the read key), `unreachable`, or `reply`.",
  inputSchema: {
    type: 'object',
    properties: {
      box: { type: 'string', description: "One box's blocks, by its `secwallName`." },
      address: { type: 'string', description: "One caller's blocks, by its IP address." },
      reason: { type: 'string', enum: [...SECWALL_REASONS] },
      hours: {
        type: 'number',
        description: `Blocks of the last this many hours (default 24, at most ${SECWALL_MAX_HOURS}).`,
      },
      limit: {
        type: 'number',
        description: `At most this many blocks (default 50, at most ${SECWALL_MAX_BLOCKS}).`,
      },
    },
  },
  handler: (input, ctx) =>
    onCc('control_secwall', async () => {
      const upTo = (v: unknown, max: number, or: number) =>
        typeof v === 'number' && v > 0 ? Math.min(v, max) : or;
      const { keyId: _keyId, ...read } = await readFleetSecwall(ctx.ownerId, {
        hours: upTo(input.hours, SECWALL_MAX_HOURS, 24),
        limit: upTo(input.limit, SECWALL_MAX_BLOCKS, 50),
        box: str(input.box),
        address: str(input.address),
        reason: str(input.reason),
      });
      // The path a caller asked for is a stranger's own text: a person sees it
      // on the Fleet screen, an agent does not get it.
      return {
        ok: true,
        output: { ...read, blocks: read.blocks.map(({ path: _path, ...b }) => b) },
      };
    }),
};

const control_default_model_get: BuiltinToolDef = {
  slug: 'control_default_model_get',
  policy: { effect: 'read', spends: 'none', scope: { area: 'settings' } },
  name: "Read the Control Center's Default Model",
  description:
    "The Control Center's Default Model: the model provider (e.g. `openrouter`) and the one of this memory core's keys the Fleet screen lists models with, the list every model picker there (agent models, pool entries) offers. Answers `provider`, `key` (id, name, label and the masked hint, never the key), `problem` (`key-missing`: the key was deleted, pick another) and `choices`, the chat providers this memory core holds keys for, each with its keys. Set it with `control_default_model_set`. For the models and their prices use `model_catalog`.",
  inputSchema: { type: 'object', properties: {} },
  handler: (_input, ctx) =>
    onCc('control_default_model_get', async () => ({
      ok: true,
      output: await readFleetDefaultModel(ctx.ownerId),
    })),
};

const control_default_model_set: BuiltinToolDef = {
  slug: 'control_default_model_set',
  policy: {
    idempotent: true, // sets the one value
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    matrix: { none: 'names no item: a memory core setting on the Control Center' },
    clientSourced: CS.always('it changes the model list every Fleet screen model picker offers'),
  },
  name: "Set the Control Center's Default Model",
  description:
    "Set the Control Center's Default Model: a chat model provider and one of this memory core's keys for it (ids from `control_default_model_get` `choices`). The Fleet screen then lists that provider's models with that key in every model picker. Changes no box. Pass `clear: true` to clear it. Answers the same as `control_default_model_get`.",
  inputSchema: {
    type: 'object',
    properties: {
      provider: { type: 'string', description: 'A chat model provider id, e.g. openrouter.' },
      keyId: { type: 'string', description: "The id of one of this memory core's keys for it." },
      clear: { type: 'boolean', description: 'true clears the Default Model.' },
    },
  },
  handler: (input, ctx) =>
    onCc('control_default_model_set', async () => {
      if (input.clear === true) {
        return { ok: true, output: await setFleetDefaultModel(ctx.ownerId, null) };
      }
      if (input.provider === undefined || input.keyId === undefined) {
        return { ok: false, error: 'Send provider and keyId, or clear: true.' };
      }
      return {
        ok: true,
        output: await setFleetDefaultModel(ctx.ownerId, {
          provider: input.provider,
          keyId: input.keyId,
        }),
      };
    }),
};

const control_broadcast: BuiltinToolDef = {
  slug: 'control_broadcast',
  policy: {
    effect: 'write',
    spends: 'none',
    scope: { area: 'settings' },
    peerRisky: true,
    matrix: { none: "names no item: a row of the Control Center's broadcasts" },
    // A draft or a list writes nothing: only a send waits.
    clientSourced: {
      kind: 'always',
      why: 'it sends a message to every person on the fleet',
      when: (input) => input.send === true,
    },
  },
  name: 'Draft a fleet broadcast',
  description:
    "Draft a message to every person on the fleet, or on the boxes `boxIds` names: it shows in the read-only Announcements chat on each box, with a push. Without `send` it stores nothing and answers the draft (the text checked, the boxes it would reach) and the recent broadcasts, each with one mark per box (`at` taken, else the last failure's `reason`, tried again each run). `send: true` sends it: a person's act, so an agent may send only `send: false`; ask the user to send it on the Fleet screen. With no `text`, it lists the broadcasts only.",
  inputSchema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        maxLength: 200,
        description: 'A short title, e.g. Maintenance tonight.',
      },
      text: {
        type: 'string',
        maxLength: 8000,
        description: 'The message every person reads, e.g. The boxes restart at 22:00 UTC.',
      },
      boxIds: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: 1000,
        description: 'Box ids from control_box_list. Left out: every linked box.',
      },
      send: {
        type: 'boolean',
        description: "true sends it (a person's act). Left out or false: a draft only.",
      },
    },
  },
  handler: (input, ctx) =>
    onCc('control_broadcast', async () => {
      if (input.boxIds !== undefined && !Array.isArray(input.boxIds)) {
        return { ok: false, error: 'boxIds must be a list of box ids from control_box_list.' };
      }
      const bad = Array.isArray(input.boxIds) ? input.boxIds.filter((v) => !isUuid(v)) : [];
      if (bad.length > 0) {
        const what = bad.length === 1 ? 'a value' : `${bad.length} values`;
        return {
          ok: false,
          error: `boxIds holds ${what} that is not a box id: take the ids from control_box_list, or leave boxIds out for every linked box.`,
        };
      }
      const ids = Array.isArray(input.boxIds)
        ? (input.boxIds as string[]).map((v) => v.toLowerCase())
        : undefined;
      const broadcasts = await listControlBroadcasts(20);
      if (input.text === undefined) return { ok: true, output: { broadcasts } };
      const c = checkBroadcast({ title: input.title, body: input.text });
      if (!c.ok) return { ok: false, error: c.error };
      if (input.send !== true) {
        const boxes = await broadcastTargets(ids);
        if (boxes.length === 0) {
          return {
            ok: false,
            error:
              'No linked box has those ids: take them from control_box_list, or leave boxIds out.',
          };
        }
        return { ok: true, output: { draft: { ...c.value, boxes }, sent: false, broadcasts } };
      }
      const made = await makeControlBroadcast(c.value, await senderOf(ctx), ids);
      if (!made.ok) return { ok: false, error: made.error };
      return { ok: true, output: { broadcast: made.value, sent: true } };
    }),
};

export const CONTROL_TOOLS: readonly BuiltinToolDef[] = [
  control_public_key,
  control_box_list,
  control_fleet_matrix,
  control_box_add,
  control_box_remove,
  control_ban,
  control_ban_list,
  control_ban_lift,
  control_key_set,
  control_key_status,
  control_key_test,
  control_agent_model_set,
  control_fleet_settings_set,
  control_broadcast,
  control_tool_list,
  control_tool_call,
  control_default_model_get,
  control_default_model_set,
  control_secwall,
];
