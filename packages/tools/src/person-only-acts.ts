/**
 * The one rule (owner, 2026-11-07): an agent may tighten a gate, never loosen
 * one.
 *
 * An agent is any MCP client (stdio, OAuth, API key, peer), an Admin's and the
 * anchor owner's too, and any in-brain turn. A person acts in the app, on a
 * Telegram card (an approved held call) or in the dev tool console.
 *
 * A gate is a check that makes a PERSON look at what an agent does: an
 * approval, a confirm flag, an attest, a publish or confirm step. It is not a
 * rights rule: the Write switch, item rights and public links are not gates
 * here, and whatever a person can do by right their agent can do too.
 *
 * Each row is one act. A row with no `param` is a whole tool that is on no agent
 * surface: no such builtin exists, and no authored tool may take its name. A
 * row with a `param` names the one value an agent may send, if any: personOnlyRefusal,
 * the one check, which dispatchTool asks on every call of a builtin, refuses any
 * other value.
 *
 * An agent's call with such a value is refused when it reaches dispatch. An
 * in-brain turn's call that first waits in Pending (a confirm-gated tool, a turn
 * that read a client's text) reaches dispatch only when a person approves it:
 * that approval is the person's act. The confirm flag and the tool-grant parks
 * are something else: they hold in-brain agents only, and an MCP client acts at
 * once (owner, 2026-11-07).
 *
 * Not gates, by the owner's word: app_publish, page_commit, table_commit and
 * recall_map_delete's confirm follow the member's rights. app_publish's
 * confirm_other_author (owner, 2026-11-30) is no gate either: it says whose
 * draft goes live, and a person may publish another's draft by hand. One draft
 * app_publish leaves to a person: code adopted from another box (owner,
 * 2026-12-23; holdsAdoptedCode in builtins-apps.ts, a state of the app and not a
 * param, so no row here). A NEW item (made,
 * uploaded, copied or exported into a folder) asks no visibility confirm: it
 * takes its folder's sharing, for every caller (owner's word, 2026-11-12);
 * its tools keep the `confirm` param, ignored, for older callers. A move of
 * an existing item still asks. With
 * toolsmithRequireApproval off the owner trusts agents to make tools, so an
 * agent may delete a tool and make it again with no gate. In a group another
 * workspace holds, an in-brain agent's change to it waits (heldGroupDoor, which
 * asks isPersonCall and the MCP entry), and a tool made again joins a group only
 * through that door: its name left the list.
 *
 * person-only-acts.test.ts (packages/mcp-core) holds base's rows whole, over
 * the real SDK, and sweeps every tool for a param that looks like a gate. An
 * edition's rows (person-only-acts.edition.ts) are held by its own test.
 */
import type { ToolCaller } from './gate-callers';
import { EDITION_PERSON_ONLY_ACTS } from './person-only-acts.edition';

export type PersonOnlyAct = Readonly<{
  /** The tool. */
  tool: string;
  /** The param that makes it a person's act. None: the whole tool. */
  param?: string;
  /** The one value of `param` an agent may send: the one that tightens. Any
   *  other value is a person's. None: an agent never sends the param. */
  agentValue?: boolean;
  /** Why it is a person's. */
  why: string;
  /** Where a person does it, for the refusal. */
  where: string;
}>;

const SETTINGS_TOOLS = 'in Settings > Tools, on the tool';
const RECALL_EDITOR = 'in the Recall editor';

