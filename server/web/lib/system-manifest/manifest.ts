/**
 * The system manifest — the single declarative source of truth for the DEFAULT
 * agent / skill / tool / worker graph a provisioned Mantle ships with.
 *
 * Why this exists: the definitions and the LINKS between them were scattered
 * across the CLI seed scripts (each with its own imperative wiring + hardcoded
 * slugs), duplicated in onboarding + the sanity checks, and drifted silently
 * (broken links degrade with no error). This module centralises the structure
 * so a CI drift-test (manifest.test.ts) can fail the build on a dangling/typo'd
 * slug, and a live checker (integrity.ts) can diff the real DB rows against it.
 *
 * This is the AUTHORITATIVE source: it carries the link structure (slugs, roles,
 * tool/skill lists, delegation, assist surfaces, models, params), and the
 * instruction/prompt BODIES live in ./prompts.ts (referenced by slug). Onboarding
 * (fresh brains), the boot reconcile (existing brains on upgrade), the CLI
 * `pnpm seed:*` scripts, and the /settings/config checker all derive from here —
 * see ./CLAUDE.md for the change/propagation contract. The one deliberate overlay
 * is the persona PROMPT (generated from the persona bank in onboarding); the
 * persona's structure (model/params/memoryConfig/tool groups) lives here.
 *
 * Server-only (imports @mantle/tools). Consumers are all server-side: the
 * integrity + config checkers, onboarding, reconcile, the /debug/integrity and
 * /settings/config routes, and the validator test.
 *
 * NB: the named operator personas `telegram-default` (Saskia) and `apostle-paul`
 * are NOT manifest slugs — they're operator-owned and must never be seeded or
 * clobbered by anything derived from here.
 */

import { feature } from '@mantle/config';
import {
  BUILTIN_TOOLS,
  controlTools,
  editionTools,
  PAGE_TOOL_SLUGS,
  APP_TOOL_SLUGS,
  CODE_TOOL_SLUGS,
  TABLE_TOOL_SLUGS,
  CONTACT_AUTO_GRANT_SLUGS,
  JOURNAL_AUTO_GRANT_SLUGS,
  FORMULA_AUTO_GRANT_SLUGS,
  CALCULATE_TOOL_SLUGS,
  DIAGRAM_TOOL_SLUGS,
  CIRCUIT_TOOL_SLUGS,
  PRESENT_READ_SLUGS,
  LOCATION_TOOL_SLUGS,
  PROFILE_TOOL_SLUGS,
  TOOLSMITH_TOOL_SLUGS,
  WORKSPACE_DELEGATE_SLUGS as TOOLS_WORKSPACE_DELEGATE_SLUGS,
  type HttpHandler,
} from '@mantle/tools';
import type { AiWorkerKind, AiWorkerParams, AgentMemoryConfig } from '@mantle/db';
import { HEARTBEAT_TOOL_SPECS } from '@mantle/runtime/heartbeats/specs';
import {
  DEFAULT_WORKER_SLUG,
  WORKER_MODEL_INHERIT,
  WORKER_SYSTEM_PROMPT,
  WORKER_TOOL_GROUP_SLUGS,
} from '@mantle/runs';
import { SKILL_INSTRUCTIONS, AGENT_PROMPTS, RECALL_PROMPTS } from './prompts';
import { EDITION_MANIFEST } from './edition';
import { loadEditionPack } from './pack';

// ── Types ────────────────────────────────────────────────────────────────────

export type ManifestSkill = {
  slug: string;
  name: string;
  description: string;
  /** Seed value for `skills.default_state` — the template the heartbeat form
   *  pre-fills its "Initial state" box from when an operator binds this skill.
   *  A heartbeat's `state` is its running memory between fires; this declares
   *  the SHAPE so the first fire starts from something rather than `{}`.
   *
   *  Only meaningful for task-shaped skills (a heartbeat's job). Behaviour
   *  packs like `tool_grounding` have no state and omit it.
   *
   *  Converged on reconcile when declared, like the instructions body. Omitted
   *  means "the manifest has no opinion", so an existing value is left alone
   *  rather than wiped — which also means the manifest cannot REMOVE a
   *  default_state, only set one. */
  defaultState?: Record<string, unknown>;
  /** The skill body rendered into the system prompt (verbatim, from ./prompts).
   *  Skills are PURE TEACHING — they carry no tools (the skills.tool_slugs column
   *  was dropped in P4; capability lives on agents + tool groups). */
  instructions: string;
};

export type ManifestToolGroup = {
  slug: string;
  name: string;
  description: string;
  /** Builtin tool slugs this group confers when granted to an agent. */
  toolSlugs: string[];
};

/** A templated HTTP API tool shipped with a provisioned Mantle and seeded at
 *  install — the SAME shape the Toolsmith agent authors at runtime, but baked
 *  into the manifest so common integrations (geocoding) work out of the box
 *  once the user adds the service key. The `handler` references the key via a
 *  `{{secret:service/label}}` vault ref, so no plaintext lives here. Seeded by
 *  applyManifest → seedManifestHttpTools (upsert by owner+slug). */
export type ManifestHttpTool = {
  slug: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: HttpHandler;
  /** Pause for operator approval on each call. Read-only lookups: false. */
  requiresConfirm?: boolean;
};

export type ManifestAgent = {
  slug: string;
  name: string;
  description: string;
  role: 'responder' | 'custom' | 'worker';
  model: string;
  /** Env var that overrides `model` at seed time (e.g. 'PAGES_MODEL'). */
  envModelVar?: string;
  /** The onboarding persona ('assistant'); its prompt comes from the persona
   *  bank + the personality step, not this manifest. */
  isPersona?: boolean;
  /** Verbatim system prompt (from ./prompts) — specialists only; the persona
   *  carries none (its prompt is built from the persona bank). */
  systemPrompt?: string;
  /** SHA-256 (hex) of every EARLIER shipped default of `systemPrompt` (the
   *  evaluated string, UTF-8). The boot reconcile replaces a live prompt with
   *  the current default only when it hashes to one of these: the operator
   *  never edited it. An edited prompt hashes to none of them and is kept
   *  (prompts are operator-owned; see CLAUDE.md). Every specialist lists all
   *  of its earlier defaults, so an untouched old
   *  prompt follows the product on every box. Add the old default's hash here
   *  in the change that rewrites a prompt. */
  retiredPromptSha256?: readonly string[];
  /** Skills that SHOULD be attached to this agent. */
  skillSlugs: string[];
  /** Tool groups granted to this agent (named bundles). P6: the SOLE grant
   *  mechanism — the agent's effective tool set is exactly the union of these
   *  groups' tools (resolved + capped at runtime). Omitted ⇒ none.
   *  See docs/tools-and-skills.md. */
  toolGroupSlugs?: string[];
  /** Does the persona delegate TO this agent (invoke_agent allowlist)? */
  isDelegate?: boolean;
  /** `tool_loading` is an owner switch (OWNER_PARAM_KEYS): set here, it is
   *  the value a brain gets where it stores none; an owner's own value wins. */
  params: { temperature: number; max_tokens?: number; tool_loading?: 'full' | 'deferred' | 'map' };
  /** Persisted verbatim to agents.memory_config. Carries the persona's context
   *  budgets (history/digest/fact limits, inject_journal) and a specialist's
   *  `max_iterations`; `delegate_to` lets a SPECIALIST delegate to another
   *  specialist (wireDelegation only wires the persona) — e.g. Appsmith →
   *  toolsmith for data-tool authoring. */
  memoryConfig?: AgentMemoryConfig;
  priority: number;
};

export type ManifestWorker = {
  kind: AiWorkerKind;
  name: string;
  /** Required for a healthy brain (the always-on indexing pipeline) vs optional
   *  (media — present only when provisioned). */
  required: boolean;
  /** Default route on the one-OpenRouter-key baseline. */
  provider: string;
  /** Canonical model on the default route. */
  model: string;
  /** Default-route params (e.g. extractor {extract_facts}, tts {voice,format}). */
  params?: AiWorkerParams;
  /** When the user has a key for this service, prefer the alt route instead of
   *  the default (voice upgrades to a dedicated xAI route). */
  altKeyService?: string;
  altProvider?: string;
  altModel?: string;
  altParams?: AiWorkerParams;
  /** Seed the row switched OFF (default true = on). For a worker that is an
   *  experiment the owner must opt into — it exists in Settings, ready to
   *  flip, but spends nothing until then. An upgrade never turns it on. */
  enabled?: boolean;
};

/** A heartbeat the product ships: a scheduled, self-directed agent turn.
 *
 *  Unlike every other manifest section this one is **create-only**. A heartbeat
 *  is the only manifest item that SPENDS on a timer, and its row carries
 *  operator decisions (paused? rescheduled? muted at night?) plus live runtime
 *  state (`next_fire_at`, `fire_count`). Converging it on every boot reconcile
 *  would silently un-pause a heartbeat the owner switched off, and re-arming
 *  `next_fire_at` each boot would mean a box that redeploys weekly never fires
 *  at all. So: seed it if absent, then never touch it again except to re-point
 *  a `skill_slug` the manifest renamed. See seedManifestHeartbeats. */
export type ManifestHeartbeat = {
  slug: string;
  name: string;
  description: string;
  /** The skill body the fire loop composes for this turn. Loaded BY SLUG from
   *  the skills table at fire time (fire.ts), so it does NOT need to be
   *  attached to the agent — and should not be, or it would ride along on
   *  every ordinary turn too. Must name a MANIFEST_SKILLS slug. */
  skillSlug: string;
  /** Tool group the answering agent needs for this heartbeat to do its job.
   *  Checked by the integrity probe: a heartbeat whose agent lacks the group
   *  fires and then fails on the first tool call. */
  requiresToolGroup: string;
  scheduleKind: 'interval';
  /** Minutes between fires, plus the jitter that stops a fleet of brains all
   *  firing on the same second. */
  everyMinutes: number;
  jitterMinutes: number;
  minIdleMinutes: number;
  quietHours: { from: string; to: string };
  cooldownMinutes: number;
};

// ── Derived tool lists (match the seed scripts exactly) ──────────────────────

/** Page authoring set for the `pages` group: every page tool except the
 *  whole-page delete + live-overwrite (those ride the `page-admin` group) and
 *  the sharing toggles (which ride the standalone `page-share` group so the
 *  persona can share without holding the authoring toolkit). Block-level deletes
 *  (page_block_delete) stay — they're routine authoring. No overlap between the
 *  `pages`, `page-admin`, and `page-share` groups. */
const PAGE_AUTHORING_TOOL_SLUGS = PAGE_TOOL_SLUGS.filter(
  (s) => !['page_delete', 'page_update', 'page_share', 'page_unshare'].includes(s),
);
/** Table authoring set: every table tool except the whole-table delete (that
 *  rides `table-admin`). Row/column deletes stay — they're routine grid editing. */
const TABLE_AUTHORING_TOOL_SLUGS = TABLE_TOOL_SLUGS.filter((s) => s !== 'table_delete');
/** The app tools that change what is live or destroy history: whole-app
 *  delete, publish, and the snapshot restore and delete. They ride the
 *  `app-admin` group (the Appsmith specialist only). */
const APP_ADMIN_TOOL_SLUGS = [
  'app_delete',
  'app_publish',
  'app_snapshot_restore',
  'app_snapshot_delete',
];
/** App authoring set for the `apps` group: every other app tool (taking and
 *  listing snapshots included), and the code tools that view, search and
 *  edit an app's draft source in place (code/tools.ts; their only target
 *  today is an app). No overlap between `apps` and `app-admin`. */
const APP_AUTHORING_TOOL_SLUGS = [
  ...APP_TOOL_SLUGS.filter((s) => !APP_ADMIN_TOOL_SLUGS.includes(s)),
  ...CODE_TOOL_SLUGS,
];

// ── Recall maps ──────────────────────────────────────────────────────────────

/**
 * A Recall map every brain ships with: one published map whose entry card
 * leads to one confirmed prompt, so `recall_match` finds it when an agent
 * starts the task (docs/recall.md). Seeded once per brain by `key`
 * (seedManifestRecallMaps, recorded in `recallMapsSeeded`): a map the owner
 * edits or deletes later stays as the owner left it. A change to the words
 * reaches fresh brains only.
 */
export type ManifestRecallMap = {
  key: string;
  title: string;
  enterWhen: string;
  /** The entry card's body: what the map is for, in one line. */
  entryBody: string;
  prompt: { title: string; useWhen: string; bodyMd: string };
};

const SHIPPED_RECALL_MAPS: readonly ManifestRecallMap[] = [
  {
    key: 'file-databases',
    title: 'Read data from files',
    enterWhen:
      'Building an app, a tool or a report that reads data from uploaded files: sheets, plans, drawings, CAD or PDFs.',
    entryBody:
      "How to read a file's data from its file database with file_sql, before any vision call.",
    prompt: RECALL_PROMPTS.file_databases,
  },
  // The edition's entries (edition.ts, docs/editions.md): none in base.
  ...EDITION_MANIFEST.recallMaps,
];

// ── Skills ───────────────────────────────────────────────────────────────────

