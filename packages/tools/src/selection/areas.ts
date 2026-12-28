/**
 * Tool AREAS: the first word of a tool's slug (`page` for `page_block_update`).
 * The tool map (map.ts) writes one line per area, and this is the one short
 * gloss each line carries: what the area is about, in the brain's own words.
 * On the 2026-10-31 bench a names-only map lost right first tools; with these
 * glosses it matched deferred loading.
 *
 * The one field for them, kept beside the flows (flows.ts), not in the system
 * manifest: the tool loop that renders the map runs in @mantle/runtime, which
 * cannot reach server/web. Brain-authored, never tool-authored, so a remote
 * tool (MCP, OpenAPI, recipe) never writes a gloss. An area with two or more
 * granted tools outside the core needs one (areas.test.ts).
 */
import { CONTROL_CENTER_SWITCH, editionFeature } from '@mantle/config';

export const TOOL_AREA_GLOSSES: Readonly<Record<string, string>> = {
  access: 'who reads a memory core item: its grants and workspaces',
  agent: 'agents: list them, grant tool groups, set thinking effort',
  ai: 'AI workers: the background models that summarize, read, speak and embed',
  api: 'HTTP tools, their docs and usage skills, the key vault',
  app: 'mini apps: source, build, publish, snapshots, git bundles, own databases, timers',
  bulletin: "a workspace's front page: its cards and settings",
  circuit: 'piping circuits traced from uploaded drawings',
  code: "a mini app's source files: view, search, edit, insert, undo, compare versions",
  contact: 'people in the contacts list, also the email allowlist',
  // The control_* tools are an edition's, on a Control Center only
  // (docs/control-center.md): the area has its words here, as every area has.
  ...(editionFeature(CONTROL_CENTER_SWITCH)
    ? { control: 'a Control Center: the fleet user ban across linked boxes' }
    : {}),
  diagram: 'diagrams and charts: types, guides, render',
  draw: 'whiteboard drawings',
  email: "the owner's email: list, read, send",
  entity: 'people, companies and things in the knowledge graph',
  event: 'calendar events and reminders',
  extraction: 'how many files the box extracts at once, books apart, and for how long',
  gateway: 'the service gateway: the box services it routes to, and its calls',
  sync: 'linked mailboxes, calendar feeds, Microsoft accounts and drives',
  file: 'uploaded files: create, copy, move, rename',
  folder: 'folders that hold files and pages; the notes tree is `tree`',
  formula: 'saved formulas and calculations',
  journal: "first-person journal entries about the owner's life",
  kb: "a workspace's knowledge base: read it, search in it, lay out its sections",
  location: 'saved places, distances, places nearby',
  messenger: 'chats with people: direct chats, groups, send, read',
  model: 'model catalog with prices, and the curated model pools',
  node: 'share or unshare any item by a public link',
  note: 'quick notes',
  openrouter: 'model market data: rankings, benchmarks, task share',
  page: 'rich documents: drafts, blocks, commit, share',
  pdf: 'print to PDF, work on PDF files',
  peer: 'other memory cores linked to this one: link, ask, search, call their tools',
  shared: 'workspaces another box shares with the user: list, search and read them',
  pending: 'tool calls waiting for approval: list, read, reject',
  pipeline: 'the pipelines that read files into their databases: list, set, test, re-read',
  present: 'Present canvases: decks, dashboards, schematics',
  recall: "Recall memory maps and the owner's prompts",
  recipe: 'new tools composed from existing tools',
  run: 'long background runs: plan, state, cancel, audit; server shell commands',
  sandbox: 'isolated Linux sandboxes: create, run commands, move files',
  service: "the box's optional services: list them, switch one on or off",
  table: 'typed tables, or database grids: rows, columns, queries',
  task: 'tasks and to-dos',
  telegram: "Telegram messages in the user's own paired chats",
  tool: 'tool groups, and the tools a recipe can use',
  tree: 'the notes tree: its folders and where items sit',
  update: 'the box-wide update notice, and how the assistant behaves with the user',
  user: "a login's sign-in email and its company sign-in link",
  web: 'web search, page fetch, crawl or map a site',
  workspace: 'who sits in a workspace, and the linked boxes it reads',
  worker: 'worker groups, or panels, for background runs',
};