/** Base's rows. */
export const BASE_PERSON_ONLY_ACTS: readonly PersonOnlyAct[] = [
  {
    // No tool: POST /api/workspaces/:id/users on the System workspace, a
    // person's session. workspace_user_set refuses System (reason
    // 'system'); the name is held so no tool may take it.
    tool: 'system_user_add',
    why: "a System user holds the memory core's models, assistants and connectors",
    where: 'on the System workspace screen, by a System user',
  },
  {
    tool: 'pending_approve',
    why: 'an agent would approve its own held call',
    where: 'on the Pending screen or the Telegram card',
  },
  {
    tool: 'api_tool_update',
    param: 'requires_confirm',
    agentValue: true,
    why: "it clears a tool's confirm gate",
    where: SETTINGS_TOOLS,
  },
  {
    tool: 'api_tool_update',
    param: 'enabled',
    agentValue: false,
    why: 'it turns back on a tool someone turned off',
    where: SETTINGS_TOOLS,
  },
  {
    tool: 'api_tool_update',
    param: 'external_access',
    agentValue: false,
    why: 'it opens the tool to shared apps on a read-only attest',
    where: SETTINGS_TOOLS,
  },
  {
    // As api_tool_update's `enabled`: an agent turns a link off, never on.
    tool: 'peer_update',
    param: 'enabled',
    agentValue: false,
    why: 'it turns back on a linked memory core someone turned off',
    where: 'in Settings > Linked memory cores, on the link',
  },
  {
    // Owner, 2026-12-23. No agent value: an agent leaves it out, and shows
    // the script the first answer holds.
    tool: 'app_adopt_update',
    param: 'schema_hash',
    why: "it runs another box's database script on the app's live data",
    where: "in the app's Info panel, with Get the new version",
  },
  {
    tool: 'recall_prompt_confirm',
    why: 'a confirmed prompt tells every agent what to do',
    where: RECALL_EDITOR,
  },
  {
    tool: 'recall_map_publish',
    why: "a new map's first appearance to every agent",
    where: RECALL_EDITOR,
  },
  {
    // Owner's rule, 2026-12-17. No tool: PATCH /api/peers/:id `recallMap`.
    tool: 'shared_map_accept',
    why: "another box's map then guides every agent here",
    where: 'on the shared Recall screen, by an Admin user',
  },
  {
    // Owner's choice, 2026-12-28. No tool: PATCH /api/peers/:id `revealSecrets`.
    tool: 'peer_reveal_secrets',
    why: 'the people of another box can then read the values of shared secrets',
    where: 'in Settings > Peers, by an Admin user',
  },
  {
    tool: 'recall_revision_restore',
    why: 'a person looks at the text a restore puts live, as at a published map or a confirmed prompt',
    where: RECALL_EDITOR,
  },
];

/** The list: base's rows, then the edition's (person-only-acts.edition.ts,
 *  none in base). An edition only adds rows, so it only tightens. */
export const PERSON_ONLY_ACTS: readonly PersonOnlyAct[] = [
  ...BASE_PERSON_ONLY_ACTS,
  ...EDITION_PERSON_ONLY_ACTS,
];

/** Whether `slug` is a whole tool on the list: a person's act, no tool's. */
export function isPersonOnlyTool(slug: string): boolean {
  return PERSON_ONLY_ACTS.some((a) => a.tool === slug && a.param === undefined);
}

/**
 * Whether a call is a person's, by its caller alone: the dev tool console, or a
 * held call a person approved on the Pending screen or a Telegram card. Every
 * other entry is an agent's or a process's.
 */
export function isPersonCall(ctx: { caller?: ToolCaller }) {
  return ctx.caller?.entry === 'owner-web' || ctx.caller?.entry === 'pending';
}

/**
 * The one check: the refusal of a param sent with any value but the one an agent
 * may send, or null. A param left out is no act.
 */
export function personOnlyRefusal(
  slug: string,
  input: Record<string, unknown>,
  ctx: { caller?: ToolCaller },
): string | null {
  const act = PERSON_ONLY_ACTS.find(
    (a) =>
      a.tool === slug &&
      a.param !== undefined &&
      input[a.param] !== undefined &&
      input[a.param] !== a.agentValue,
  );
  if (!act || isPersonCall(ctx)) return null;
  const rule =
    act.agentValue === undefined
      ? `never sends ${act.param}: it is`
      : `may send ${act.param} only as ${String(act.agentValue)}. Any other value is`;
  return `On ${slug} an agent ${rule} a person's act, not an agent's: ${act.why}. An agent may tighten a gate, never loosen one. Leave ${act.param} out of this call and ask the user to do it ${act.where}.`;
}