const SHIPPED_SKILLS: readonly ManifestSkill[] = [
  {
    slug: 'tool_grounding',
    name: 'Tool grounding',
    description: 'Search/verify before answering — never answer from memory alone.',
    instructions: SKILL_INSTRUCTIONS['tool_grounding']!,
  },
  {
    slug: 'brain_health_check',
    name: 'Memory core health check',
    description:
      'The weekly self-check: capacity against the split policy plus a retrieval-quality eval, reported ONLY when something needs attention.',
    instructions: SKILL_INSTRUCTIONS['brain_health_check']!,
    // The skill's own state contract (see its instructions): last_run_at is
    // absent until the first fire writes one, so only the status seeds.
    defaultState: { last_status: 'green' },
  },
  {
    slug: 'formula_use',
    name: 'Formula use',
    description:
      'Find a stored calculation model, collect its inputs by unit, and report the number WITH its derivation.',
    instructions: SKILL_INSTRUCTIONS['formula_use']!,
  },
  {
    slug: 'formula_authoring',
    name: 'Formula authoring',
    description:
      'How to transcribe a calculation out of a standard: the spec shape, the transcription ethic, and the checks that make it done.',
    instructions: SKILL_INSTRUCTIONS['formula_authoring']!,
  },
  {
    slug: 'specialist_routing',
    name: 'Specialist routing',
    description:
      'When to do page/table work directly vs delegate to a specialist, and how to pack a delegation prompt the child can act on.',
    instructions: SKILL_INSTRUCTIONS['specialist_routing']!,
  },
  {
    slug: 'voice_reply',
    name: 'Voice reply',
    description: 'How to write replies that will be spoken aloud (TTS).',
    instructions: SKILL_INSTRUCTIONS['voice_reply']!,
  },
  {
    slug: 'page_editing',
    name: 'Page editing',
    description:
      'Safe, scalable page authoring/editing; preserve words verbatim, prefer block tools.',
    instructions: SKILL_INSTRUCTIONS['page_editing']!,
  },
  {
    slug: 'visual_answers',
    name: 'Visual answers',
    description:
      'Show the picture when the answer is visual — extracted document images, in chat and in pages.',
    instructions: SKILL_INSTRUCTIONS['visual_answers']!,
  },
  {
    slug: 'chat_writing',
    name: 'Chat writing',
    description:
      'Standard Markdown for conversational replies — portable to web, mobile, and voice; no rich page dialect.',
    instructions: SKILL_INSTRUCTIONS['chat_writing']!,
  },
  {
    slug: 'rich_writing',
    name: 'Rich writing',
    description:
      'The rich Mantle dialect (callouts, asides, columns, KaTeX) for authoring PAGE documents — the Pages specialist.',
    instructions: SKILL_INSTRUCTIONS['rich_writing']!,
  },
  {
    slug: 'writing_style',
    name: 'Writing style',
    description: 'House style for all user-facing prose.',
    instructions: SKILL_INSTRUCTIONS['writing_style']!,
  },
  {
    slug: 'table_authoring',
    name: 'Table authoring',
    description: 'Build typed grids: columns, totals, formulas, views; edit by stable row/col id.',
    instructions: SKILL_INSTRUCTIONS['table_authoring']!,
  },
  {
    slug: 'spreadsheet_authoring',
    name: 'Spreadsheet authoring',
    description:
      'Build a formatted .xlsx as a deliverable: sheet vs table, typed columns, totals, the house style.',
    instructions: SKILL_INSTRUCTIONS['spreadsheet_authoring']!,
  },
  {
    slug: 'app_authoring',
    name: 'App authoring',
    description:
      'The mini-app sandbox contract: allowed imports, the host bridge, sqlite, draft→build→publish.',
    instructions: SKILL_INSTRUCTIONS['app_authoring']!,
  },
  {
    slug: 'diagram_design',
    name: 'Diagram design',
    description:
      'Draw presentation-grade SVG diagrams + charts into pages: the spec-block contract, the medium rules, and the diagram_types / diagram_guide workflow.',
    instructions: SKILL_INSTRUCTIONS['diagram_design']!,
  },
  {
    slug: 'canvas_authoring',
    name: 'Canvas authoring',
    description:
      'Write Present canvases (HTML that runs in a locked frame): the head contract, the library set, theme and fonts, decks, the diagram templates, and the write, look, fix loop.',
    instructions: SKILL_INSTRUCTIONS['canvas_authoring']!,
  },
  {
    slug: 'mantle-ops',
    name: 'Mantle ops',
    description: 'How Mantle works + the operating workflow (for the coder agent).',
    instructions: SKILL_INSTRUCTIONS['mantle-ops']!,
  },
  {
    slug: 'sandbox-work',
    name: 'Sandbox work',
    description:
      'When and how to use CLI sandboxes: the terminal/sandbox trust boundary, /files persistence, exec vs toolbelt, egress tiers, publishing and export (for the coder agent).',
    instructions: SKILL_INSTRUCTIONS['sandbox-work']!,
  },
  {
    slug: 'gap_questions',
    name: 'Gap questions',
    description:
      'The gap loop: ask an open journal question when it fits the conversation, log a gap when knowledge is missing, and file every answer with journal_resolve_gap.',
    instructions: SKILL_INSTRUCTIONS['gap_questions']!,
  },
  {
    slug: 'location_awareness',
    name: 'Location awareness',
    description:
      'Use the device location: resolve/cache addresses, find nearby places, reason about distance + timing.',
    instructions: SKILL_INSTRUCTIONS['location_awareness']!,
  },
  {
    slug: 'navigation',
    name: 'Navigation',
    description:
      'Find a route to a place, plot it on an inline map, and give a short driving/walking overview (not live turn-by-turn).',
    instructions: SKILL_INSTRUCTIONS['navigation']!,
  },
  {
    slug: 'integrations',
    name: 'Integrations',
    description:
      'Recognise "add/connect an API or service" requests and delegate them to the Toolsmith specialist to build, test, and grant.',
    instructions: SKILL_INSTRUCTIONS['integrations']!,
  },
  // The edition's entries (edition.ts, docs/editions.md): none in base.
  ...EDITION_MANIFEST.skills,
];

// ── Seeded HTTP API tools ────────────────────────────────────────────────────
//
// Shipped, ready-to-use HTTP tools (the install-seed counterpart to the
// Toolsmith authoring loop). They reference the key as a vault ref, so they sit
// dormant until the user adds the matching key under Settings → API keys
// (service 'mapbox', label 'default'); dispatch + the Toolsmith warning surface
// a clear "add it" message until then. Adding the next provider (LocationIQ) is
// a new entry here OR a live Toolsmith authoring run — no new architecture.
//
// Mapbox Geocoding v5: reverse turns coordinates into an address; the forward
// endpoint with a `proximity` bias answers "what <thing> is near me" (the
// coffee-place example). Both read-only ⇒ requiresConfirm omitted (false).

export const MAPBOX_KEY_REF = '{{secret:mapbox/default}}';

/** Base's own HTTP tools: the base `location` group holds these, and only
 *  these. */
const BASE_HTTP_TOOLS: readonly ManifestHttpTool[] = [
  {
    slug: 'mapbox_reverse_geocode',
    name: 'Reverse geocode (Mapbox)',
    description:
      "Turn coordinates into a human-readable address via Mapbox. Input is `longitude` then `latitude` (decimal degrees). Returns Mapbox `features` (the first `place_name` is the best address). Use when you have coordinates (e.g. the device's Current location) and need the address — but check location_nearby first to reuse a saved place, and save the result with location_save afterwards. Requires a Mapbox key (Settings → Provider keys, service 'mapbox').",
    inputSchema: {
      type: 'object',
      properties: {
        longitude: { type: 'number', description: 'decimal degrees, −180..180' },
        latitude: { type: 'number', description: 'decimal degrees, −90..90' },
      },
      required: ['longitude', 'latitude'],
    },
    handler: {
      kind: 'http',
      method: 'GET',
      url: 'https://api.mapbox.com/geocoding/v5/mapbox.places/{longitude},{latitude}.json',
      query: { access_token: MAPBOX_KEY_REF, limit: '1' },
    },
  },
  {
    slug: 'mapbox_search',
    name: 'Search places (Mapbox)',
    description:
      "Find places matching a text query (e.g. 'coffee', 'pharmacy', 'Truth Coffee') near a point, via Mapbox forward geocoding with a proximity bias. Pass `query` plus the `longitude`/`latitude` to bias around (usually the device's Current location). Returns Mapbox `features` with each match's `place_name` and `center` ([lon, lat]) — feed those coordinates to location_distance to tell the user how far each is. Requires a Mapbox key (Settings → Provider keys, service 'mapbox').",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'free-text place/category to search for' },
        longitude: { type: 'number', description: 'proximity-bias longitude' },
        latitude: { type: 'number', description: 'proximity-bias latitude' },
        limit: { type: 'integer', minimum: 1, maximum: 10, description: 'max results (default 5)' },
      },
      required: ['query', 'longitude', 'latitude'],
    },
    handler: {
      kind: 'http',
      method: 'GET',
      url: 'https://api.mapbox.com/geocoding/v5/mapbox.places/{query}.json',
      query: {
        access_token: MAPBOX_KEY_REF,
        proximity: '{longitude},{latitude}',
        limit: '{limit}',
      },
    },
  },
  {
    slug: 'mapbox_directions',
    name: 'Find a route (Mapbox)',
    description:
      "Find a route between two points via Mapbox Directions. Pass `profile` ('driving' or 'walking'), then the origin `from_longitude`/`from_latitude` and destination `to_longitude`/`to_latitude` (decimal degrees; usually the device's Current location → a place from mapbox_search). Returns `routes[0]` with `distance` (metres), `duration` (seconds), `geometry` (an ENCODED POLYLINE, precision 5 — feed it straight to route_map to plot the path), and `legs[].steps[].maneuver.instruction` (turn cues for a short human overview — NOT live turn-by-turn). Read-only; requires a Mapbox key (Settings → Provider keys, service 'mapbox').",
    inputSchema: {
      type: 'object',
      properties: {
        profile: {
          type: 'string',
          enum: ['driving', 'walking'],
          description: "routing profile: 'driving' (default) or 'walking'",
        },
        from_longitude: { type: 'number', description: 'origin longitude, −180..180' },
        from_latitude: { type: 'number', description: 'origin latitude, −90..90' },
        to_longitude: { type: 'number', description: 'destination longitude, −180..180' },
        to_latitude: { type: 'number', description: 'destination latitude, −90..90' },
      },
      required: ['profile', 'from_longitude', 'from_latitude', 'to_longitude', 'to_latitude'],
    },
    handler: {
      kind: 'http',
      method: 'GET',
      // Numbers + the literal `,`/`;` separators stay intact through path
      // templating (numbers URL-encode to themselves); `profile` is a bare word.
      url: 'https://api.mapbox.com/directions/v5/mapbox/{profile}/{from_longitude},{from_latitude};{to_longitude},{to_latitude}',
      query: {
        access_token: MAPBOX_KEY_REF,
        // polyline (precision 5) so the geometry drops straight into the Static
        // Images `path` overlay; simplified keeps it under the static-URL cap.
        geometries: 'polyline',
        overview: 'simplified',
        steps: 'true',
        alternatives: 'false',
      },
    },
  },
];

const SHIPPED_HTTP_TOOLS: readonly ManifestHttpTool[] = [
  ...BASE_HTTP_TOOLS,
  // The edition's entries (edition.ts, docs/editions.md): none in base. A
  // tool group of the edition holds them, never a base group.
  ...EDITION_MANIFEST.httpTools,
];

// ── Tool groups ──────────────────────────────────────────────────────────────
//
// Named, capability-only bundles (docs/tools-and-skills.md). P6: these are the
// SOLE grant mechanism — every MANIFEST_AGENTS entry is authored as a list of
// these slugs, and an agent's effective tool set is exactly the union of its
// groups' tools. The drift-test validates every slug here against
// KNOWN_TOOL_SLUGS and that every grantable builtin lives in ≥1 group.
//
// Destructive ops live in dedicated `*-admin` groups (`page-admin`,
// `table-admin`, `contacts-admin`, `journal-admin`) so they're granted only by
// deliberate group membership, never as a side effect of an authoring grant.
// The `pages`/`tables` groups carry the AUTHORING subsets only.

/**
 * Tool groups and builtin tools the manifest USED to ship and no longer does.
 * Removals are otherwise add-only (the rows live on), so the boot reconcile
 * DISABLES these rows: a stale builtin row would still be offered to any
 * agent granted it, and its handler is gone (the call would only fail). Kept
 * disabled, not deleted, so an operator can see what went and nothing that
 * points at a row breaks.
 *
 *   team-notify / team_member_list / team_notify: member-to-member
 *   notifications, attached to no agent by default.
 *   task_comments_list / task_comment_add: the task comment thread, gone
 *   with every other comment surface (user-to-user talk goes to the forum,
 *   progress in the task body via task_update).
 *   my_app_share: sharing a member's app with the team is the member's own
 *   click in the app, never a tool a key, peer or model calls.
 *   my-space-write / my_note_create / my_page_create / my_file_upload /
 *   my_item_submit, and my_app_submit / my_app_recall: a login's MCP drafts
 *   and submits for review, gone with review.
 *   client-read / client_shared_list / client_shared_search /
 *   client_shared_open / client_request_create: the client chat's tools,
 *   gone with the client portal. The client-responder
 *   agent row lives on (agents are add-only); with its group disabled it
 *   holds no tool, and nothing runs a client turn.
 */
export const RETIRED_TOOL_GROUP_SLUGS: readonly string[] = [
  'team-notify',
  'my-space-write',
  'client-read',
  'team-admin',
  'my-apps-mcp',
];
export const RETIRED_BUILTIN_TOOL_SLUGS: readonly string[] = [
  'team_member_list',
  'team_notify',
  'task_comments_list',
  'task_comment_add',
  'my_app_share',
  'my_note_create',
  'my_page_create',
  'my_file_upload',
  'my_item_submit',
  // The personal spaces are folded into the brain. A
  // member's own items are brain items in its private workspace, read with
  // the normal tools in its scope; sharing an app is a grant.
  'my_items_list',
  'my_item_open',
  'my_app_unshare',
  'my_app_submit',
  'my_app_recall',
  'client_shared_list',
  'client_shared_search',
  'client_shared_open',
  'client_request_create',
  // One MCP surface for every login. A member builds apps with the app_*
  // tools in its own scope, and the owner-side team tools went: every user
  // reads only their own chats, and a member's change is made where
  // they may edit, not filed as a request.
  'team_request_create',
  'team_chat_list',
  'team_chat_read',
  'team_access_list',
  'my_app_guide',
  'my_app_list',
  'my_app_get',
  'my_app_errors',
  'my_app_snapshot_list',
  'my_app_deleted_list',
  'my_app_create',
  'my_app_file_write',
  'my_app_file_delete',
  'my_app_build',
  'my_app_publish',
  'my_app_schema_set',
  'my_app_tools_set',
  'my_app_snapshot_create',
  'my_app_snapshot_restore',
  'my_app_snapshot_delete',
  'my_app_delete',
  'my_app_undelete',
  // Items, agents and tool groups have no level since the workspaces switch: it
  // only answered which tool to use (the product audit, 2026-11-29). Grants
  // are access_grant_add and access_grant_remove.
  'access_set',
];

/**
 * The adminOnly tool groups: they run only in a
 * turn whose scope holds the Admin workspace (email, Journal, contacts,
 * secrets, calendar, the graph, settings, keys, users, maintenance, runs,
 * replay, export, linked brains, Telegram). The seed and the boot reconcile
 * set tool_groups.admin_only from this list (only ever on: never cleared by
 * code); migration 0254 backfilled the same slugs (manifest.test.ts).
 */
export const MANIFEST_ADMIN_ONLY_GROUPS: readonly string[] = [
  'email',
  'journal',
  'journal-admin',
  'contacts',
  'contacts-admin',
  'secrets',
  'events',
  'tasks',
  'team-read-admin',
  'access',
  // Retired (RETIRED_TOOL_GROUP_SLUGS), kept here as 0254 set it.
  'team-admin',
  'runs',
  'export',
  'replay',
  'replay-search',
  'persona',
  'model-curation',
  'brain-health',
  'ingest',
  'federation',
  'federation-write',
  'messaging',
];

/**
 * The Control Center's group, on a CC only (owner decision B, 2026-11-09):
 * its tools are registered there alone (@mantle/tools registry.ts), so off
 * a CC the group is not seeded and names no tool that is missing. In no
 * agent's grant: it bans people on every linked box, so an admin grants it
 * by hand. Its tools refuse any scope without the settings area themselves.
 */
const CONTROL_TOOL_GROUPS: readonly ManifestToolGroup[] = feature('controlCenter')
  ? [
      {
        slug: 'control',
        name: 'Control Center',
        description:
          'The fleet user ban on a Control Center: link boxes (control_box_add, control_box_list, control_box_remove), ban or archive a person on every linked box and lift it (control_ban, control_ban_list, control_ban_lift), set a provider key on the fleet (control_key_set), and the key each box sets (control_public_key).',
        toolSlugs: controlTools().map((t) => t.slug),
      },
    ]
  : [];

