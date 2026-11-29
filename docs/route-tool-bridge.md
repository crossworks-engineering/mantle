# The route-to-tool bridge

Owner rule (2026-11-06): what a person can do in the client, their agent can
do through MCP. Many routes have no tool yet, because their save logic lives
in `server/web/lib`, and no package can import that. A tool then has to copy
the logic, and the copy drifts.

The bridge fixes this one area at a time. The save moves into a package. The
route and the tool both call it. Neither one keeps a rule of its own.

The pilot is the AI workers (product audit T10, 2026-11-29):

| Part                                                | File                                                                                                                                           |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| The saves                                           | `packages/tools/src/ai-workers.ts`                                                                                                             |
| The route-field rules (key with host, model policy) | `packages/tools/src/model-routes.ts`                                                                                                           |
| The routes                                          | `server/web/app/api/ai-workers/route.ts`, `server/web/app/api/ai-workers/[id]/route.ts`, `server/web/app/api/ai-workers/[id]/default/route.ts` |
| The tools                                           | `packages/tools/src/builtins-ai-workers.ts`                                                                                                    |
| The proof                                           | `server/web/app/api/ai-workers/ai-workers-bridge.db.test.ts`                                                                                   |

An older example of the same shape: the extraction lane settings
(`packages/embeddings/src/extraction-settings.ts`, called by
`server/web/app/api/embedding/extraction/route.ts` and
`packages/tools/src/builtins-extraction.ts`).

## The shape

- **One package function per save.** It takes the owner id, the writer (when
  a rule needs to know who saves), and the save's own fields. It runs every
  save rule, in the route's old order, and writes the row.
- **It answers, it does not reply.** It returns `{ ok: true, worker }` or
  `{ ok: false, status, error, code }`, with a code from
  `packages/std/src/error-codes.ts`. The route answers it with `apiError`
  (`server/web/lib/api-error.ts`); the tool sends the same code, and a
  caught error goes through `toolError` (`packages/tools/src/errors.ts`). A domain error (`InputError`,
  `ConflictError`) it throws: the one table in `packages/std/src/domain-errors.ts`
  answers it on both surfaces with the same text.
- **The caller's identity comes in as a small object.** A rule that asks
  "may this caller do X" takes it from the surface: a route from its
  signed-in user, a tool from its scope. For the AI workers that is the
  `RouteWriter` (`model-routes.ts`): the login to record, and why this caller
  may not pair a vault key with a host. The rule itself stays in the save.
- **The gate stays where it is.** The route's area (its `policy`) and the
  tool's area (its `policy.scope`) are the rights check. The save adds no
  second one. The two must name the same area: `route-mcp-ledger.test.ts`
  fails when they differ.
- **The input shape stays with each surface.** The route keeps its zod body.
  The tool keeps its JSON schema and maps its snake_case names to the save's
  fields. Only names and types live there, never a rule: a length cap is
  the save's, even when the route's body states it too.
- **Two saves in one call run one after the other.** Each has its own
  transaction; add no joint layer. Run first the one whose refusal should
  stop the other, and say in the reply what already held if the second
  fails.

## How the next area moves, in steps

1. **Pick one area** from `server/web/lib/auth/route-mcp-ledger.json`: a
   group of `{ "planned": ... }` lines with one `server/web/lib` module
   behind them. Leave out anything that starts a paid model run (a test call,
   a re-embed): those stay a person's for now.
2. **Move the module into a package.** Usually `packages/tools/src/<area>.ts`
   (it already depends on db, config, embeddings and tracing). Keep the old
   `server/web/lib/<area>.ts` as a re-export, so other imports stand. Add a
   subpath export in `packages/tools/package.json` so the web side loads the
   one file, not the whole index.
3. **Pull the rules out of the route handlers into one save function each.**
   Copy them in the same order. Read the stored row once at the top. Keep
   the comments that say why.
4. **Shrink the routes.** Each handler parses its input, calls the save, and
   maps the answer to a reply. Run the area's existing route tests: they
   must pass with no change. If none exist, write them first, on the old
   code.
5. **Add the tools.** Use `mcpOnly: true` for admin settings (no in-brain
   agent is granted them), `policy.scope` with the route's area, `matrix:
{ none: ... }` when the row is no item, `recipe: { step: 'forbidden' }`,
   and `clientSourced: CS.always(...)` for a write. Register the list in
   `packages/tools/src/builtins.ts`, `packages/tools/src/index.ts` and
   `packages/mcp-core/src/build-server.ts`.
6. **Mark the ledger.** Change each route's `{ "planned": tool }` to the
   tool name. A route the tools do not cover keeps a planned line with a new
   name, or a `{ "tool", "gap" }` line that says what is missing.
7. **Test both doors in one file.** A `*.db.test.ts` that calls the route
   and the tool on the same rows, and checks they give the same answers,
   including the refusals.
8. **Re-record the pins** the new tools touch: the MCP surface lists and
   snapshots in `packages/mcp-core/src`, the policy lists in
   `packages/runtime/src/tool-policy-snapshot.test.ts`, the client-sourced
   oracle, `a8-coverage.test.ts` for a `matrix: none` write, and
   `scripts/arch-scoreboard.pins.json` (`systemWholeTools`, `a8Exempt`) with
   a note. Run the full gate.

## Rules that hold

- KISS: no framework, no code generator, no second rights check. If an area
  does not fit this shape, stop and bring the simpler option to the owner.
- Cost safety: a tool never starts a model run in a loop, and no tool adds a
  trigger or a cron. The existing cost caps stay where they are.
- An agent may tighten a gate, never loosen one
  (`packages/tools/src/person-only-acts.ts`).
- Users in a brain are trusted: close obvious holes, add no checks between
  members.
