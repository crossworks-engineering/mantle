# Connecting Claude to your Mantle (MCP)

How to wire claude.ai, Claude Desktop or Claude Code onto your Mantle so
Claude can search your memory core, read mail, manage tasks/notes/events, walk the
entity graph, and answer Telegram, using the bundled MCP server. The user-facing
steps are in [`guide/07-api/01-connect-claude.md`](./guide/07-api/01-connect-claude.md);
this page is the developer detail.

**What this is (and isn't).** The MCP server is a **tool surface**, not a
chat channel: raw, persona-less access to your data, the same tools an agent
can be granted (the list is built by `registerMantleTools` in
[`packages/mcp-core/src/build-server.ts`](../packages/mcp-core/src/build-server.ts)),
including the full Toolsmith set (`api_tool_*`, `web_fetch`,
groups + grants), so a Claude Code session can read a service's API docs and
author/test/deploy new agent tools on your own subscription instead of
Mantle's metered key. See [`toolsmith.md`](./toolsmith.md). A conversation you have in Claude Desktop does _not_ enter the
unified conversation stream ([`conversation.md`](./conversation.md)), your
in-app assistant won't "remember" the chat itself. But everything Claude
_writes_ through it (a note, a task, a memory) is a real memory core write: the
extractor ingests, embeds, and indexes it like any other content. Logging a
`journal` from Claude Desktop literally teaches your in-app assistant who you
are.

## Two transports

Both register the same tools from `@mantle/mcp-core`, so they cannot drift.

|                | Remote connector (HTTP)                                                                                                                                           | Local process (stdio)                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Entry          | `https://<your host>/api/mcp` ([`route.ts`](../server/web/app/api/mcp/route.ts))                                                                                  | [`server/mcp`](../server/mcp/src/server.ts), spawned by the client    |
| Turned on by   | **Settings > MCP > Remote MCP connector**. Off by default; while off the endpoint answers 404.                                                                    | Nothing. The client spawns the process.                               |
| Auth           | OAuth sign-in and consent. A missing or bad token gets a 401 that points the client at the authorization server.                                                  | None. Whoever can spawn the process has the owner's full data access. |
| Who it acts as | The login that signed in, each call in that login's workspaces; Admin tools only where it is in the Admin workspace ([`mcp-as-a-login.md`](./mcp-as-a-login.md)). | The owner.                                                            |
| Reach          | claude.ai, Claude Desktop, Claude Code, phones                                                                                                                    | Claude Desktop and Claude Code, local or over SSH                     |
| Limits         | Rate limited per IP and per login. `run_terminal` off unless `MANTLE_MCP_TERMINAL=1`.                                                                             | `run_terminal` on unless `MANTLE_MCP_TERMINAL=0`.                     |

Use the remote connector unless you need a client with no network path to the
box. Never wrap the stdio server in your own network listener: it has no auth
layer of its own. The SSH shape below keeps your SSH key as the whole auth layer.

Owner resolution for stdio: with a single `auth.users` row (the normal
self-hosted state) the server scopes to it automatically. Multiple rows → set
`ALLOWED_USER_ID` in the env the server reads; it validates the UUID exists
at boot.

## Pick your shape

### Remote connector (the usual shape)

Needs the box on a domain with HTTPS and `MANTLE_PUBLIC_URL` set to it.

1. In Jackdaw, **Settings > MCP**: turn on **Remote MCP connector**, copy the
   **Connector URL**, press **Check endpoint**.
2. claude.ai or Claude Desktop: **Settings > Connectors > Add custom
   connector**, paste the URL, sign in and approve.
3. Claude Code: `claude mcp add --transport http --scope user mantle https://mantle.example.com/api/mcp`,
   then `/mcp` inside Claude Code to sign in.

Connected clients are listed under **Settings > MCP**, each with **Disconnect**.

### Local process (stdio)

The command Claude spawns depends on where your Mantle runs. Three shapes:

### A. Dev checkout on the same machine

The dev stack (`bun run start`) already launches the MCP server for Claude
Code in the repo; for Claude Desktop point it at the same entry:

```json
{
  "mcpServers": {
    "mantle": {
      "command": "bun",
      "args": ["run", "--silent", "--cwd", "/path/to/mantle/server/mcp", "start"]
    }
  }
}
```

Requires the local stack up (Postgres, and the local embedder for semantic
search, a failed embed degrades `search` to keyword-only, not an error).
The server runs on Bun, so `bun` must be on the `PATH` the desktop app starts
with (`~/.bun/bin` is often not): set it in the entry's `env` if it is not.

### B. Docker stack on the same machine

The production image keeps the full workspace and Bun by design, so the
server runs inside the existing `mantle_web` container, no extra install:

```json
{
  "mcpServers": {
    "mantle": {
      "command": "docker",
      "args": ["exec", "-i", "mantle_web", "pnpm", "-C", "server/mcp", "start"]
    }
  }
}
```

The container's own env supplies the DB / object store / embedder routes.

### C. Remote server over SSH (the production shape)

Same as B, reached through SSH. Needs: key-based SSH login to the box, and
your user in the `docker` group there. Put an alias in `~/.ssh/config` so
the config stays readable:

```
Host my-mantle
  HostName mantle.example.com
  User cwe
  IdentityFile ~/.ssh/id_ed25519
```

```json
{
  "mcpServers": {
    "mantle": {
      "command": "ssh",
      "args": [
        "my-mantle",
        "docker",
        "exec",
        "-i",
        "mantle_web",
        "pnpm",
        "-C",
        "server/mcp",
        "start"
      ]
    }
  }
}
```

JSON-RPC rides the SSH pipe; nothing new is exposed on the network.

## Where the config lives

- **Claude Desktop (macOS):** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Claude Desktop (Windows):** `%APPDATA%\Claude\claude_desktop_config.json`

Merge the `mcpServers` key into the existing file (don't clobber other
keys), then fully restart Claude Desktop. The server appears as `mantle`
in the tools menu.

- **Claude Code (stdio over SSH):** one command, no file editing:

```bash
claude mcp add mantle -- ssh my-mantle docker exec -i mantle_web pnpm -C server/mcp start
# add --scope user to make it available in every project
```

## Verify without Claude

One line proves the whole path (SSH → container → server → DB), expect a
`serverInfo: "mantle"` JSON reply within a few seconds:

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"0"}}}' \
  | ssh my-mantle 'docker exec -i mantle_web pnpm -C server/mcp start' | head -1