const SHIPPED_TOOL_GROUPS: readonly ManifestToolGroup[] = [
  {
    slug: 'memory-core',
    name: 'Memory core',
    description: 'Search/read the memory core — the baseline every responder needs.',
    toolSlugs: [
      'search_nodes',
      'search_chunks',
      'read_section',
      'tree_list',
      'node_read',
      'entity_search',
      'entity_neighbors',
      'graph_path',
      'entity_facts',
      'entity_mentions',
      'brain_capacity',
    ],
  },
  {
    slug: 'files',
    name: 'Files',
    description: 'Read, create, rename, and update files + folders (non-destructive — no delete).',
    toolSlugs: [
      'folder_list',
      'folder_get_by_path',
      'file_list',
      'file_get',
      'file_read',
      // The rows of a table-type file, from its own database.
      'file_sql',
      // What the brain did with a file, and the items made from it.
      'file_processing',
      // The files that need a read again: stale, failed or read in part.
      // Reading them again (file_reindex) is a member's own act, by hand or
      // from their MCP connection (mcpOnly, as pipeline_run): in no group.
      'file_stale_list',
      'file_create',
      'file_rename',
      'folder_rename',
      'folder_describe',
      // The metadata-only switch: control whether a file/subtree's CONTENT
      // is indexed, without touching storage or sharing. Non-destructive.
      'file_set_indexing',
      'folder_set_indexing',
      // Relocation + duplication. Non-destructive: a move keeps the id,
      // a copy makes a new file; neither deletes anything.
      'file_move',
      'file_copy',
      'folder_move',
      'folder_copy',
      // An archive's contents into a new folder beside it, only when the
      // person asks (never by itself). Non-destructive: it makes files.
      'file_extract_archive',
      // A file's kept versions (file history): list, and restore, which keeps
      // the bytes it replaces as a new version (undoable). Restore asks a
      // Moderator of the file, as by hand. Deleting a version is the owner's
      // client's alone (file_history_delete, mcpOnly).
      'file_history_list',
      'file_history_restore',
      // Showing a stored image is a file READ that happens to render rather
      // than return text — it delegates to no worker and generates nothing,
      // so it belongs here rather than in `media-workers`.
      'show_image',
    ],
  },
  {
    slug: 'notes',
    name: 'Notes',
    description:
      'Create/edit/list/read notes + import a file or page as a note. note_update covers the ' +
      'recurring append-to-a-log flow (client-site gap, 2026-07-18); note_delete stays out — deliberate.',
    toolSlugs: [
      // The kind's folders (builtins-tree.ts; one set for every row-only kind).
      'tree_folders',
      'tree_folder_create',
      'tree_folder_update',
      'tree_item_move',
      'tree_item_place',

      'note_create',
      'note_update',
      'note_list',
      'note_get',
      'note_from_file',
      'note_from_page',
    ],
  },
  {
    slug: 'events',
    name: 'Calendar',
    description: 'Calendar event CRUD.',
    toolSlugs: [
      // The kind's folders (builtins-tree.ts; one set for every row-only kind).
      'tree_folders',
      'tree_folder_create',
      'tree_folder_update',
      'tree_item_move',
      'tree_item_place',
      'event_list',
      'event_get',
      'event_create',
      'event_update',
      'event_delete',
    ],
  },
  {
    slug: 'tasks',
    name: 'Tasks',
    description: 'Task CRUD (progress notes go in the task body).',
    toolSlugs: [
      // The kind's folders (builtins-tree.ts; one set for every row-only kind).
      'tree_folders',
      'tree_folder_create',
      'tree_folder_update',
      'tree_item_move',
      'tree_item_place',

      'task_list',
      'task_get',
      'task_create',
      'task_update',
      'task_delete',
      // Files on tasks: screenshots, logs, PDFs (the task's right).
      'task_file_add',
      'task_file_get',
      'task_file_remove',
      // Submit a bug, feature or request, and reply to one (plan 5559936a).
      'task_submit',
      'task_reply',
    ],
  },
  {
    slug: 'pages',
    name: 'Pages toolkit',
    description:
      'Author + edit rich pages, incl. block-level deletes (authoring subset; excludes whole-page delete/overwrite + the share toggles).',
    toolSlugs: [
      // The kind's folders (builtins-tree.ts; folder phase 7: pages live in
      // folders like notes, and never nest).
      'tree_folders',
      'tree_folder_create',
      'tree_folder_update',
      'tree_item_move',
      'tree_item_place',

      ...PAGE_AUTHORING_TOOL_SLUGS,
    ],
  },
  {
    slug: 'page-admin',
    name: 'Page admin',
    description: 'Destructive + live-overwrite page ops — the Pages specialist only.',
    toolSlugs: ['page_delete', 'page_update'],
  },
  {
    slug: 'page-share',
    name: 'Page sharing',
    description:
      'Toggle a page public/private — lets the persona share without the authoring toolkit.',
    toolSlugs: ['page_share', 'page_unshare'],
  },
  {
    slug: 'sharing',
    name: 'Item sharing',
    description:
      'Mint/revoke a read-only public link for ANY shareable item (note, task, event, file, app, table, folder) — the type-agnostic counterpart of page-share. node_share is confirm-gated (publishes outward).',
    toolSlugs: ['node_share', 'node_unshare'],
  },
  {
    slug: 'apps',
    name: 'Apps toolkit',
    description:
      'Author + build mini apps: source files (whole or edited in place with the code tools), esbuild, declared api_tools + sqlite schema (authoring subset; excludes whole-app delete + publish).',
    toolSlugs: [
      // The kind's folders (builtins-tree.ts; one set for every row-only kind).
      'tree_folders',
      'tree_folder_create',
      'tree_folder_update',
      'tree_item_move',
      'tree_item_place',
      ...APP_AUTHORING_TOOL_SLUGS,
      // The library guides (`for: 'app'`): the vendored libraries an app may
      // import, for the exact versions the runtime serves.
      'canvas_library',
    ],
  },
  {
    slug: 'app-admin',
    name: 'App admin',
    description:
      'Destructive + go-live app ops (delete, publish, restore from a snapshot, delete a snapshot) — the Appsmith specialist only.',
    toolSlugs: APP_ADMIN_TOOL_SLUGS,
  },
  {
    slug: 'app-data',
    name: 'App data (read)',
    description:
      "Read a mini app's own SQLite database so the memory core can answer from app-stored data. Read-only (the file is opened read-only — no query can mutate). Discovery + query only; no authoring.",
    toolSlugs: ['app_db_list', 'app_db_query'],
  },
  {
    slug: 'tables',
    name: 'Tables toolkit',
    description:
      'Build + edit typed grids, incl. row/column deletes (authoring subset; excludes the whole-table delete).',
    toolSlugs: [
      // The kind's folders (builtins-tree.ts; one set for every row-only kind).
      'tree_folders',
      'tree_folder_create',
      'tree_folder_update',
      'tree_item_move',
      'tree_item_place',
      ...TABLE_AUTHORING_TOOL_SLUGS,
    ],
  },
  {
    slug: 'table-admin',
    name: 'Table admin',
    description: 'Destructive table delete — deliberate-only, not granted by default.',
    toolSlugs: ['table_delete'],
  },
  {
    slug: 'tables-import',
    name: 'Tables import',
    description:
      'Import a spreadsheet (.xlsx/.xls/.csv) into a typed Table on request: the responder-facing slice of Tables, so an attached register can be tabled directly without the full grid-authoring kit (which stays with the Ledger specialist). The rows of a file are read with file_sql and need no Table; this covers an explicit "import this as a table" ask.',
    toolSlugs: ['table_from_file'],
  },
  {
    slug: 'tables-read',
    name: 'Tables (read)',
    description:
      "Read-only structured access to typed grids — list/schema/query/SQL/aggregate — so a responder can ANSWER from tables directly (the tool_grounding skill's table_sql ladder) instead of delegating a lookup that averages minutes. No writes; same read surface the team responder holds.",
    toolSlugs: [
      'table_list',
      'table_get',
      'table_schema',
      'table_query',
      'table_sql',
      'table_rows_list',
      'table_row_get',
      'table_aggregate',
    ],
  },
  {
    slug: 'tables-rows',
    name: 'Tables row writes',
    description:
      'Row inserts + updates, one row or a batch ("log this expense", "mark these five done"): the light write slice of the grid. Schema/column/tab work, imports, reorders, and transforms that need logic stay with the Ledger specialist; row deletes stay deliberate-only (table-admin).',
    toolSlugs: ['table_row_add', 'table_row_update', 'table_rows_add', 'table_rows_upsert'],
  },
  {
    slug: 'pages-draft',
    name: 'Pages light edits',
    description:
      'The responder-facing slice of Pages: create a page, write/replace its DRAFT, and read/edit single blocks — enough for "save this as a page" and one-block fixes without the full authoring kit (multi-block surgery, imports, splits, moves stay with the Pages specialist). Every body write lands in the draft, which the operator normally reviews and commits in the editor — but the draft is finishable from here too, so an edit the user asked to save can be published (page_commit) and one that went wrong can be abandoned (page_discard_draft) instead of being left shadowing the page.',
    toolSlugs: [
      'page_create',
      'page_update_draft',
      'page_commit',
      'page_discard_draft',
      'page_list',
      'page_get',
      'page_blocks_list',
      'page_block_get',
      'page_block_update',
      'page_block_insert_after',
      'page_block_insert_before',
      'page_block_append',
    ],
  },
  {
    slug: 'export',
    name: 'Document export',
    description:
      'Render a page/note to Word (.docx) or a table to Excel (.xlsx) and save it in Auto-filed / Exports when the caller may change it (the owner or an Admin Moderator), else the top of Files. Non-destructive.',
    toolSlugs: ['export_node'],
  },
  {
    slug: 'documents',
    name: 'Documents engine',
    // System-wide, not adminOnly: every tool runs in the caller's scope
    // (its own files, inline text; a page print needs an Admin login,
    // which the print surface asks of the render cookie) and lands where
    // an export lands for that caller.
    description:
      'The documents engine (Gotenberg, the Documents service): print a page, a drawing, HTML or markdown to PDF or a picture, convert Office files to PDF, and work on PDFs (merge, split, PDF/A, metadata, encrypt, watermark, stamp, rotate, bookmarks). Each result lands where an export lands. Non-destructive; offered only while the service is on.',
    toolSlugs: ['pdf_render', 'screenshot_render', 'office_to_pdf', 'pdf_tools'],
  },
  {
    slug: 'app-files',
    name: 'File upload for mini apps',
    // System-wide, not adminOnly, and held by no agent: a mini app declares
    // file_upload, and a team app runs it only while an enabled system-wide
    // group holds it (member-app-tools.ts rule 5), as the user running it,
    // wherever that user may upload by hand (rule 7). Switch the group off
    // and no team app uploads.
    description:
      'Upload a file (utf-8 text or base64 bytes, any type) into a folder, or replace one of the same name: what a mini app calls through host.tools.call. A team app uploads as the user running it, wherever that user may upload by hand. Held by no agent by default. Switching it off stops uploads only: file_move and file_rename of a team app go through the Files group.',
    toolSlugs: ['file_upload'],
  },
  {
    slug: 'app-models',
    name: 'Model calls for mini apps',
    // System-wide, not adminOnly, and held by no agent: a mini app declares
    // model_call and calls it through host.tools.call. A team app never runs
    // it (it spends on the brain's key: member-app-tools.ts); an Admin app
    // and an Admin user's MCP client do, and each call's cost lands on a
    // tool_call trace (dispatch.ts withSpendTrace). The one path an app has
    // to a model: an http tool may not carry a provider's key.
    description:
      "Call a chat model on the memory core's own provider key, with the cost of each call on the cost screen: what a mini app calls through host.tools.call instead of an http tool. Held by no agent by default. Admin apps only: a team app is refused.",
    toolSlugs: ['model_call'],
  },
  {
    slug: 'spreadsheets',
    name: 'Spreadsheet authoring',
    description:
      'Compose a formatted .xlsx from data in hand and save it under /files — for a spreadsheet that IS the deliverable, as opposed to a table the user will keep querying. Creates a file, changes nothing else.',
    toolSlugs: ['sheet_build'],
  },
  {
    slug: 'curation',
    name: 'Content curation',
    description:
      'Mark content superseded/outdated so retrieval prefers the living copy — the content-currency layer. Reversible down-weights, never deletes.',
    toolSlugs: ['content_supersede'],
  },
  {
    slug: 'contacts',
    name: 'Contacts',
    description:
      'The people/org index — also the email allowlist (docs/contacts.md). No delete (escape hatch).',
    // No-delete subset (mirrors pages/tables, decision 3); contact_delete rides
    // the `contacts-admin` group. Matches CORE_AUTO_GRANT exactly, so an
    // auto-granted conversational agent qualifies for the whole group.
    toolSlugs: [
      // The kind's folders (builtins-tree.ts; one set for every row-only kind).
      'tree_folders',
      'tree_folder_create',
      'tree_folder_update',
      'tree_item_move',
      'tree_item_place',
      ...CONTACT_AUTO_GRANT_SLUGS,
    ],
  },
  {
    slug: 'contacts-admin',
    name: 'Contacts admin',
    description: 'Delete a contact — deliberate-only; not on the persona.',
    toolSlugs: ['contact_delete'],
  },
  {
    slug: 'journal',
    name: 'Journal',
    description:
      "First-person self-knowledge — the identity context's source. No delete (escape hatch).",
    // No-delete subset (decision 3 pattern); journal_delete rides the
    // `journal-admin` group. Matches CORE_AUTO_GRANT exactly so auto-granted
    // agents qualify for the group.
    toolSlugs: [...JOURNAL_AUTO_GRANT_SLUGS],
  },
  {
    slug: 'journal-admin',
    name: 'Journal admin',
    description: 'Delete a journal entry — deliberate-only; not on the persona.',
    toolSlugs: ['journal_delete'],
  },
  {
    slug: 'formulas',
    name: 'Formulas',
    description:
      'Author, read and evaluate calculation models taken from standards. No delete (escape hatch).',
    // No-delete subset (decision 3 pattern); formula_delete rides the
    // `formulas-admin` group.
    toolSlugs: [
      // The kind's folders (builtins-tree.ts; one set for every row-only kind).
      'tree_folders',
      'tree_folder_create',
      'tree_folder_update',
      'tree_item_move',
      'tree_item_place',
      ...FORMULA_AUTO_GRANT_SLUGS,
    ],
  },
  {
    slug: 'formulas-eval',
    name: 'Formulas (read + compute)',
    description:
      'Find, read and evaluate a stored formula, but never author or change one. For team members who need a number, not a librarian.',
    // Authoring is a different responsibility from asking. A team member should
    // be able to get a computed release rate with its derivation; writing a new
    // calculation model into the owner's brain is the mathematician's job.
    // Not adminOnly: a workspace's assistant may hold it.
    toolSlugs: ['formula_list', 'formula_get', 'formula_evaluate'],
  },
  {
    slug: 'draw-read',
    name: 'Draw (read)',
    description:
      'List + read whiteboard drawings as text, or as a picture on request (committed scenes only). No authoring: the canvas is the only writer; agent authoring is a future, separate decision.',
    toolSlugs: [
      // The kind's folders (builtins-tree.ts; one set for every row-only kind).
      'tree_folders',
      'draw_list',
      'draw_get',
    ],
  },
  {
    slug: 'calculator',
    name: 'Calculator',
    description:
      'Evaluate an expression exactly, with units. Every conversational agent should hold this — models compute unreliably and the failure is silent.',
    toolSlugs: [...CALCULATE_TOOL_SLUGS],
  },
  {
    // Only the app and Present builders hold it (owner, 2026-11-16: only app
    // and presentation work calls the design guide). Never on an assistant,
    // a persona or a general group: `present` reaches every assistant, so the
    // guide is not in it.
    slug: 'design-guide',
    name: 'Design guide',
    description:
      'The design rules for building a mini app or a Present canvas (Impeccable, adapted): read one section before a build. Static files from the image; no index, no spend. The app and Present builders only.',
    toolSlugs: ['design_guide'],
  },
  {
    slug: 'diagram',
    name: 'Diagram guides',
    description:
      "List the diagram types, read one type's drawing guide (static files baked into the image; no index, no spend), and draw a template's data (P&ID, process flow) to look at it before saving.",
    toolSlugs: [...DIAGRAM_TOOL_SLUGS, 'diagram_render'],
  },
  {
    slug: 'circuits',
    name: 'Piping circuits',
    description:
      "Trace one piping circuit across the uploaded DWG, DXF and DGN drawings the caller can read: runs, tees, deadlegs, valves, line numbers, sheet links and a ready P&ID template input; differences against an outside register when given one (read only, no spend). And check the trace's guesses with an image model on close-up crops (circuit_verify: spends the owner's vision key, only when called; answers stored on the drawing's file). And draw one drawing to look at it: the sheet, a window of it, or all of model space (dwg_render: read only, no spend).",
    toolSlugs: [...CIRCUIT_TOOL_SLUGS],
  },
  {
    slug: 'present-read',
    name: 'Present (read)',
    description:
      'List and read Present canvases, and look at one as a picture. No authoring: that is the Presenter.',
    toolSlugs: [
      // The kind's folders (builtins-tree.ts; one set for every row-only kind).
      'tree_folders',
      ...PRESENT_READ_SLUGS,
    ],
  },
  {
    slug: 'present',
    name: 'Present',
    description:
      'Author Present canvases: create, change (edits, source or template data), restore a version, and export a static copy for pages; and rebuild an uploaded DWG, DXF or DGN as a canvas from its own symbols, lines and texts (drawing_redraw, no spend). Every save is drawn and returned as a picture. No delete.',
    toolSlugs: [
      'tree_folders',
      ...PRESENT_READ_SLUGS,
      'present_create',
      'present_update',
      'present_restore',
      'present_export',
      // One drawing rebuilt as a canvas from its own file database.
      'drawing_redraw',
      // The library guides, for the exact versions the runtime serves.
      'canvas_library',
    ],
  },
  {
    slug: 'present-admin',
    name: 'Present admin',
    description: 'Delete a canvas: deliberate-only; not on the persona.',
    toolSlugs: ['present_delete'],
  },
  {
    slug: 'formulas-admin',
    name: 'Formulas admin',
    description: 'Delete a formula — deliberate-only; not on the persona.',
    toolSlugs: ['formula_delete'],
  },
  {
    // Renamed from `recall` 2026-08-23 (migration 0154 converges live rows):
    // "Recall" now names the memory-map system (docs/recall.md); Remy's
    // conversation-replay feature is "Replay" (docs/replay.md).
    slug: 'replay',
    name: 'Replay',
    description: 'Replay a past conversation window (the responder-facing half of Replay).',
    // Just the replay tool — the persona holds this so it can quote past
    // conversations. Finding the window (find_window) is Remy's specialist job
    // and rides the separate `replay-search` group (it's denied to the persona).
    toolSlugs: ['replay_window'],
  },
  {
    slug: 'replay-search',
    name: 'Replay search',
    description: 'Locate the right past-conversation window to replay (Remy only).',
    toolSlugs: ['find_window'],
  },
  {
    slug: 'recall-read',
    name: 'Recall',
    description:
      "Walk the memory core's Recall maps and match its prompts — the owner-authored memory-map system (docs/recall.md). Read-only: the four tools serve the maps' cards and never write.",
    toolSlugs: ['recall_index', 'recall_open', 'recall_go', 'recall_match', 'tree_folders'],
  },
  {
    slug: 'recall-write',
    name: 'Recall authoring',
    description:
      "Keep the owner's Recall maps current: add and edit CARDS in an existing map (served to every agent at once), and start a new map for the owner to publish. Publishing a map, making a card a prompt and deleting a map stay the owner's act; what an agent may change here is what the memory core knows, not what the memory core tells other agents to do. Not in any default grant: hand it out deliberately. (An MCP client on the owner's token always has these tools.)",
    toolSlugs: [
      'recall_map_create',
      'recall_card_put',
      'recall_card_delete',
      'recall_map_update',
      // Recall's folders (builtins-tree.ts, kind 'recall'): a map is filed
      // into one by recall_map_create's `folder`.
      'tree_folders',
      'tree_folder_create',
      'tree_folder_update',
      'tree_item_move',
      'tree_item_place',
    ],
  },
  {
    slug: 'research',
    name: 'Web research',
    description:
      'Live web access — search (Perplexity Sonar via OpenRouter, standard + deep tiers) plus web_fetch to read a page or documentation by URL.',
    toolSlugs: ['web_search', 'web_search_pro', 'web_fetch'],
  },
  {
    slug: 'web-read',
    name: 'Web page reader',
    description:
      'Open a web page by URL and read its readable content (web_fetch only — no search). The Reader specialist; lets the responder pull a specific page in as context without the search tiers.',
    toolSlugs: ['web_fetch'],
  },
  {
    slug: 'email',
    name: 'Email',
    description:
      'Send + read email (sending goes through the Sync service; gated by the contacts allowlist).',
    toolSlugs: ['email_send', 'email_page', 'email_list', 'email_get'],
  },
  {
    slug: 'persona',
    name: 'Persona',
    description: 'Record durable style/relationship calibrations.',
    toolSlugs: ['update_persona'],
  },
  {
    slug: 'secrets',
    name: 'Secrets',
    description: 'Store a secret/credential the user shares in conversation.',
    toolSlugs: [
      // The kind's folders (builtins-tree.ts; one set for every row-only kind).
      'tree_folders',
      'tree_folder_create',
      'tree_folder_update',
      'tree_item_move',
      'tree_item_place',
      'secret_create',
    ],
  },
  {
    slug: 'ingest',
    name: 'Ingest',
    description: 'Kick off content extraction on an uploaded/referenced source.',
    toolSlugs: ['process_extraction'],
  },
  {
    slug: 'media-workers',
    name: 'Media workers',
    description: 'Delegate to TTS / vision / summarizer / translator / image workers.',
    toolSlugs: [
      'synthesize_speech',
      'speech_file_create',
      'extract_from_image',
      'summarize_text',
      'translate',
      'generate_image',
    ],
  },
  {
    // The Translator's one tool, in a group of its own (owner's decision
    // 2026-11-19: "every workspace"): the persona, Pages and the Team
    // responder hold it, and every workspace assistant gets it once
    // (reconcileWorkspaceDelegation, so an owner's removal sticks). Not
    // adminOnly. It spends, so it is no content-kind group.
    slug: 'translate',
    name: 'Translate',
    description:
      'Translate text or an item into another language (translate), the copy saved beside the original on request. Paid model work per call; nothing starts it by itself.',
    toolSlugs: ['translate'],
  },
  {
    slug: 'video-ingest',
    name: 'Video ingest',
    description:
      'Transcribe an uploaded video or audio file (by its file id): the parser service takes ' +
      'its audio out, speech to text writes a searchable transcript page. No links: upload ' +
      'the file first. Owner-only: every run is a paid transcription; never granted to the ' +
      'team responder.',
    toolSlugs: ['video_ingest'],
  },
  {
    slug: 'crawl',
    name: 'Web crawl',
    description:
      'Ingest whole websites via the Firecrawl cloud API: web_map discovers URLs, web_crawl ' +
      'fetches pages as markdown into a per-site documentation collection. Owner-only: ' +
      "outbound fetches that spend the operator's Firecrawl credits — NEVER granted to the " +
      'team responder, and never wired to a cron or trigger.',
    toolSlugs: ['web_map', 'web_crawl'],
  },
  {
    slug: 'model-curation',
    name: 'Model curation',
    description:
      'The Curator’s kit: OpenRouter Data API reads (usage rankings, benchmarks, task ' +
      'classifications, the priced model catalog) plus write access to the curated model ' +
      'pools behind /models/pools. Advisory only — no tool here can change what any agent ' +
      'or worker actually runs. Owner-side; never granted to the team responder.',
    toolSlugs: [
      'openrouter_rankings',
      'openrouter_benchmarks',
      'openrouter_task_classes',
      'model_catalog',
      'model_pool_list',
      'model_pool_set',
      'model_pool_remove',
    ],
  },
  {
    slug: 'delegation',
    name: 'Delegation',
    description: 'Invoke specialist sub-agents.',
    toolSlugs: ['invoke_agent'],
  },
  {
    slug: 'messaging',
    name: 'Messaging',
    description: 'Send Telegram messages from the responder.',
    toolSlugs: ['telegram_send'],
  },
  {
    slug: 'tool-results',
    name: 'Tool results',
    description: 'Dereference spilled (oversized) tool results — the loop offers this anyway.',
    toolSlugs: ['read_result'],
  },
  {
    slug: 'terminal',
    name: 'Terminal',
    description: 'Unrestricted shell — coder/ops only.',
    toolSlugs: ['run_terminal'],
  },
  {
    slug: 'sandboxes',
    name: 'Sandboxes',
    description:
      'Isolated CLI sandboxes (sandboxd sidecar, compose profile `sandboxes`): create persistent ' +
      'Ubuntu containers on the egress-only network, run commands, manage lifecycle. Untrusted / ' +
      'project code runs here; the server shell stays `terminal`. Coder only.',
    toolSlugs: [
      'sandbox_create',
      'sandbox_exec',
      'sandbox_list',
      'sandbox_stop',
      'sandbox_rm',
      'sandbox_export',
      'sandbox_import',
      'sandbox_ls',
      'sandbox_autostart',
      'sandbox_publish',
      'sandbox_mcp_tools',
      'sandbox_mcp_call',
    ],
  },
  {
    slug: 'brain-health',
    name: 'Memory core health',
    description:
      'Self-monitoring: corpus capacity vs the split policy (brain_capacity) and the scheduled retrieval-quality eval (recall_eval). Grant to the agent that runs the memory-core-health heartbeat.',
    toolSlugs: ['brain_capacity', 'recall_eval'],
  },
  {
    // In no agent's grant: box_status's collector runs in the web process
    // only (the MCP endpoint, the app broker), so an agent turn in the
    // runner would get a tool that refuses (docs/federation.md "Status
    // links"). Granted by hand where a turn runs in the web process.
    slug: 'fleet-status',
    name: 'Box status',
    description:
      "This box's health as numbers (box_status): build, host, Postgres, services, spend, capacity, queue and logins. Its numbers are collected by the web process, so a turn in the runner gets a refusal.",
    toolSlugs: ['box_status'],
  },
  {
    // In no agent's grant: it blocks every login on the box, so an admin
    // grants it by hand to the agent that runs work on the box. Always on
    // the MCP surface for an admin. Not in MANIFEST_ADMIN_ONLY_GROUPS (that
    // list is 0254's backfill): its tools refuse any scope without the
    // settings area themselves.
    slug: 'update-notice',
    name: 'Update notice',
    description:
      'Show or hide the full-screen "Update In Progress" notice every login on this box sees (update_notice_on, update_notice_off). It clears by itself on a new version or after an hour.',
    toolSlugs: ['update_notice_on', 'update_notice_off'],
  },
  ...CONTROL_TOOL_GROUPS,
  {
    slug: 'federation',
    name: 'Federation',
    description:
      "Query other people's Mantles for data they've shared, and read the watched boxes' status numbers (peer_status) (docs/federation.md).",
    toolSlugs: [
      'peer_list',
      'peer_query',
      'peer_search_chunks',
      'peer_node_get',
      'peer_tools',
      'peer_status',
    ],
  },
  {
    slug: 'federation-write',
    name: 'Federation (call and write)',
    description:
      "Call a peer's tools and copy files to it, as the login the peer binds this memory core to (peer_call, peer_file_copy). It can WRITE on the peer when the peer's owner turned write on. Attached to no agent: the owner uses it over MCP, or grants it by hand.",
    toolSlugs: ['peer_call', 'peer_file_copy'],
  },
  {
    slug: 'location',
    name: 'Location & places',
    description:
      'Geo awareness: reverse-geocode coordinates to an address (Mapbox), find places nearby, reuse saved places, compute distances, find routes and plot them on an inline map. Pairs with the location_awareness + navigation skills.',
    // Local builtins (save/nearby/distance + route_map) + the seeded Mapbox HTTP
    // tools (reverse-geocode/search/directions). All stay dormant until the user
    // adds a 'mapbox' key.
    toolSlugs: [...LOCATION_TOOL_SLUGS, ...BASE_HTTP_TOOLS.map((t) => t.slug)],
  },
  {
    slug: 'profile',
    name: 'Profile preferences',
    description:
      "Adjust the owner's time-aware profile settings in-conversation — currently the timezone, so a travelling user's clock, scheduling, and reminders stay correct without visiting Settings.",
    toolSlugs: [...PROFILE_TOOL_SLUGS],
  },
  {
    slug: 'toolsmith',
    name: 'Toolsmith kit',
    description:
      'Author/test/group/grant templated HTTP API tools + web_fetch for reading API docs — the Toolsmith specialist (and trusted operators) only: it can mint new capabilities and grant them to agents.',
    toolSlugs: [...TOOLSMITH_TOOL_SLUGS],
  },
  {
    slug: 'team-read',
    name: 'Team reads (member-facing)',
    description:
      "The team responder's entire tool surface: read-only access across the memory core (search, files, notes, pages, tables, app data), including `show_image`, which renders a file the member could already read, plus its ONE write action: filing a team change request into the specialist review queue. The reads a workspace other than Admin may never make (the knowledge graph, events, tasks, contacts, email_*/journal_*) are not here: they sit in `team-read-admin`, which is Admin only. Deliberately excludes export_node (bulk exfiltration ease), replay_window (replays the OWNER's private conversations), all other writes, delegation, terminal, http, and send tools. The reads are bounded by the workspace of the assistant that holds the group: the Team assistant reads only what the Team workspace holds.",
    // Not adminOnly: the Team workspace's assistant holds it. Every
    // tool here runs in that workspace's turn scope
    // (team-groups.turn-scope.db.test.ts).
    toolSlugs: [
      // memory-core reads
      'search_nodes',
      'search_chunks',
      'read_section',
      'tree_list',
      'node_read',
      // file/folder reads (no create/rename)
      'folder_list',
      'folder_get_by_path',
      'file_list',
      'file_get',
      'file_read',
      'file_sql',
      // Showing a stored image is a file READ that renders instead of
      // returning text (see the `files` group). A member could already
      // file_read every one of these bytes; without this they simply could
      // not be SHOWN one, so an illustrated answer degraded to prose. The
      // narrow grant is deliberate: granting the whole `files` group would
      // hand a member-facing responder file_create/file_rename/folder_rename
      // — writes it has never had and does not need to show a picture.
      'show_image',
      // content-surface reads
      'note_list',
      'note_get',
      'page_list',
      'page_get',
      'page_blocks_list',
      'page_block_get',
      'table_list',
      'table_get',
      'table_schema',
      'table_query',
      'table_sql',
      'table_rows_list',
      'table_row_get',
      'table_aggregate',
      'app_db_list',
      'app_db_query',
      // utilities the read loop needs
      'summarize_text',
      'read_result',
    ],
  },
  {
    slug: 'app-data-mcp',
    name: 'App data over MCP',
    description:
      "Read and change the data of the mini apps an admin opened to MCP, on a member's or client's own MCP connection: list them, read tables and columns, query rows, and (with the login's Write switch) insert, update or delete rows. Never the schema. Attached to no agent: the login MCP surface adds these tools itself, never through a group.",
    toolSlugs: ['app_data_list', 'app_data_schema', 'app_data_query', 'app_data_write'],
  },
  {
    slug: 'team-read-admin',
    name: 'Team reads that need the Admin workspace',
    description:
      "The team responder's reads that touch what a workspace other than Admin may never read: the knowledge graph (entity names are learned from every source, email included), events, tasks, contacts, and the private corpus (email_* / journal_*, still gated by `teamPrivateReads`). Admin only (adminOnly): an assistant holds it only in a turn whose scope holds the Admin workspace; in any other workspace the run drops it.",
    toolSlugs: [
      // A folder-description WRITE: the Team assistant never writes.
      'folder_describe',
      'entity_search',
      'entity_neighbors',
      'graph_path',
      'entity_facts',
      'entity_mentions',
      'event_list',
      'event_get',
      'task_list',
      'task_get',
      'contact_find',
      'contact_list',
      'contact_get',
      'journal_list',
      'journal_get',
      'email_list',
      'email_get',
    ],
  },
  {
    slug: 'access',
    name: 'Access levels',
    description:
      "Who reads a memory core item, and its grants changed by the Grant Access panel's rules: read them (access_get, owner-side), share an item with a workspace or switch Write on (access_grant_add: an agent's call waits in Pending for a person), take it from a workspace or switch Write off (access_grant_remove). ⚠ ATTACHED TO NO AGENT: people use it through MCP / the API.",
    toolSlugs: ['access_get', 'access_grant_add', 'access_grant_remove'],
  },
  {
    slug: 'runs',
    name: 'Runner queues',
    description:
      'Plan, inspect, extend, and cancel durable background runs (docs/runs.md). ' +
      'Responder-only — never granted to workers or specialists (items must not ' +
      'create runs). Creation is additionally gated by MANTLE_RUNS; not attached ' +
      'to the persona by default while the feature dogfoods.',
    toolSlugs: ['run_plan', 'run_append', 'run_state', 'run_cancel', 'run_audit'],
  },
  // The edition's entries (edition.ts, docs/editions.md): none in base.
  ...EDITION_MANIFEST.toolGroups,
];

// ── Shipped model defaults ───────────────────────────────────────────────────
//
// Every default below is the model the reference box runs (the IT box, read
// 2026-11-19; owner's word: "make all our default models the same as IT").
// Each id is checked against the live OpenRouter catalog. They are PINNED
// ids, not aliases: a default is a choice made on purpose, and
// `pinned-model-drift` tells us when a newer model of the family lands.
//
// Operator-owned after seeding: an agent's or a worker's model is never
// overwritten by the boot reconcile (decision 2026-07-29). A box that differs
// is shown by the model check (model-check.ts: GET /api/config/models, the
// `config_models_check` MCP tool, scripts/fleet-model-check.mjs).

/** The persona's model: the onboarding Models step's recommended assistant
 *  card. A specialist accepts a `<SLUG>_MODEL` env override at seed time. */
export const DEFAULT_AGENT_MODEL = 'openai/gpt-6.1-sol';

/** The specialists that write and build: Pages, Draftsman, Presenter,
 *  Mathematician, Appsmith. */
export const BUILDER_AGENT_MODEL = 'anthropic/claude-sonnet-5.5';

/** The everyday specialists and the Team responder: Researcher, Ledger
 *  (tables), Toolsmith, the Team responder. */
export const WORKHORSE_AGENT_MODEL = 'openai/gpt-6.1-terra';