```

If instead you see `No account yet`, sign up in the web app first. If
`ALLOWED_USER_ID ... does not match`, the env points at a deleted user.

## What you get

**Full parity with the local agents.** Every tool a Mantle agent can be
granted is on this surface. An admin client runs with the owner's rights,
so it is not given a smaller catalog than an agent running inside the box.
Two exceptions, both named below. It is still the person's agent, not the
person: an agent may tighten a gate, never loosen one
(`packages/tools/src/person-only-acts.ts`). A person approves a held call,
confirms a pairing, clears a tool's confirm, turns a disabled tool back on,
switches External access on, confirms a Recall prompt, publishes a Recall map
and restores a Recall revision, in the app. The confirm flag holds local
agents; an MCP client acts at once. (Since
workspaces W7b every login gets this one surface over the remote connector,
each call in its own workspaces, with the Admin tools listed only where it
is in the Admin workspace; see [`mcp-as-a-login.md`](./mcp-as-a-login.md).)

The off switch on a built-in tool (Settings > Tools) holds local agents and
does not bind an MCP client. A person who wants a tool out of a client's reach
uses the login's access settings ([`mcp-as-a-login.md`](./mcp-as-a-login.md)):
its workspaces, its areas, a read-only connection or key. These narrow by
workspace, area and write, not tool by tool.

| Area                   | Tools                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Search                 | `search` (hybrid semantic+keyword), `search_chunks` (passage-level), `tree_list`, `node_read`, `read_section`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Knowledge graph        | `entity_search`, `entity_facts`, `entity_neighbors`, `entity_mentions`, `graph_path`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Recall                 | `recall_index`, `recall_open`, `recall_go`, `recall_match`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Content                | `note_*`, `task_*`, `event_*`, `journal_*` (full CRUD), `page_*`, `table_*`, `draw_*`, `content_supersede`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Files                  | `folder_*`, `file_*` (list/read/create/upload/move/copy/delete), `show_image`, `export_node`, `sheet_build`, `screenshots` (the area screenshots you can read: a list, or one with its image)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Email                  | `email_list`, `email_get` (stored mail, read-only; sending went with the old sync in Sync plan M4 and comes back with the Sync service)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Sandboxes              | `sandbox_create` / `sandbox_exec` / `sandbox_list` / `sandbox_stop` / `sandbox_rm` / `sandbox_export` / `sandbox_publish` / `sandbox_mcp_*` — isolated Ubuntu containers to run code in (docs/sandboxes.md); needs the `sandboxes` compose profile, and says so plainly when it is off                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Research               | `web_search`, `web_search_pro`, `web_fetch`, `web_map`, `web_crawl`, `video_ingest` — these reach the open internet and bill your keys                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Compute                | `calculate`, `formula_*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Diagrams               | `diagram_types`, `diagram_guide` (the diagram design system: pick a type, read its drawing rules; static reads)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Circuits               | `circuit_trace` (one piping circuit traced across the uploaded DWG/DXF/DGN drawings you can read: runs, tees, deadlegs, sheet links, a `pid` template input; read only), `circuit_verify` (its guesses checked by an image model on close-up crops; bills your vision key, answers kept on the drawing's file). The same steps as the memory core's own agents (the server instructions point to them): trace, `circuit_verify`, trace again, then save with `present_create`; `present_get` of the saved canvas with `checks: true` returns `image_checks`, the overview of its checks; `dwg_render` (draws one DWG or DXF on request: the sheet, a window of it, or all of model space; saves nothing); `drawing_redraw` (rebuilds one DWG, DXF or DGN as a canvas from its own lines, symbols and texts, with switches; saves a canvas, no model call) |
| Apps                   | `app_authoring_guide` (read first: `host.me()`, `:host_me_*`, host.db, host.tools.call, level rules), `app_*` (author, build, publish), `app_db_list`, `app_db_query`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Toolsmith              | `api_tool_*`, `tool_group_*`, `agent_*`, `recipe_tool_*` (writes gated by `MANTLE_MCP_TOOLSMITH_WRITE`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Runs                   | `run_plan`, `run_append`, `run_state`, `run_cancel`, `run_audit` (creation also needs `MANTLE_RUNS=1` on the box)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Team chat (owner side) | `team_chat_list`, `team_chat_read`, `team_access_list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Telegram               | `telegram_pending`, `telegram_send` (allowlisted chats only), `telegram_react`, `telegram_edit`, `telegram_pair` (looks a code up; a person confirms the pairing in the app)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Replay                 | `find_window`, `replay_window`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Operator               | `pending_list` / `pending_get` / `pending_reject`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Federation             | `peer_list`, `peer_query`, `peer_search_chunks`, `peer_node_get`; a System user also `peer_link`, `peer_update`, `peer_rotate`, `peer_unlink`, `workspace_resource_set`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Owner state            | `update_persona`, `set_timezone`, `secret_create`, `node_share`, `node_unshare`, `process_extraction`, `brain_capacity`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Models                 | `model_catalog`, `model_pool_*`, `openrouter_*`, `recall_eval`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Responder              | `ask_responder`, `ask_as_responder`, `responder_turn_input`, `responder_turn_record`, `invoke_agent`, `brain_brief`, `chat_record`, `skill_get`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Location               | `location_save`, `location_nearby`, `location_distance`, `route_map`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

### Tool hints: approve the reads once

Every tool on the surface carries the MCP tool annotations (`title`,
`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`),
derived at registration from facts its policy declares (`effect`,
`destructive`, `idempotent`, `outside`; `packages/mcp-core/src/tool-annotations.ts`):

- `readOnlyHint` is true exactly when the tool's declared policy says
  `read` (a read mutates nothing the owner owns and sends nothing out).
  Never derived from a name.
- `destructiveHint` marks a write that destroys stored data nothing keeps:
  a hard delete, a shell, a replace of a whole body, list or file with no
  revision. A soft delete with an undelete (`app_delete`), a draft edit a
  discard reverts, a restore that keeps what it replaces, a send: not
  destructive (false means additive, not harmless).
- `idempotentHint`: a read, or a write documented as an upsert, a set or a
  mark.
- `openWorldHint`: a tool that reaches outside the memory core: the web tools,
  the mail and Telegram sends, edits and reactions, the peer tools, the
  OpenRouter and Mapbox fetches, a user-defined tool's test run, every
  connector tool. The memory core's own model providers do not count.
- A connector tool (an MCP or OpenAPI connector's, a Toolsmith tool) gets
  hints only once an admin confirmed it reads only (the connector tool's
  read-only mark, [`mcp-as-a-login.md`](./mcp-as-a-login.md)); unmarked,
  it carries none.

What it buys: Claude Desktop and claude.ai offer **Always allow** only on a
read-only tool. Open the connector's tool permissions once, set the read
tools to Always allow, and a search no longer asks. A write tool still asks
by the client's own rule. The hints are advisory: the gate decides what
runs, exactly as before.

### The tool map (fewer tools listed)

Every tool listed in full is about 380 schemas (about 470 KB), which the
client pays for on every turn. So every connection gets the **tool map** by
default (since 2026-11-29, the product audit). Add `?tools=full` to the
connector URL to list every tool on one connection (for example
`https://<your-brain>/api/mcp?tools=full`), or set `MANTLE_MCP_TOOL_MAP=0`
in the box's `.env` for every connection (stdio too; `?tools=map` on a URL
still lists the map). A linked memory core's connection is never on the
map: its peer tools call tools by name.
The map lists fewer tools; it calls the same ones. Every tool the gate
allows the connection stays callable by its own name, so a client that
cached the full list (a connector or a session that never refreshes its
tools) and a script on an API key that calls tools by name keep working
when the box switch goes on. Such a call is that tool's own call, as on
the full list: its gate, its call log, and the client's approval of it by
its own name. A name the gate does not allow is still "not found", and so
is a connector tool named like one of the map's own (`tool_help`,
`tool_read`, `tool_write`, `tool_delete`, `tool_send`).
For a claude.ai connector the box switch is the plainer road: a URL with
`?tools=` is this box's own to the sign-in check, but a strict client may
still compare it with the endpoint the box advertises (`/api/mcp`).