/** The light specialists: Curator and Remy. */
export const LIGHT_AGENT_MODEL = 'anthropic/claude-haiku-5.5';

/** The coder: the strongest model, for hard multi-step code work. */
export const CODER_AGENT_MODEL = 'anthropic/claude-opus-5.5';

/** The summarizer and the narrator. Also the onboarding Models step's
 *  recommended worker card, which keeps every worker on its own default
 *  below (provisionDefaults applies a worker pick only when it is another
 *  card). */
export const DEFAULT_WORKER_MODEL = 'anthropic/claude-haiku-5.5';

/** The extractor and the suggester. */
export const FACT_WORKER_MODEL = 'openai/gpt-6-luna';

/** The workers that read: the reflector, the document reader, and the
 *  Reader specialist. */
export const READ_WORKER_MODEL = 'google/gemini-3.8-flash';

/** The vision worker (picture and drawing reads). Owner decision
 *  2026-11-26: vision was most of a box's AI spend, and a read-only trial
 *  of drawing pieces read by both models found flash-lite as good as
 *  3.8 Flash on the numbers and codes. */
export const VISION_WORKER_MODEL = 'google/gemini-3.1-flash-lite';

/** The Scan reader's model: the chat model a page parsed by its engine
 *  (OpenRouter's `mistral-ocr`, fixed in @mantle/runtime SCAN_READER_ENGINE:
 *  $2 per 1,000 pages, $2.20 in the US region) rides on. The parser's text
 *  is the model's input; its 16-token answer is not used.
 *  A closed lab model, so the page text goes only to its maker or to Azure,
 *  AWS or Google Cloud, never to a third-party host of an open-weight model
 *  (manifest.test.ts holds every default to that rule). OpenRouter endpoints
 *  checked 2026-11-24: OpenAI, Azure, Amazon Bedrock; no expiry date. Also
 *  the fact workers' model, so a box runs one model fewer.
 *  It takes images, so the parser also hands it the pictures it cut out of
 *  the page (at most 8; a text-only model gets none); they go to the same
 *  hosts. OpenRouter has no option to keep them back, and the only text-only
 *  closed lab models it lists are old ones at ten times the price.
 *  Live check 2026-11-24 (made-up scanned pages): the parsed text is the
 *  same, byte for byte, as with the earlier carrier; a page with two
 *  figures sends about 360 tokens of pictures more; reasoning is on and
 *  max_tokens 16 ends in `length`, which the read ignores. A model that
 *  refuses after the parse still gives the page (parsePdf takes the text
 *  from the error). Billed beside the $0.002 parser fee: about $0.00004 a
 *  light page, $0.00017 a dense one, up to about $0.0003 with 8 pictures. */
export const SCAN_READER_MODEL = 'openai/gpt-6-luna';

/** The Reranker's model (the `reranker` worker): Cohere Rerank 5 Fast on
 *  OpenRouter's rerank endpoint, the one measured on the plant set
 *  (docs/benchmarks.md, "The brain's reranker"). Checked in OpenRouter's live catalog
 *  (output modality `rerank`) on 2026-11-30. */
export const RERANKER_MODEL = 'cohere/rerank-5-fast';

/** The DocLang reader's model (the `doclang_reader` worker): IBM Granite
 *  Docling V2 500M, the id its vLLM server serves (the model card). Always
 *  named: Docling's own default moved between releases. The route is the
 *  owner's own endpoint (`custom`: a Base URL and a key), so the manifest
 *  names no host (docs/ai-workers.md, "The DocLang reader"). */
export const DOCLANG_READER_MODEL = 'ibm-granite/granite-docling-v2-500m';

// ── Agents ───────────────────────────────────────────────────────────────────