On the map the client is listed the core reads in full (read a section or
a page, list files and tables, `table_sql`, `calculate`) and every read the
server instructions name (`search`, Recall's tools, `app_authoring_guide`,
`workspaces_list`, `circuit_trace`), `tool_help`, and four call tools, one
per risk class:

| Call tool     | What its tools do                                                                    |
| ------------- | ------------------------------------------------------------------------------------ |
| `tool_read`   | change nothing; nothing leaves but a linked memory core read's query and model input |
| `tool_write`  | create or change data, or hand work to an agent or renderer                          |
| `tool_delete` | remove data                                                                          |
| `tool_send`   | reach outside: mail, Telegram, the web, a shell, a public link, an API, a connector  |

Each call tool's description names its tools in a compact map. A call
through the wrong one is refused with the right one named. The class is
each tool's `policyRiskClass` (`packages/tools/src/tool-policy.ts`), pinned by
`packages/runtime/src/risk-class-snapshot.test.ts`. Set `tool_read` to Always
allow and reads stop asking. Keep the other three asking: the line
between a write and a send is drawn tool by tool, and a write may hand
work to an agent that uses its own tools, so only `tool_read` is safe to
let run unasked. The gate decides what runs, as for a listed tool.

### The order of the list

A client that shows its permission screen in the server's order (claude.ai
and Claude Code did, 2026-11-03) shows the tools that change something
first and the long run of reads last. On the map: `tool_write`,
`tool_delete`, `tool_send`, then `tool_read` and `tool_help`, then the
reads listed in full, by name.
On the full list: every write, then every delete, then every send, then
every read, by name inside each (the same class as above; every connector
tool is a send). Only the order changes: what is listed and what runs
stay the same.

### The two that are not on it

- **`run_terminal`**: a shell in the memory core's OWN container: postgres, the object store,
  the file store, the master key. Over **stdio** it ships, because spawning the
  process already grants the owner's full data access on a machine you control.
  Over the **HTTP connector** it is off, because a stolen bearer would become a
  root shell on the box; set `MANTLE_MCP_TERMINAL=1` in the box's `.env` to turn
  it on anyway, or `=0` to turn it off for stdio too. Even then it runs only for
  a user of the System workspace whose settings area is on (W7a). `sandbox_exec`
  is the contained alternative and is always available on both.
- **`synthesize_speech`** — needs a live delivery surface (a Telegram chat, the
  web reply stream) to play audio into. Over MCP it could only ever error.

A gap of any other kind is a bug: `packages/mcp-core/src/bridge.test.ts` fails
the build when a builtin tool is not registered here.

Things to try: _"search my Mantle for …"_, _"any unanswered Telegram
messages? draft replies"_, _"what do I know about \<person\>?"_, _"log a
memory: …"_, _"approve the pending tool calls if they look sane"_.

### Talking to a responder agent

Everything above is _persona-less_ raw data access. Three tools are the
exception, and the difference between them matters.

#### `ask_responder` — the memory core answers, and the rules are enforced

Sends a message **as if you were the user talking to one of your responder
agents**, and runs ONE real turn of that agent's pipeline server-side: its
composed persona (identity + skills), real memory retrieval, and its real
granted tools, which **execute** (delegation via `invoke_agent` included).
It's the "Agent Studio sandbox, but with the real tool loop".