const SHIPPED_AGENTS: readonly ManifestAgent[] = [
  {
    slug: 'assistant',
    name: 'Assistant',
    description: 'The generalist persona — serves web /assistant and Telegram.',
    role: 'responder',
    model: DEFAULT_AGENT_MODEL,
    isPersona: true,
    // Grants are pure tool groups: the generalist's effective set is the
    // union of these bundles. Page/table work is HYBRID: the persona holds the LIGHT slices
    // directly — `tables-read` (answer from grids; tool_grounding's table_sql
    // ladder assumed this all along), `tables-rows` (row writes, one or a batch), and
    // `pages-draft` (create / draft-write / single-block fixes) — while HEAVY
    // transforms (multi-block restyles, schema/column work, imports) stay
    // delegated to the Pages / Ledger specialists (no `pages`/`tables`/
    // `page-admin`; `page-share` kept so it can publish). The specialist_routing
    // skill carries the light-vs-heavy policy. NOT granted: the `*-admin`
    // deletes (deliberate-only), `replay-search`/`research`/`terminal`
    // (specialist — research/reader stay delegated ON PURPOSE: web content is
    // untrusted input, and the no-write-tools child is the injection firewall).
    // `federation` IS granted: peer reads are scoped by the answering side's
    // grants, and without the group the persona can't reach paired brains at
    // all (it invents workarounds instead). `contact_delete` and
    // `journal_delete` are deliberate-only and not in this set.
    toolGroupSlugs: [
      'memory-core',
      'files',
      'notes',
      'events',
      'tasks',
      'contacts',
      'journal',
      'replay',
      'recall-read',
      'email',
      'persona',
      'media-workers',
      'translate',
      'video-ingest',
      'crawl',
      'delegation',
      'messaging',
      'secrets',
      'ingest',
      'tool-results',
      'page-share',
      'sharing',
      'location',
      'profile',
      'export',
      'documents',
      'spreadsheets',
      'curation',
      'tables-import',
      'tables-read',
      'tables-rows',
      'formulas',
      'calculator',
      'pages-draft',
      'draw-read',
      // Present is a workspace content kind like pages and tables (owner
      // rule 2026-10-26): the assistant reads and writes canvases where its
      // turn's login may. Delete stays the deliberate `present-admin`, as
      // pages keep `page-admin` off the persona. Every workspace's assistant
      // holds these two (ASSISTANT_CONTENT_KIND_GROUPS).
      'present-read',
      'present',
      'app-data',
      'federation',
      // Powers the brain_health heartbeat (brain_capacity + recall_eval). The
      // group existed from the start and was granted to NOBODY, so its own
      // description ("grant to the agent that runs the brain-health
      // heartbeat") pointed at an agent that did not exist. Both tools are
      // read-only self-inspection, so holding them costs nothing on an
      // ordinary turn.
      'brain-health',
    ],
    skillSlugs: [
      'tool_grounding',
      'voice_reply',
      'chat_writing',
      'location_awareness',
      'navigation',
      'integrations',
      'specialist_routing',
      // It holds `formulas` + `calculator`, so running a stored model is its
      // own job; this is the how — units named when asking, trace quoted when
      // answering. Authoring still routes to the mathematician.
      'formula_use',
      // Documents now yield their diagrams and screenshots as image files, and
      // the persona holds both halves of showing one (`show_image` via `files`,
      // the `media:` page syntax via `pages-draft`). This is the judgment that
      // makes it happen: show the picture instead of narrating it.
      'visual_answers',
      'writing_style',
      // The gap loop: ask an open journal question when it fits the
      // conversation, and file every answer with journal_resolve_gap.
      'gap_questions',
    ],
    params: { temperature: 0.7, max_tokens: 16000 },
    // Context budgets for the generalist responder. Onboarding seeds these
    // verbatim; the persona's PROMPT stays an overlay (persona bank + the
    // personality step), so it is not carried here. delegate_to is wired
    // separately by wireDelegation (starts empty).
    memoryConfig: {
      history_limit: 20,
      digest_limit: 3,
      fact_limit: 10,
      content_hit_limit: 5,
      // Section passages to auto-inject. Budget = chunk_limit × chunk size;
      // with the larger ~2.75k-char chunks, 8 ≈ 22k chars of real coverage.
      // Kept in sync with the runtime CHUNK_LIMIT_DEFAULT.
      chunk_limit: 8,
      inject_journal: true,
      inject_working_notes: true,
      delegate_to: [],
      // The generalist isn't only a read-then-reply chat agent: real tasks are
      // "read N source docs → compile → author a page/note", which needs more
      // than the runtime default of 6 tool rounds. At 6 the loop force_finals
      // mid-read and the authoring step never runs (the task looks "never
      // finished"). 25 gives headroom for heavy gather-then-write turns; the
      // runtime still hard-caps at 30. Specialists set their own (Pages 20,
      // Tables/Toolsmith/Appsmith 30).
      max_iterations: 25,
    },
    priority: 100,
  },
  {
    slug: 'pages',
    name: 'Pages',
    description: 'Document authoring + editing specialist; backs the /pages Assist panel.',
    role: 'custom',
    model: BUILDER_AGENT_MODEL,
    envModelVar: 'PAGES_MODEL',
    systemPrompt: AGENT_PROMPTS['pages']!,
    retiredPromptSha256: [
      // The pre-manifest seed script: its 2026-05-27 drafts, then 2026-05-29
      // (the first manifest kept that one)
      '89a6e49a1f0c962c9d9d03ecfc45be09e0520fc467ebee825359e29f64d1afe0',
      '10c5a59554f6518c8bbd3992b0ce719e855f28910ac2bd130ab6e708f02365fd',
      'aa7a50bed84332b6024af2e5fdf5b0785efa44c8750af9c166f5f819e91cd53b',
      '66d5ba3e1fb0e2c38ac30f71aaea4fc9132435f1e1041477bbe7adfef1cb5922',
      '2a2605b118ba4fd426960e46f190a2fc37c1c4445979205842f2a609712da624',
      'cb9c0d530a4b8c7d4ab83039fffb9268ada74275e3dac3dd87f52a19ee6c423d',
      '6a6f8efb1524fb464152031ad7277c8459421a2b10747182cb8b2b64e452268b',
      'c90c46796ac9dc932e5eef713ad6420c58191bc57e824f5e4c06df24942591bd',
      // 2026-06-06 and 06-07, the open-source passes before the first tag
      'b0f680f2fe6d5987ec117e8cb40ba4b9e73d66c13b94bbb50f0d42addff81241',
      '56c33bfd1690430a4caa958f2655fbe742bac30f5f1c5473cb936248eced8e47',
      'd044500f3b6ac58b834c9e3ea84504f0b89923389ded197713315ee263e2d3fe',
      // v0.20.43 to v0.117
      '480f15a556c037f0bc06136db50afb8e8a7982f5249593dbbe975dc41735e78e',
      // v0.118
      '96709fe279152d52e8261d872a2f6beeccab7bba5d708fb079d06598bd760552',
      // v0.119 to v0.209
      'ea7c81224fddfc487d5d6ecf2c8fbd24c7554b26c6fdbf1ab274dd930ed7185c',
      // v0.210 to v0.232.364
      '56a905636ca0534b1f407d165f37a69a24bff10f632c027fcdeb6ef2eabc7271',
      // e19948f2e 2026-09-30, before T15 named an install a memory core
      '4fe4845b88b514ac8e9aa1118e91e057e5cdfa55c6c9821ec50a9b8bd6e4c461',
    ],
    // P6: full page capability via groups — `pages` (authoring) + `page-admin`
    // (delete/overwrite) + `page-share` reassemble the complete PAGE_TOOL_SLUGS
    // set; `files`/`memory-core` cover source reads + cross-context lookups.
    // (Approach A: this coarsens to full `files`/`memory-core`, a benign gain.)
    toolGroupSlugs: [
      'pages',
      'page-admin',
      'page-share',
      'files',
      'memory-core',
      'export',
      'documents',
      'curation',
      // A page in another language, saved beside the original.
      'translate',
    ],
    skillSlugs: ['rich_writing', 'page_editing', 'writing_style'],
    isDelegate: true,
    params: { temperature: 0.3, max_tokens: 32000 },
    // Real page work is tool-call heavy: a large restructure is read + N block
    // updates + M deletes, and the flat defaults (40/turn, 15/tool) sever it
    // mid-edit (SOP-restructure incident, 2026-07-06 — a 205-block restructure
    // died at the delete phase twice). 100/40 covers a ~30-block edit with
    // reads included; the runtime hard-caps at 200/100.
    memoryConfig: { max_iterations: 20, max_tool_calls: 100, max_calls_per_tool: 40 },
    priority: 100,
  },
  {
    slug: 'tables',
    name: 'Ledger',
    description: 'Typed-grid + data specialist; backs the /tables Assist panel.',
    role: 'custom',
    model: WORKHORSE_AGENT_MODEL,
    envModelVar: 'TABLES_MODEL',
    systemPrompt: AGENT_PROMPTS['tables']!,
    retiredPromptSha256: [
      // The pre-manifest seed script, 2026-06-02 (the first manifest kept the last)
      '6ffeb0bbd71067fc1ea46d5faa696c56fb085407a664d6dbba92e70198803233',
      'e10267f75c47527293b26b69f835406a36912091ed9456617a26c0cb9e6bfcb8',
      '0aed5b2ba99f30f8a3c9fa671b5fdbb20532953d25a6b4d0bca3ffdaa1a1f218',
      // 2026-06-06, before the first tag
      'eda278d0a73e48bf442f0135e06f1890720ec2c3a9e5c53e248450271ff7f037',
      // v0.20.43 to v0.234.3
      'a61eeb003046ba0e8c4657bba5420d1c5bdd4a6d6b65fb3d5e360ecda7a1f1fa',
      // bae6543c4 2026-10-02, before T15 named an install a memory core
      'ea3cc073c46064717787a9afdccbb8769f32637dab36c9fd3e6ec3345ffe74de',
    ],
    // P6: `tables` is the authoring subset (no `table-admin`/table_delete);
    // `files`/`memory-core` cover source reads + cross-context lookups. Page
    // sharing is Pages' job, not Ledger's — no `page-share` here.
    toolGroupSlugs: ['tables', 'files', 'memory-core', 'export', 'documents', 'spreadsheets'],
    skillSlugs: ['table_authoring', 'spreadsheet_authoring', 'writing_style'],
    isDelegate: true,
    params: { temperature: 0.3, max_tokens: 16000 },
    // Grid work is tool-call heavy the same way page work is: a data load is a
    // read + N row writes, and the flat defaults (40/turn, 15/tool) cut it
    // short (client site, 2026-07-28 — a 101-row append needed 6 delegation retries
    // and wasted 128 capped calls). table_rows_add is the primary fix; these
    // caps are the belt-and-braces so a legitimately call-heavy edit still
    // fits in one turn. Mirrors the Pages budget; runtime hard-caps at 200/100.
    memoryConfig: { max_iterations: 30, max_tool_calls: 100, max_calls_per_tool: 40 },
    priority: 100,
  },
  {
    slug: 'diagrammer',
    // ⚠ DISPLAY NAME IS JASON'S CALL — "Draftsman" is this plan's placeholder,
    // chosen to sit alongside Remy / Ledger / Reader. Confirm before release.
    name: 'Draftsman',
    description:
      'Diagram + chart specialist: hand-draws editorial SVG into pages beside a readable spec block (46 visual types, P&ID included).',
    role: 'custom',
    model: BUILDER_AGENT_MODEL,
    envModelVar: 'DIAGRAMMER_MODEL',
    systemPrompt: AGENT_PROMPTS['diagrammer']!,
    retiredPromptSha256: [
      // v0.230.57 to v0.232.2
      'f8a8ae0fc2290015711d41148dd681590f5402bbcff875b12121be99e6444a57',
      // v0.232.3 to v0.300.143
      '84a33b9bf10ca5997428f8f397a3227d2aab65258900f734bbe18bb055538b35',
      // 2026-10-23, a draft on the way to v0.400.0
      '083f490d655511e03364a8f3a2f365831c69a75599a8bd59c2ca4541df351641',
      // a8f94acc1 2026-10-24, before T15 named an install a memory core
      '45e5fd78768ebc8e6b3e47297b6fa1f58edfdfb910cf5b6c02696a3c078fa2ad',
    ],
    // `diagram` for the type list + per-type drawing guides (read from the
    // guide files in the image, never the docs collection), `pages` for the
    // spec block + embed edits, `files` for the SVG upload (file_create) +
    // source reads, `memory-core` for sourcing chart data from the brain. No
    // page-admin/page-share: deletes and sharing stay deliberate human acts.
    // `present`: a P&ID or a process flow is template data saved as
    // a canvas (the editable source) and exported as the page's SVG.
    // `circuits`: a circuit drawn from the uploaded P&IDs starts at
    // circuit_trace, whose pid input is the template data.
    toolGroupSlugs: ['diagram', 'circuits', 'present', 'pages', 'files', 'memory-core'],
    skillSlugs: ['diagram_design', 'page_editing', 'writing_style'],
    isDelegate: true,
    // A single hand-drawn SVG easily runs thousands of tokens; match the
    // Pages output budget so a two-diagram task doesn't truncate mid-path.
    params: { temperature: 0.3, max_tokens: 32000 },
    // Guide reads + data lookups + draft writes add up; give it headroom over
    // the flat default.
    memoryConfig: { max_iterations: 25 },
    priority: 100,
  },
  {
    slug: 'presenter',
    // The default before T15 named an install a memory core (a8f94acc1 2026-10-24).
    retiredPromptSha256: ['ca71138469b14d215af40d7549209a1ef91df23fdab8378c5efa6a539cb411ac'],
    name: 'Presenter',
    description:
      'Canvas specialist: schematics, animated explainers, decks, dashboards and posters as live HTML canvases in Present, drawn and checked before it reports.',
    role: 'custom',
    model: BUILDER_AGENT_MODEL,
    envModelVar: 'PRESENTER_MODEL',
    systemPrompt: AGENT_PROMPTS['presenter']!,
    // `present` to author and look (no delete: present-admin stays
    // deliberate), `diagram` for the guides, site profiles and the template
    // look (a P&ID is template data), `files` for source reads and the
    // export, `memory-core` for the data a canvas shows, `circuits` for a
    // circuit traced from the uploaded drawings, `design-guide` for the
    // design rules read before a canvas.
    toolGroupSlugs: ['present', 'diagram', 'circuits', 'files', 'memory-core', 'design-guide'],
    skillSlugs: ['canvas_authoring', 'writing_style'],
    isDelegate: true,
    // A whole canvas is thousands of tokens of HTML, like a hand-drawn SVG.
    params: { temperature: 0.3, max_tokens: 32000 },
    // Each canvas is written, looked at and fixed, plus data lookups.
    memoryConfig: { max_iterations: 25 },
    priority: 100,
  },
  {
    slug: 'remy',
    name: 'Remy',
    description: 'Memory-recall agent — replays past conversations from the archive.',
    role: 'custom',
    model: LIGHT_AGENT_MODEL,
    envModelVar: 'REMY_MODEL',
    systemPrompt: AGENT_PROMPTS['remy']!,
    retiredPromptSha256: [
      // The pre-manifest seed script, 2026-05-23 (the first manifest kept it)
      'c536a6301c8e0350dbdf48c39332ee03009821e2fc15e1716b2384595947d30c',
      // 2026-06-06, before the first tag
      '75dbd14b130af37e9b4758770170186aea60f0610a9e1c261bdb608cd41d1f78',
      // v0.20.43 to v0.232.56
      '02ee12efc47394a2919bc6cc2b16cf6a2055f086c597baf989b076afb1d9baa3',
    ],
    // P6: `replay` (replay_window) + `replay-search` (find_window, Remy's specialty) +
    // `memory-core` for the node lookups it cites.
    toolGroupSlugs: ['replay', 'replay-search', 'memory-core'],
    skillSlugs: [],
    isDelegate: true,
    params: { temperature: 0.2 },
    priority: 100,
  },
  {
    slug: 'researcher',
    name: 'Researcher',
    description: 'Live-web research agent (Perplexity Sonar via OpenRouter).',
    role: 'custom',
    model: WORKHORSE_AGENT_MODEL,
    envModelVar: 'RESEARCHER_MODEL',
    systemPrompt: AGENT_PROMPTS['researcher']!,
    retiredPromptSha256: [
      // The pre-manifest seed script, 2026-05-23 (the first manifest kept it)
      'c1ae2dc1f2e0304bc2211b87446a5d1a4f12343852b5d6ff9bacfd45d78da079',
      // 2026-06-06 and 06-07, before the first tag
      'c3037c459650a03bc734443d403a003b014f32144de2a40c73d83193ce877d07',
      '59bdaec554e8d00862695f6aac2b428ef3cefc7e3b49c377ba74c324234efc84',
    ],
    // P6: `research` (web_search) + `memory-core` for the node lookups it cites.
    toolGroupSlugs: ['research', 'memory-core'],
    skillSlugs: [],
    isDelegate: true,
    params: { temperature: 0.3 },
    priority: 100,
  },
  {
    slug: 'curator',
    name: 'Curator',
    description:
      'Model-market analyst — refreshes the curated model pools at /models/pools from live ' +
      'OpenRouter usage rankings, benchmarks, and pricing. Advisory shortlists only; never ' +
      'changes what any agent or worker runs.',
    role: 'custom',
    model: LIGHT_AGENT_MODEL,
    envModelVar: 'CURATOR_MODEL',
    systemPrompt: AGENT_PROMPTS['curator']!,
    retiredPromptSha256: [
      // 2026-08-22: a same-day draft, then v0.232.45 to v0.232.47
      '52c31e9739cf8656aecb2cb3ef9a96c745f574af90647393dcd3b02f1245b2e9',
      '1943dddbadc3ae67b2977286c7a02fd5303b272394aadfc3b9e34507824fa11b',
    ],
    toolGroupSlugs: ['model-curation'],
    skillSlugs: [],
    isDelegate: true,
    params: { temperature: 0.2 },
    priority: 100,
  },
  {
    slug: 'mathematician',
    // The default before T15 named an install a memory core (af128c2d9 2026-07-25).
    retiredPromptSha256: ['32dc0388cc44a9e1e95dbf33ef459432151a5b5632281af631d41722e63888c3'],
    // ⚠ DISPLAY NAME IS JASON'S CALL — "Euler" is the plan's placeholder,
    // chosen to sit alongside Remy / Ledger / Reader. Confirm before release.
    name: 'Euler',
    description:
      'Calculation librarian — transcribes equations out of standards into stored formulas, and audits the ones already there.',
    role: 'custom',
    model: BUILDER_AGENT_MODEL,
    envModelVar: 'MATHEMATICIAN_MODEL',
    systemPrompt: AGENT_PROMPTS['mathematician']!,
    // `formulas` (author + evaluate, no delete) + `calculator` for arithmetic it
    // does itself; `memory-core` to read standards already ingested into the
    // brain, and `files` to read a PDF or sheet the user just uploaded — a
    // transcriber that cannot open its source is useless. NOT `formulas-admin`:
    // deleting a calculation model stays a deliberate human act.
    toolGroupSlugs: ['formulas', 'calculator', 'memory-core', 'files'],
    skillSlugs: ['formula_authoring', 'formula_use', 'tool_grounding'],
    isDelegate: true,
    // Low: transcription is the opposite of a creative task — the failure mode
    // is a plausible invented equation, not a dull one.
    params: { temperature: 0.2 },
    priority: 100,
  },
  {
    slug: 'reader',
    name: 'Reader',
    description:
      'Web page reader — opens a URL and reads its content back as context for the responder.',
    role: 'custom',
    model: READ_WORKER_MODEL,
    envModelVar: 'READER_MODEL',
    systemPrompt: AGENT_PROMPTS['reader']!,
    // Just `web-read` (web_fetch) — a focused page reader, deliberately without
    // the search tiers (that's the Researcher) or memory-core (it works from the
    // URL it's handed, like the Toolsmith works from docs).
    toolGroupSlugs: ['web-read'],
    skillSlugs: [],
    isDelegate: true,
    params: { temperature: 0.3 },
    priority: 100,
  },
  {
    slug: 'toolsmith',
    name: 'Toolsmith',
    description:
      'API integration specialist — reads service docs, authors + tests agent-callable HTTP tools. Reached by delegation (invoke_agent) from the responder, like every specialist — no surface pre-selects it.',
    role: 'custom',
    model: WORKHORSE_AGENT_MODEL,
    envModelVar: 'TOOLSMITH_MODEL',
    systemPrompt: AGENT_PROMPTS['toolsmith']!,
    retiredPromptSha256: [
      // v0.22
      '9360c5256c23df763017c1a07a699d072353c8d2f1f8efcd5315af489ca77376',
      // v0.23 to v0.89
      '6f3e46ddf3240864461fc0350f23eadd67cad370acff2649c7217f648256457b',
      // 2026-06-28, a draft on the way to v0.90
      '3d6c1317b4e9d130e48b15dcd0acd0d37bcce33fa38cfd5e2253acd31fc0e800',
      // v0.90 to v0.205.0
      'b279a20a14a912f996fb11e3139dda266cf51cae5bd0f1edb9e7ced4e0e0a5ad',
      // 2026-07-26, a draft on the way to v0.205.1
      'c186f7b0c8fdbf80a5e663f948423ac74edd5248171133f926b6953ce4db5f21',
      // v0.205.1 to v0.500.35
      '997dc2c657c4e8dd06078bba3643950c1fad53b6c685aa60812c09828998b4b2',
      // 2026-11-07, a draft on the way to the test's wait line
      '2e34ab382d8f2f48b9ae3af6046f0245d2e78ea308ae1b88751f8e4299d5c070',
      // d1491e480 2026-11-07, before T15 named the keys screen Provider keys
      '2d67efcbfe294afd5aa83940f97aa0f804e64654932e1cefe34f6483b5249866',
      // 2947b399f 2026-11-29, before T15 named an install a memory core
      '8b588a64d241deaf6ad3092d5d49dfa8d814d41c254a94100bb42ccfcca0f24b',
    ],
    // `toolsmith` (the api_tool_*/group/grant/web_fetch kit) + `research` so it
    // can locate a service's docs when given only a name. Deliberately NOT
    // memory-core — it works from docs + the registry, not the user's brain.
    toolGroupSlugs: ['toolsmith', 'research'],
    skillSlugs: [],
    isDelegate: true,
    // Doc-reading + author + test loops chew iterations; match Ledger's budget.
    params: { temperature: 0.2, max_tokens: 16000 },
    memoryConfig: { max_iterations: 30 },
    priority: 100,
  },
  {
    slug: 'coder',
    name: 'Brian the Coder',
    description: 'Code + ops specialist (holds the unrestricted terminal).',
    role: 'custom',
    model: CODER_AGENT_MODEL,
    envModelVar: 'CODER_MODEL',
    systemPrompt: AGENT_PROMPTS['coder']!,
    retiredPromptSha256: [
      // The pre-manifest seed script, 2026-05-21 (the first manifest kept it)
      '78d600152edf3c98671b93ea277f96ee0ed2860632bc85ba48f98d57c757f544',
      // v0.20.43 to v0.206.2
      '3ca4c0c7002207978d729050129ef8294436c87a71f5159c6f231a1286ebd745',
      // c7fb8d823 2026-07-27, before T15 named an install a memory core
      '2aaaf2b3e88b326aa7a89f39c0f9fa4c5b6ca41c69dcc71da68b0f8f251324a0',
    ],
    // P6: `terminal` (unrestricted shell) + `sandboxes` (contained shell) +
    // `files` + `memory-core`.
    toolGroupSlugs: ['terminal', 'sandboxes', 'files', 'memory-core'],
    skillSlugs: ['mantle-ops', 'sandbox-work'],
    isDelegate: true,
    params: { temperature: 0.2 },
    priority: 100,
  },
  {
    slug: 'appsmith',
    name: 'Appsmith',
    description:
      "Mini-app builder — writes real TSX against the app's shadcn UI + theme, bundles with esbuild, renders in a sandbox; backs the /apps Assist panel.",
    role: 'custom',
    model: BUILDER_AGENT_MODEL,
    envModelVar: 'APPSMITH_MODEL',
    systemPrompt: AGENT_PROMPTS['appsmith']!,
    retiredPromptSha256: [
      // v0.31.7 to v0.38.0
      'be5e344335df997de71410b165c5c4601f2a98e146059f72cf2f665e1cd25b1b',
      // 2026-06-23, two drafts on the way to v0.38.1
      'abc211b899a0b7cc58be2e5118f5fe7333441af0023a4cf049bba1196e318d47',
      '1eaa5a31ad6f988cd82bf52b97d6f341204f07a161062465d93ce82d4edaec13',
      // v0.38.1 to v0.234.3
      'd21ca10d528ec474d055866ea3e31ba754385e7512cff524fd3316114ef9b6ac',
    ],
    // `apps` (authoring) + `app-admin` (delete/publish) reassemble the full
    // APP_TOOL_SLUGS set; `files`/`memory-core` for source reads + lookups;
    // `delegation` so it can hand data-tool work to the toolsmith; `research`
    // (web_search + web_fetch) so it can look up library/API docs while coding.
    // `diagram`: the template data contract (diagram_guide) and a look at it
    // (diagram_render) for an app that draws a flow or a P&ID.
    toolGroupSlugs: [
      'apps',
      'app-admin',
      'files',
      'memory-core',
      'delegation',
      'research',
      'diagram',
      // The design rules read before a build (docs/design-guide/).
      'design-guide',
    ],
    skillSlugs: ['app_authoring'],
    isDelegate: true,
    params: { temperature: 0.2, max_tokens: 32000 },
    // Codegen → build → read-errors → fix loops chew iterations. delegate_to
    // toolsmith: Appsmith doesn't author HTTP tools, it delegates that. This
    // edge works even when Appsmith itself runs as a delegate (responder →
    // appsmith → toolsmith): toolsmith is a TERMINAL specialist, which is the
    // one depth-3 shape the invoke_agent guards allow (MAX_TERMINAL_EDGE_DEPTH).
    memoryConfig: { max_iterations: 30, delegate_to: ['toolsmith'] },
    priority: 100,
  },
  {
    slug: 'team-responder',
    name: 'Team Responder',
    description:
      "Permission-limited responder for the member chat (member logins chat with it in the assistant dock): read-only itself, it hands a diagram, a canvas or an app to Draftsman, Presenter or Appsmith, which work with the member's own rights. Never appears in the owner's Conversations inbox and is never a delegate.",
    role: 'custom',
    model: WORKHORSE_AGENT_MODEL,
    envModelVar: 'TEAM_RESPONDER_MODEL',
    systemPrompt: AGENT_PROMPTS['team-responder']!,
    // The defaults this prompt shipped with before: the 1:1 portal chat, the
    // forum, the member chat that filed change requests with
    // team_request_create (retired with builtins-team.ts), and the first
    // member-chat default. A brain whose prompt is still one of them gets the
    // current prompt on upgrade.
    retiredPromptSha256: [
      '60f5262a299ecaefe17696d89fba1234cf03d76de1283aed8c61f62d2cb305b1',
      '3cc6514ff02f41ae7c32bc2bca326b764440ebbadd39ff23a883d4c1da074841',
      '1bfb73a81b0513e88302a9c3d6b27dc0b05a083a8a3eab31a6758acb188889ab',
      '8b0afadf564ea0e8ea3880091aee3ba48209371434604235182cc695ef81531e',
      // 2026-10-11 to v0.400.12, read-only with no hand-off (before workspace delegation).
      '46d7a49616d0cf4539668cd2305f8b97d050a9c1e833482b82f4a6d00973ca03',
      // 2026-10-26 to file_sql: read what it finds, with no file's rows named.
      'b9f8898727be77b8b311b1bccf5f3c6a1c5f21a93184ea08cb8ea3ec1d44b871',
      // 74e9823e5 2026-11-04, before T15 named an install a memory core
      '829c0e9447ed3f23b4bd53c040e5664ebc88ad30d596a00d5dd119e1ba71eaf5',
    ],
    // `team-read` is the bulk of its surface (see that group's description for
    // the exclusion rationale). `formulas-eval` is the one addition, and it
    // holds to the same posture: non-private reads of the owner's calculation
    // models plus `formula_evaluate`, which is pure arithmetic — no write, no
    // I/O, no model. A member asking "what's the release rate at 300 psi" gets
    // a number with its derivation; authoring stays owner-side.
    // Not a delegate, no assist surface — it is resolved explicitly by the team
    // turn pipeline and nothing else. `delegation`: its own surface stays read-only, and it hands a drawing,
    // a canvas or an app to the workspace delegates (delegate_to below,
    // WORKSPACE_DELEGATE_SLUGS), which run with the member's own rights in
    // its workspace. Granted ONCE to an existing brain's responder
    // (reconcileWorkspaceDelegation), so an owner's removal sticks: the
    // specialist union leaves this group out for it.
    // `translate` (owner's decision, 2026-11-19): a member asks for an item
    // in their language; it reads only what the member reads, and a saved
    // copy is the member's own create with the member's rights (a turn with
    // no member signed in saves nothing). It spends, so an existing brain's
    // responder gets it once (reconcileWorkspaceDelegation) and an owner's
    // removal sticks.
    toolGroupSlugs: ['team-read', 'team-read-admin', 'formulas-eval', 'delegation', 'translate'],
    // `visual_answers` rides on the `show_image` grant in `team-read`: the
    // documents a team shares are full of extracted diagrams and screenshots,
    // and describing one when it could be shown is the weaker answer on the
    // member surfaces exactly as it is on the owner's. The skill's page-authoring
    // and generate_image paragraphs are inert here — this responder holds
    // neither tool, and `tool_grounding` already forbids claiming what it
    // cannot do.
    skillSlugs: [
      'tool_grounding',
      'chat_writing',
      'formula_use',
      'visual_answers',
      'writing_style',
    ],
    // The tool map (the product audit, owner 2026-11-29): its role is
    // `custom`, so with no setting it ran on the full list, every granted
    // schema on each round. The map names them all in one cached block.
    params: { temperature: 0.4, max_tokens: 16000, tool_loading: 'map' },
    // No owner-personal context: inject_journal AND inject_working_notes OFF
    // (the identity context is the OWNER's self-knowledge, the working notes
    // are the owner's agents' internal learning). History comes from the
    // member's team thread, loaded by the team context loader: history_limit
    // budgets that window. Digests are on (the memory audit of 2026-11-28): a digest
    // is of one login's own thread with this agent and is read for that
    // login only (migration 0269), so a member never gets the owner's, nor
    // another member's. With 0 a member's chat had no memory past the
    // history window.
    memoryConfig: {
      history_limit: 20,
      digest_limit: 3,
      fact_limit: 10,
      content_hit_limit: 5,
      chunk_limit: 8,
      inject_journal: false,
      inject_working_notes: false,
      // The workspace delegates (owner decision 2026-10-26); a fresh install
      // seeds them, an existing brain gets them once
      // (reconcileWorkspaceDelegation). The reconcile never re-syncs
      // delegate_to (syncSpecialistDefs keeps the live list).
      delegate_to: [...TOOLS_WORKSPACE_DELEGATE_SLUGS],
      max_iterations: 15,
    },
    priority: 100,
  },
  {
    // The default runner-queue WORKER agent (docs/runs.md "Workers + audits").
    // A TEMPLATE, not a resident process: each `worker_invoke` run item spawns a
    // fresh agent turn from this row (model, kit, instructions). It is never
    // chattable, never a delegate, and holds no assist surface — the run engine
    // instantiates it, nothing else. Its definition constants live in
    // @mantle/runs (packages/runs/src/worker.ts) so the template stays
    // single-sourced across the manifest and the engine's lazy
    // `ensureWorkerAgent` fallback (which finds this seeded row on brains that
    // have reconciled). role 'worker'; model = the 'inherit' sentinel (run on
    // the responder's model/provider/key at execution time — the default,
    // structural-not-cost-arbitrage win); tool GROUPS ('memory-core') carry the
    // propose-don't-mutate read/search kit (no write groups, no run tools, no
    // delegation — also enforced by executing at delegation depth 2).
    slug: DEFAULT_WORKER_SLUG,
    name: 'Worker agent',
    description:
      'Default runner-queue worker: executes delegated run steps and returns evidence-bearing proposals. Duplicate and set a cheaper model to opt into cost arbitrage.',
    role: 'worker',
    model: WORKER_MODEL_INHERIT,
    systemPrompt: WORKER_SYSTEM_PROMPT,
    toolGroupSlugs: [...WORKER_TOOL_GROUP_SLUGS],
    skillSlugs: [],
    // Focused evidence-gathering: low temperature. (Worker turns read
    // agents.params for the LLM call; memoryConfig is not consulted for a
    // worker turn, so it is left at the default {}.)
    params: { temperature: 0.3 },
    priority: 100,
  },
  // The edition's entries (edition.ts, docs/editions.md): none in base.
  ...EDITION_MANIFEST.agents,
];