The one thing it does _not_ do is persist: **nothing is written to the
agent's conversation history** (no inbound/outbound rows, no usage bump) so
you can probe a responder repeatedly without polluting its memory of talking
to you. The turn is traced like any other (the reply carries a `trace_id`
for `/traces`).

Because nothing is stored, **multi-turn is caller-held**: keep the transcript
yourself and resend it in `history` on each call. Omit `agent_slug` for the
default responder; pass `max_iterations` to cap the loop, or
`include_tool_calls: false` to drop the per-call trail from the reply.

> Renamed from `respond_as_agent` in v0.232.24 (the old name read as "respond _as_
> the agent", which is what `ask_as_responder` does; this tool gets a response
> _from_ one). The deprecated alias was removed in v0.232.114.

##### `read_only`: the flag to use for a canary

By default **tool side effects are real** — a note gets created; a
confirm-gated call lands on `/pending`, returned as `pending_ids`. That makes
the obvious use (a post-deploy smoke test on a live box) unsafe: the model
could decide to send mail.

Pass **`read_only: true`** and the turn keeps only tools the registry marks as
mutating nothing and sending nothing outward. It is **default-deny**: a tool
is excluded unless it has been explicitly marked safe, so a new write or
egress tool is locked out the day it ships, and user-defined API/recipe tools
are never included. `invoke_agent` is deliberately excluded — a child agent
carries its own write grants. The filter is applied last, after every other
step, so nothing can add a write tool back.

`exclude_tools` still works and composes with it: `read_only` sets the safe
ceiling, `exclude_tools` narrows further.

```jsonc
// A canary that cannot write or send anything.
{ "message": "Name three things you know about project X, with citations.", "read_only": true }
```

#### `ask_as_responder` — you answer, and the rules are only advice

Returns the responder's **composed system prompt**, its skill list, the tool
slugs it would hold and its delegation edges, so _you_ can answer as that
persona in your own loop. No model call, no tool run, nothing written.

Use it to sound and reason like the responder across a long stretch of your
own work, with your own model, without a server round trip per turn.

> ⚠️ **What comes back is teaching, not permission.** The composed prompt is
> real, but nothing in the payload constrains you: `delegate_to` is a list
> rather than a gate, `tool_slugs` is what the responder _would_ be granted
> rather than what you can call, and confirm-gating, `/pending` parking and
> the loop guards all stay on the server. When the rules must actually hold,
> use `ask_responder` and let the memory core run the turn.

#### `responder_turn_input`: you answer, with what the agent would see

`ask_as_responder` gives you the persona only. A built-in agent gets much more
per message: retrieval for that message (facts, passages, content hits,
relations, Journal entries), the conversation digests, the corpus map, the
history window, and its tool schemas. `responder_turn_input` returns all of it,
for one message, so your own model (a Claude Code subagent on Sonnet or Haiku,
on your own subscription) can answer as the agent and be tested on the same
input. No model call, no tool run, nothing written to the conversation. One
trace holds the retrieval snapshot (`trace_id`, see `/debug/context`).

It runs the same read path as `ask_responder` (shared code, not a copy), so the
two see the same turn. Multi-turn is caller-held, as for `ask_responder`: resend
your transcript in `history`. It is cut to the agent's own history window
(`memory_config.history_limit`, default 20), as a real turn's is.

What comes back:

| Field         | What it is                                                                                            |
| ------------- | ----------------------------------------------------------------------------------------------------- |
| `messages`    | The prompt in order: system blocks, history, the new message. `cached: true` marks the stable prefix. |
| `tools`       | The agent's tools (`read_result` included). `brief` by default: name and first sentence.              |
| `schemas`     | Full schemas for the tools named in `schemas_for`.                                                    |
| `loop`        | Iteration limit, tool-call caps, thinking budget, delegation list, model params. Reported only.       |
| `context`     | Counts: facts, passages, content hits, digests, map entries, relations, and the delegation hint.      |
| `differences` | What still differs from a real turn (below).                                                          |

Sizes on a big responder (dev, 2026-10-05, 143 tools): the messages are about
90k characters (the persona prompt about 40k, the corpus map about 24k), and
the full tool schemas about 165k. That was measured before 0.238.17, which
cut the corpus map's default budget to 6,500 characters. That is why `tools`
defaults to `brief`.
After the first call, pass `omit_cached: true` to drop the prefix blocks that
did not change, and `tools: "names"` or `"none"`.

What still differs, and why it cannot be closed from the memory core side:

- Your client adds its own system prompt and its own tools around these
  messages. The agent gets neither.
- Your model answers, not the agent's. The thinking budget and params are
  reported, not applied.
- Your tool calls run on the MCP surface, not in the agent loop. Most names
  and arguments match (on dev: 138 of 143 tools exist by name, 130 with the
  same arguments). The agent's `search_nodes` is `search` here, and the page,
  table and file reads return other shapes. Confirm gates, `/pending` parking,
  the loop guards, the tool-call caps, result spill and the delegation
  allowlist do not apply.
- The loop's mid-turn nudges (budget spent, iteration limit, guard blocks) are
  not sent.
- As for `ask_responder`: no open-heartbeat block, no device-location line,
  and the digests and history recall come from the stored conversation.

Who can call it: the owner's connector only. A peer bound to the owner gets it
only when the owner names it (it is in the peer risky list). A login outside
the Admin workspace does not get it, and the team and client responders are
refused: their
turn is assembled differently (no owner identity, no thinking, the
private-reads gate), so this tool would describe a turn that never runs.

##### `responder_turn_record`: keep the turn you answered