// ── Workers ──────────────────────────────────────────────────────────────────

// One OpenRouter key powers everything; DEFAULT_WORKER_MODEL (Gemini Flash
// Lite) is the cheap multimodal workhorse behind the indexing pipeline +
// document/vision. Voice
// (tts/stt) runs on the OpenRouter route by default and UPGRADES to a dedicated
// xAI route when the user has an xAI key (the proven grok path). These models +
// params are the single source — onboarding and reconcile both seed from here
// (see resolveWorkerRoute + seedManifestWorkers). The tts `voice` is the female
// default ('ara' = voiceForGender('female')); the personality step retunes it.
/** Heartbeats every provisioned brain gets. Create-only — see ManifestHeartbeat.
 *
 *  Deliberately ONE entry. A heartbeat is recurring LLM spend that the user did
 *  not ask for on the day it fires, so the bar for adding another is: it must
 *  watch something the user cannot reasonably watch themselves, and it must be
 *  silent unless that thing has actually moved. */
export const MANIFEST_HEARTBEATS: readonly ManifestHeartbeat[] = [
  {
    slug: 'brain_health',
    name: 'Memory core health',
    description:
      'Weekly: corpus capacity against the split policy, plus a retrieval-quality eval. Silent unless something needs attention.',
    skillSlug: 'brain_health_check',
    requiresToolGroup: 'brain-health',
    scheduleKind: 'interval',
    // Weekly. Capacity moves over months and retrieval drift over weeks, so
    // anything tighter spends more than it learns.
    everyMinutes: 10_080,
    // ±6h so a fleet of brains does not stampede the same OpenRouter minute.
    jitterMinutes: 360,
    minIdleMinutes: 15,
    quietHours: { from: '22:00', to: '07:00' },
    cooldownMinutes: 60,
  },
];

export const MANIFEST_HEARTBEAT_SLUGS: readonly string[] = MANIFEST_HEARTBEATS.map((h) => h.slug);