By default nothing you answer as the agent is kept. When the exchange should
stay, call `responder_turn_record` with the user's `message`, your `reply`
and the `model` that wrote it (required). It writes the two turns into the
agent's conversation through the same writer a web turn uses, so the
Assistant window shows them, and the history window, the digests and
`replay_window` read them from then on. Pass `input_trace_id` from
`responder_turn_input` to link the two, `client` to name your client, and
`tools_used` to list the tools you called (kept as your claim, not as the
agent's tool ledger).

The rows are marked: channel `mcp` (a badge in the Assistant window), your
model in the reply's `model`, and `data.authored_by` with the model and the
client. A trace per recorded turn (surface `mcp_turn_record`, subject the
user's turn) names who answered.

What fires, and what does not:

- No model call, no tool run, no phone push (the push worker skips channel
  `mcp`), no reminder-channel change, no follow-up suggestion.
- No persona notes: the reflector neither wakes for nor reads `mcp` turns, so
  the agent never learns its style from a test model's replies.
- The triggers every conversation turn fires still fire: the live window
  refresh and the summarizer (it rolls the turns into digests; digests are
  never read into facts). Conversation turns are not nodes, so nothing
  reaches fact extraction.

Same access as `responder_turn_input`: the owner's connector only (a peer
needs it named), and the team and client responders are refused.
`ask_responder` still writes nothing.

#### The client's talk: `brain_brief`, `chat_record`, `skill_get`

An MCP server never sees the person's message or the client's answer
(plan page 8a2019f2). These three let any login's client keep the talk,
with no model call on the box:

- `brain_brief` (read, `task` optional): the context an in-app turn gets,
  as plain text, capped at 4,000 characters, built live in the caller's
  scope (`packages/mcp-core/src/brain-brief.ts`): the login's workspaces and
  their assistants; the Journal's tier 1 and working notes for the owner's
  own login only (an in-app turn gets them only in the owner's thread), and
  only the lanes the assistant's own memory settings allow; the
  Recall prompts `recall_match` finds for `task`, and the map names; the
  delegate roster and the skills of the login's assistant; the newest team
  lessons the login reads ([mcp-as-a-login.md](./mcp-as-a-login.md), "The
  session digest and team lessons"); the login's last five digests, the
  digests of its MCP sessions included. Its first line says what the memory
  core keeps.
- `chat_record` (write): `question` and a short `answer` (at most 2,000
  characters) go into the caller's OWN thread with its default assistant
  (an Admin user: the web default responder; any other login: its default
  workspace assistant), through the writer `responder_turn_record` uses:
  channel `mcp`, a trace with surface `mcp_chat_record`. `facts` become one
  note tagged `learned` (the facts and the item ids, never the question),
  made by `note_create` nested in the call under its own policy, so it lands
  where that login's own note lands. Any login may
  call it (Jason, 2026-12-01); a key or a peer needs it named.
- `skill_get` (read): one enabled skill's name, description and steps. A
  key or a peer needs it named, as `brain_brief`.

The server instructions name `brain_brief` and `chat_record`. Server
instructions are not proven to reach the model in every client, so the
tool descriptions and one reply line carry the ask too: after 15 calls in
one work session (the call log's 30 minute rule) with no `chat_record`, the
next good tool reply gets one line that asks the client to save, once per
session (`packages/mcp-core/src/record-reminder.ts`; an in-memory count per
login and `via`, only on a person's own client, OAuth or stdio, that lists
`chat_record`).

Claude desktop was seen to deliver the instructions to the model (the dev
brain, 2026-12-02), and to cut them at 2,048 characters with no notice. Every
text a connection can get stays within that (`MCP_INSTRUCTIONS_MAX`,
`packages/mcp-core/src/instructions-length.test.ts`), and the client's talk
comes first, so a longer text would lose its end, not `brain_brief`.

Contrast all three with the in-app Agent Studio sandbox
([`agent-studio.md`](./agent-studio.md)), which composes the same prompt but
makes a plain model call with tools and memory OFF.

## Caveats

- **Cold spawn** takes a few seconds (Bun loads the code on first request
  after launch); each call over SSH adds a network round trip. Fine for chat.
- **Writes are real.** There is no sandbox: a `task_create` from Claude
  Desktop is the same row the web app shows, and the extractor will index
  whatever Claude writes. For a responder probe that cannot write, use
  `ask_responder` with `read_only: true`.
- **stdio is one config per client machine.** Each device needs SSH access
  and the config once. The remote connector needs only its URL and a sign-in,
  and **Settings > MCP** can disconnect a client at any time.