const SHIPPED_WORKERS: readonly ManifestWorker[] = [
  {
    kind: 'extractor',
    name: 'Extractor',
    required: true,
    provider: 'openrouter',
    model: FACT_WORKER_MODEL,
    params: { extract_facts: true },
  },
  {
    kind: 'summarizer',
    name: 'Summarizer',
    required: true,
    provider: 'openrouter',
    model: DEFAULT_WORKER_MODEL,
  },
  {
    kind: 'reflector',
    name: 'Reflector',
    required: true,
    provider: 'openrouter',
    model: READ_WORKER_MODEL,
  },
  {
    kind: 'document',
    name: 'Document reader',
    required: true,
    provider: 'openrouter',
    model: READ_WORKER_MODEL,
  },
  {
    kind: 'vision',
    name: 'Read images',
    required: false,
    provider: 'openrouter',
    model: VISION_WORKER_MODEL,
  },
  // Scan reader: reads every scanned page of a PDF book (docs/ai-workers.md,
  // "The Scan reader"), with OpenRouter's mistral-ocr; no local OCR first,
  // no vision backup (owner decisions 2026-11-19). REQUIRED: it reaches
  // existing brains on upgrade. A brain with no OpenRouter key gets none,
  // and its scanned book pages stay unread, said so in the file's status.
  {
    kind: 'scan_reader',
    name: 'Scan reader',
    required: true,
    provider: 'openrouter',
    model: SCAN_READER_MODEL,
  },
  // Reranker: orders the passages a search found, after the fused list and
  // before the context takes its top passages (packages/search rerank.ts,
  // docs/ai-workers.md, "The Reranker"). ON by default (owner, 2026-11-30:
  // the brain ships in its premium state): `required` seeds it on a fresh
  // brain and on an existing one at its next upgrade (with an OpenRouter
  // key). An admin turns it off by disabling the row; the upgrade never
  // switches a disabled row back on. It spends only when a search runs;
  // any failure keeps the search's own order.
  {
    kind: 'reranker',
    name: 'Reranker',
    required: true,
    provider: 'openrouter',
    model: RERANKER_MODEL,
    params: { pool: 30, timeout_ms: 1500 },
  },
  // DocLang reader: reads one page picture into one DocLang document, for the
  // Agent pdf-doclang-read (on demand only; docs/ai-workers.md, "The DocLang
  // reader"). OFF and optional: an existing brain gets none, and a fresh one
  // gets a switched-off row only when it holds a `custom` key. Its route is
  // the owner's own OpenAI-compatible endpoint (a Base URL and a key), set
  // by hand. A brain with no enabled row runs nothing.
  {
    kind: 'doclang_reader',
    name: 'DocLang reader',
    required: false,
    enabled: false,
    provider: 'custom',
    model: DOCLANG_READER_MODEL,
  },
  {
    kind: 'image_gen',
    // Nano Banana 2.1, the reference box's model (a stable id, not a
    // `-preview`). Verified against the live OpenRouter catalog 2026-11-19.
    name: 'Image generation',
    required: false,
    provider: 'openrouter',
    model: 'google/gemini-nano-banana-2.1',
  },
  {
    kind: 'tts',
    name: 'Assistant voice',
    required: false,
    provider: 'openrouter',
    model: 'x-ai/grok-voice-tts-1.0',
    params: { voice: 'ara', format: 'mp3' },
    altKeyService: 'xai',
    altProvider: 'xai',
    altModel: 'grok-voice-latest',
    altParams: { voice: 'ara', format: 'mp3' },
  },
  {
    kind: 'stt',
    name: 'Transcribe voice',
    required: false,
    provider: 'openrouter',
    model: 'openai/gpt-4o-transcribe',
    params: { language: 'en' },
    altKeyService: 'xai',
    altProvider: 'xai',
    altModel: 'grok-stt',
    altParams: { language: 'en' },
  },
  // Web search tiers (Perplexity Sonar via OpenRouter). The researcher's
  // `web_search` uses the cheap/fast tier; `web_search_pro` the stronger one.
  {
    kind: 'search',
    name: 'Web search',
    required: false,
    provider: 'openrouter',
    model: 'perplexity/sonar',
  },
  {
    kind: 'search_advanced',
    name: 'Deep web search',
    required: false,
    provider: 'openrouter',
    model: 'perplexity/sonar-pro',
  },
  // Narrator — restyles the live turn "thought trail" status into the assistant's
  // voice. A BASELINE worker: required so it auto-seeds on fresh onboarding AND
  // reaches existing brains on upgrade (the reconcile's requiredOnly pass). Same
  // cheap/fast workhorse model as the indexing workers. It isn't part of the
  // indexing pipeline, and if it's ever missing the runtime falls back to the
  // summarizer — so narration degrades gracefully. Verbosity (phrase → sentence →
  // paragraph) is tuned via the worker's system prompt + max_tokens in Settings →
  // AI workers, not here.
  {
    kind: 'narrator',
    name: 'Narrator',
    required: true,
    provider: 'openrouter',
    model: DEFAULT_WORKER_MODEL,
  },
  // Translator: the `translate` tool's model (text or an item into a
  // language). Required, so it reaches existing brains on upgrade: it costs
  // nothing until someone calls the tool (no trigger starts it). Without one
  // the tool falls back to the summarizer. The model is the owner's
  // (2026-11-19): the fallback runs a part only when the primary fails it,
  // the high model only for a call that asks `quality: 'high'`; never a
  // second pass. All three are closed lab models (owner, 2026-11-24: no
  // default sends client text to a third-party host). Endpoints checked
  // 2026-11-24, none with an expiration date: Gemini 3.1 Flash Lite on
  // Google and Google AI Studio; GPT-6 Luna on OpenAI, Azure and Amazon
  // Bedrock; Claude Sonnet 5.5 on Anthropic, Claude Platform on AWS,
  // Google, Azure and Amazon Bedrock. The fallback is another lab than
  // either model it backs, so a refusal (`content_filter`) is not met
  // again by the same lab. Live check 2026-11-24, 6 short passages in 3
  // language pairs: every model finished each one; Luna costs about what
  // the Mistral Small fallback did, Sonnet about 1.5 to 2 times the Mistral
  // Medium high model (docs/ai-workers.md).
  {
    kind: 'translator',
    name: 'Translator',
    required: true,
    provider: 'openrouter',
    model: 'google/gemini-3.1-flash-lite',
    params: {
      fallback_model: 'openai/gpt-6-luna',
      high_model: 'anthropic/claude-sonnet-5.5',
    },
  },
  // Suggester: proposes one follow-up question after a completed turn (the
  // accept-with-Enter chip above the chat composer). OPTIONAL: fresh onboarding
  // seeds it; existing brains fall back to the narrator, then the summarizer,
  // so the feature works everywhere and an operator adds a dedicated worker
  // only to tune it. The feature itself is off by default per agent
  // (agents.params.suggest_follow_up), so seeding this worker costs nothing.
  {
    kind: 'suggester',
    name: 'Follow-up suggester',
    required: false,
    provider: 'openrouter',
    model: FACT_WORKER_MODEL,
  },
  // Decider: the typed-decision model (TypeSafe Jev) behind `decide()` in
  // @mantle/decisions. Since 2026-09-24 a fresh brain ships it ON with every
  // built use live: the whole fleet ran that way first (Jason's call, the
  // pilots' full-range test), and the Journal tiers need journal_recall to
  // pick an agent's rules (similarity alone finds 15-49% of them).
  // `required: false` keeps it off EXISTING brains on upgrade: an optional
  // worker is seeded at onboarding only, so switching an existing brain on
  // stays an operator act (worker enabled + params.uses). model_routing is
  // not built. The state sent to it leaves the box (OpenRouter → TypeSafe);
  // `zdr` asks for zero-data-retention routing on every call. Without an
  // OpenRouter key every use falls back to its old path. docs/decisions.md.
  {
    kind: 'decider',
    name: 'Decider (typed decisions)',
    required: false,
    enabled: true,
    provider: 'openrouter',
    model: '~typesafe/jev-latest',
    params: {
      zdr: true,
      timeout_ms: 1500,
      defer_below: 0.6,
      act_alone_at: 0.9,
      uses: {
        passage_scoring: { enabled: true, mode: 'live', threshold: 1.5 },
        delegation_hint: { enabled: true, mode: 'live' },
        context_pruning: { enabled: true, mode: 'live', threshold: 1.0 },
        version_grouping: { enabled: true, mode: 'live', threshold: 0.9 },
        fact_add_prefilter: { enabled: true, mode: 'live' },
        history_recall: { enabled: true, mode: 'live', threshold: 1.0 },
        journal_recall: { enabled: true, mode: 'live', threshold: 1.5 },
        rule_reconcile: { enabled: true, mode: 'live', threshold: 0.8 },
        // New (2026-11): measured in shadow first. The answer is stored in
        // the file's database and not used until this is set to live.
        pdf_kind: { enabled: true, mode: 'shadow' },
        // New (2026-11-19): is the Scan reader's text of a scanned book page
        // faithful to the page picture? LIVE at 0.5 (owner decision
        // 2026-11-19): a read it rejects is stored as unread, never as
        // text; with no answer the free checks decide (docs/decisions.md).
        scan_read_check: { enabled: true, mode: 'live', threshold: 0.5 },
        model_routing: { enabled: false, mode: 'shadow' },
      },
    },
  },
  // The edition's entries (edition.ts, docs/editions.md): none in base.
  ...EDITION_MANIFEST.workers,
];

// ── The settings pack ────────────────────────────────────────────────────────
//
// A customer's settings, read from a folder on the box at boot (pack.ts,
// docs/editions.md "The settings pack"). Its lists come after the base and
// edition entries above, so every reader of the MANIFEST_* lists below (the
// seed, the boot reconcile, the config checker, the integrity check) treats
// them as manifest entries. A pack loads whole or not at all.

/**
 * Tool slugs that exist as real handlers but are registered OUTSIDE the static
 * BUILTIN_TOOLS array (heartbeat controls register only in the agent process via
 * @mantle/runtime/heartbeats). The validator treats these as known so a future manifest
 * entry referencing them doesn't false-fail; none are referenced today. Read
 * off the heartbeat definitions, never named here: their data module
 * (heartbeats/specs.ts), so this data module loads no heartbeat runtime.
 */
export const KNOWN_EXTERNAL_TOOL_SLUGS: readonly string[] = HEARTBEAT_TOOL_SPECS.map((d) => d.slug);

/** Every tool a base or edition tool group may hold, before the pack. */
const SHIPPED_TOOL_SLUGS: ReadonlySet<string> = new Set<string>([
  // mcpOnly builtins are deliberately absent: a manifest tool group naming one
  // would be granting an agent the owner's own operator controls, so the drift
  // test should fail on it rather than wave it through.
  ...BUILTIN_TOOLS.filter((t) => !t.mcpOnly).map((t) => t.slug),
  // The control_* tools, registered on a Control Center only (none elsewhere).
  ...controlTools().map((t) => t.slug),
  // The edition's tools (edition.ts in @mantle/tools): none in base.
  ...editionTools()
    .filter((t) => !t.mcpOnly)
    .map((t) => t.slug),
  ...KNOWN_EXTERNAL_TOOL_SLUGS,
  ...SHIPPED_HTTP_TOOLS.map((t) => t.slug),
]);

/** This box's settings pack: `state` none, loaded or refused, and what it
 *  adds (box_status shows it). */
export const EDITION_PACK = loadEditionPack({
  recallMapKeys: new Set(SHIPPED_RECALL_MAPS.map((m) => m.key)),
  skillSlugs: new Set(SHIPPED_SKILLS.map((s) => s.slug)),
  toolGroupSlugs: new Set(SHIPPED_TOOL_GROUPS.map((g) => g.slug)),
  agentSlugs: new Set(SHIPPED_AGENTS.map((a) => a.slug)),
  workerKinds: new Set(SHIPPED_WORKERS.map((w) => w.kind)),
  toolSlugs: SHIPPED_TOOL_SLUGS,
});

export const MANIFEST_RECALL_MAPS: readonly ManifestRecallMap[] = [
  ...SHIPPED_RECALL_MAPS,
  ...EDITION_PACK.lists.recallMaps,
];
export const MANIFEST_SKILLS: readonly ManifestSkill[] = [
  ...SHIPPED_SKILLS,
  ...EDITION_PACK.lists.skills,
];
export const MANIFEST_HTTP_TOOLS: readonly ManifestHttpTool[] = [
  ...SHIPPED_HTTP_TOOLS,
  ...EDITION_PACK.lists.httpTools,
];
export const MANIFEST_TOOL_GROUPS: readonly ManifestToolGroup[] = [
  ...SHIPPED_TOOL_GROUPS,
  ...EDITION_PACK.lists.toolGroups,
];
export const MANIFEST_AGENTS: readonly ManifestAgent[] = [
  ...SHIPPED_AGENTS,
  ...EDITION_PACK.lists.agents,
];
export const MANIFEST_WORKERS: readonly ManifestWorker[] = [
  ...SHIPPED_WORKERS,
  ...EDITION_PACK.lists.workers,
];

/**
 * Every slug the manifest OWNS — the product-owned skill universe. The reconcile
 * uses it to converge an agent's skill links: a slug in here that an agent no
 * longer carries in the manifest is a RETIRED default (detach it), while a slug
 * NOT in here is operator-authored (never touched). See reconcile-util's
 * convergeManifestSkills + ./CLAUDE.md.
 */
export const MANIFEST_SKILL_SLUGS: ReadonlySet<string> = new Set(
  MANIFEST_SKILLS.map((s) => s.slug),
);

/** Slugs of the seeded HTTP tools — known to the manifest the same way builtin
 *  slugs are, so a tool group may bundle them without tripping the drift test. */
export const MANIFEST_HTTP_TOOL_SLUGS: readonly string[] = MANIFEST_HTTP_TOOLS.map((t) => t.slug);

// ── Derived selectors (single computation; kills the duplication) ────────────

/** The persona agent's manifest entry — the template onboarding builds the
 *  generalist from (model/params/memoryConfig/tool groups). Its PROMPT is the
 *  one overlay: generated from the persona bank + the personality step. */
export const PERSONA_MANIFEST = MANIFEST_AGENTS.find((a) => a.isPersona)!;

/** Slug of the persona agent (the delegation entry point). */
export const PERSONA_SLUG = PERSONA_MANIFEST.slug;

/** The persona's default tool grant (P6: pure tool GROUPS — the generalist's
 *  whole capability). Onboarding seeds a fresh persona with exactly these. */
export const PERSONA_TOOL_GROUP_SLUGS: readonly string[] = PERSONA_MANIFEST.toolGroupSlugs ?? [];

/**
 * The content-kind groups every workspace's assistant holds, not only the
 * Admin workspace's persona (owner rule 2026-10-26: Present is a workspace
 * content kind of its own, and the agents of a user who may write canvases
 * may write them too). The boot reconcile adds them to the assistant of
 * every workspace (reconcileAssistantContentKinds), where the persona
 * reconcile reaches Admin's alone. Add-only; never an adminOnly group
 * (manifest.test.ts); never a group with a delete or a tool that spends:
 * the rights come from the turn's login (row rules), not the group.
 */
export const ASSISTANT_CONTENT_KIND_GROUPS: readonly string[] = ['present-read', 'present'];

/**
 * The specialists a workspace turn may delegate to (owner decision
 * 2026-10-26): Draftsman, Presenter and Appsmith. The one list lives with the
 * delegation gateway in @mantle/tools (invoke-agent-guards.ts), which
 * enforces it at the call; re-exported here as the manifest's name for it
 * and pinned in manifest.test.ts (each a shipped delegate specialist with
 * no adminOnly group, and toolsmith not among them).
 */
export const WORKSPACE_DELEGATE_SLUGS: readonly string[] = TOOLS_WORKSPACE_DELEGATE_SLUGS;

/** The group that holds invoke_agent: what a workspace assistant is granted,
 *  once, with the workspace delegates (reconcileWorkspaceDelegation). */
export const WORKSPACE_DELEGATION_GROUP = 'delegation';

/** The agents the persona delegates to (memory_config.delegate_to). */
export const DELEGATE_SLUGS: readonly string[] = MANIFEST_AGENTS.filter((a) => a.isDelegate).map(
  (a) => a.slug,
);

/** The set of tool slugs the manifest is allowed to reference: builtins, the
 *  runtime-only externals, and the seeded HTTP tools (so a group may bundle
 *  mapbox_* without false-failing the drift test), the pack's included. */
export const KNOWN_TOOL_SLUGS: ReadonlySet<string> = new Set<string>([
  ...SHIPPED_TOOL_SLUGS,
  ...EDITION_PACK.lists.httpTools.map((t) => t.slug),
]);

/** Slugs of every manifest tool group (the set an agent may reference). */
export const KNOWN_TOOL_GROUP_SLUGS: ReadonlySet<string> = new Set<string>(
  MANIFEST_TOOL_GROUPS.map((g) => g.slug),
);

export const SYSTEM_MANIFEST = {
  skills: MANIFEST_SKILLS,
  toolGroups: MANIFEST_TOOL_GROUPS,
  httpTools: MANIFEST_HTTP_TOOLS,
  agents: MANIFEST_AGENTS,
  workers: MANIFEST_WORKERS,
} as const;
