# Pages: Notion-style documents

> A rich-document content type: callouts, columns, tables, to-do lists,
> highlights, @-mentions, authored in a TipTap editor, stored as one
> document per page, and wired into the memory core like every other content type.
>
> Companion docs: [`architecture.md`](./architecture.md) (the `nodes`
> abstraction + extractor), [`memory.md`](./memory.md) (the six memory layers
>
> - `content_chunks`), [`content.md`](./content.md) (the lighter notes / tasks
>   / events surfaces).

---

## 1. What pages are (and aren't)

Pages are Mantle's answer to Notion **pages**: _not_ Notion databases. The
goal is "present, share, plan": long-form, structured, visually rich
documents. Three deliberate constraints:

- **One document per page.** Not block-per-row like Notion. A page is a single
  ProseMirror/TipTap JSON document in a sidecar table. Single-user, self-hosted
  ; none of the per-block fan-out Notion needs for multiplayer applies here.
- **No real-time collaboration, ever.** Federation between Mantle instances
  happens system-to-system over MCP, never live co-editing. So the storage
  substrate stays a plain JSON blob (no CRDT/Yjs).
- **The editor is invisible.** No chrome, no fixed toolbar. A faint title, a
  blank canvas, and formatting that appears only when you reach for it
  (markdown shortcuts, the `/` slash menu, the selection bubble menu).

---

## 2. Data model

A page is a `nodes` row of `type='page'` plus a 1:1 `pages` sidecar holding the
document. Heavy/large data lives in the sidecar so tree and index scans over
`nodes` stay lean, the same split used by `emails` and `secrets`.

```
nodes (type='page')
  title                 display name
  slug / path / tags    standard node fields; path = the page's FOLDER
                        (a branch row under the 'pages' root, or the root
                        itself: docs/folder-tree.md, "Pages")
  data.icon             emoji/icon (optional)
  data.width            'narrow' | 'wide'  (Notion-style page width)
  data.visibility       'private' | 'public'  (read-only sharing, Phase 5)
  data.summary          ← written by the extractor
  data.entities         ← written by the extractor
  embedding             ← summary embedding (the content_index "spine")

pages (sidecar, packages/db/src/schema/pages.ts)
  node_id (PK, FK→nodes ON DELETE CASCADE)
  doc        jsonb   ProseMirror JSON — the PUBLISHED document (source of truth)
  doc_text   text    derived plaintext (what the extractor + FTS read)
  draft_doc  jsonb   autosaved working copy, NULL when nothing uncommitted
  draft_updated_at
  version    int
```

`doc` is the canonical ProseMirror JSON, _not_ markdown. Markdown is lossy for
callouts/columns/mentions, so JSON is the source of truth and `doc_text`
(via `docToText`) is the derived plaintext the memory core consumes.

CRUD lives in [`packages/content/src/pages/`](../packages/content/src/pages),
split by seam (`read`, `tree`, `draft`, `structure`, `embed`) behind a curated
`index.ts`,
mirroring `notes.ts`. Migrations: `0037` (enum value), `0038` (sidecar), `0039`
(draft columns).

---

## 3. The draft / commit model

The single most important behavioural decision. **Autosave is a private draft;
only an explicit Commit publishes and indexes.**

|                      | Autosave (draft)                                                       | Commit                                                                                 |
| -------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Writes               | `pages.draft_doc` only                                                 | promotes `draft_doc` → `doc`, recomputes `doc_text`, clears the draft, bumps `version` |
| Rendered elsewhere?  | **No**: list preview, read-only view, MCP all read the published `doc` | Yes                                                                                    |
| Indexed (extractor)? | **Never**                                                              | Yes, fires `node_ingested`                                                             |
| When                 | ~1.5s after a pause (8s max), flushed on blur/leave                    | Commit button, or ⌘/Ctrl+S; enabled only when there are uncommitted changes            |

Why: the extractor (LLM summary + embedding + facts + entities) is expensive
and was being re-run on every editing pause. Drafts make typing cheap and
durable; commits make indexing deliberate. A 30-minute editing session is now
**one** extractor run, not dozens.

- Code: `saveDraft()` / `commitPage()` in `packages/content/src/pages/draft.ts`.
- API: `PUT /api/pages/[id]/draft`, `POST /api/pages/[id]/commit`.
- **Agents can finish a draft too** (v0.206+): `commitPageDraft(ownerId, id)`
  is the agent-shaped commit, `commitPage` takes the doc to publish because
  its caller is the editor, which holds it, whereas an agent needs "promote
  whatever is in `draft_doc`". It reads `draft_doc` + `draft_rev` and passes
  that rev as `baseRev`, so an autosave landing in between returns a typed
  conflict instead of publishing a doc that is already stale. Surfaced as the
  `page_commit` / `page_discard_draft` tools. Before this, an agent could edit
  a page and then not finish: the draft shadowed the published doc for every
  later block tool and `page_get` returned both.
- The editor loads `draft ?? doc`, so you resume unsaved work; status shows
  Saving → Draft·uncommitted → Committed.
- Title/tags/width save _live_ (cheap metadata; never index).
- **Always fold: `doc_text` holds the page's own words** (workspaces plan
  5.3, phase W2; `packages/content/src/pages/level-text.ts`). A page
  references its images, file chips, drawings and child pages by id; each is
  a real item, indexed on its own ingest (vision/OCR'd or parsed once) and
  found through its own level or grants. In `doc_text`, and so in the
  summary, the chunks and search, an embed is a plain marker
  (`[embedded file]`, `[embedded drawing]`, `[embedded page]`), never its text
  or its name, at every level. A note's indexed text does the same for its
  `media:` and `draw:` embeds. So a page levelled or granted without its embed
  finds none of the embed's words.
- **Older summaries made before W2 are set aside.** A page or drawing that
  embedded something and already had a summary or facts was marked by
  migrations 0247 and 0248 (`nodes.derived_mixed`): its summary moved to the
  admin-only table `node_mixed_summaries` (an Admin user's item detail may
  show it, labelled "older summary, includes embedded items"; lists and
  search never do), and all its facts, retired ones too, are read only in
  Admin (`facts.derived_mixed`). The mark reads the stored content
  (`mantle_embed_host`), so a page whose embedded file was deleted is marked
  too. Notes are not marked (0248 gave 0247's notes their summary back). The
  hand-run task `bun run maintain refold-embeds` rewrites the text, chunks and
  node vector of these items once, on the local embedder, with no model work;
  until it has, the extractor skips a marked item (`derived_mixed_unrefolded`,
  a terminal skip, no model). The extractor computes a page's or drawing's
  text from its doc or scene, never from the stored copy. The mark clears
  when the extractor next summarises the item after the re-fold.
- **A page indexes another item's title only where its readers may see
  it** (workspaces plan 5.3). A mention chip, a link or a page link card of
  another item carries that item's current title only when every workspace
  that holds the page also holds the item; otherwise it is written as
  "Private item". An entity mention keeps its label (the author's own
  words), and a page no workspace holds is not filtered
  (`packages/content/src/pages/level-text.ts`). An open link renders by its
  served list instead ([sharing.md](./sharing.md)).
- **A grant change re-folds `doc_text` by SQL only.** When grants change
  (the page's own, or those of an item it names), `refoldPageTexts`
  recomputes the text of that page and of every page that names the item.
  It writes `doc_text` and nothing else: no extraction, no summary, no
  chunks, no embedding, no version (cost safety: a grant change never
  starts model work). Since always fold no embed text is ever in
  `doc_text`, so a grant change only changes the "Private item" labels;
  the summary and chunks catch up at the page's next commit.

### History (migration 0417)

A page keeps the docs that commits replaced, on the same numbered line apps,
tables and files have (`node_snapshots`, `node_kind` 'page').

- **What is kept.** When a commit (or `updatePage` with a doc) publishes a
  new doc, the doc it replaces is kept as a `commit` row: the ProseMirror
  JSON in `node_snapshots.doc`, the page's version in `schema_version`,
  who did it in `actor`. A blank doc (a new page) and a doc with the same
  content (block ids and key order aside) keep nothing. No file on disk.
- **How many.** The newest `PAGE_HISTORY_KEEP` (50) per page, pruned in
  the commit's own transaction. The nightly `app-trash-purge` sweep removes
  the rows of a deleted page (`purgeOrphanPageHistory`).
- **Who.** Whoever reads the page reads its history. Whoever may edit the
  page may restore a version: the same member could write that doc by hand
  (the Write switch is the rule). The rights are the access matrix's on
  `node_snapshots`; nothing new.
- **Restore writes the DRAFT only.** The author reviews it in the editor and
  commits; that commit keeps the doc it replaces, so a restore is undone the
  same way. A draft already there is replaced only with `replaceDraft`
  (409 `reason: 'draft'` otherwise).
- **Never indexed.** Only `pages.doc` is indexed. An old version is not in
  search, chunks or the summary.
- **Not in a personal space** (no grant on `node_snapshots` there, as file
  history).
- **Surfaces.** `GET /api/pages/:id/history`, `GET .../history/:sid`,
  `POST .../history/:sid/restore`; the tools `page_history_list`,
  `page_history_get`, `page_history_restore`
  (`packages/content/src/pages/history.ts`, `history-record.ts`).

---

## 4. The editor

TipTap (which is ProseMirror) does the heavy lifting; we wrote the glue. The
strategy throughout: **reuse libraries, write only what they don't provide.**

| Capability                                                 | Library                                               | What we wrote                                                                                                                                                                                                                                     |
| ---------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core, marks, lists, headings, history, **link, underline** | `@tiptap/starter-kit`                                 | Link tuned (autolink/paste); link dialog                                                                                                                                                                                                          |
| Highlight, typography                                      | `@tiptap/extension-highlight`, `-typography`          | bubble-menu wiring + themed CSS                                                                                                                                                                                                                   |
| **Highlight + text colour**                                | extended `Highlight` mark + a custom `textColor` mark | bubble-menu swatch popovers; themed-token palette (`chart-1..5`, stored as a token key, never a raw colour); rendered in editor + public; authored by Saskia via `[text]{color=…}` / `{highlight=…}` (see [`rich-writing.md`](./rich-writing.md)) |
| To-do lists                                                | `@tiptap/extension-task-list/-item`                   | slash item, themed CSS, `[x]`/`[ ]` in `docToText`                                                                                                                                                                                                |
| Tables                                                     | `@tiptap/extension-table` (`TableKit`)                | the `+` add row/column controls, themed CSS                                                                                                                                                                                                       |
| Drag handle                                                | `@tiptap/extension-drag-handle-react`                 | grip + click-menu (Duplicate/Delete)                                                                                                                                                                                                              |
| Slash menu, @-mentions                                     | `@tiptap/suggestion`                                  | the popups + commands                                                                                                                                                                                                                             |
| Callout, columns                                           | ,                                                     | custom schema nodes + CSS                                                                                                                                                                                                                         |
| Aside                                                      | ,                                                     | custom `aside` node + NodeView; themed gradient (selected `chart-N` + angle) painted from one shared helper (`aside-style.ts`) so editor/public/email match; ✨ swatch reshuffles                                                                 |
| Foldable headings                                          | none                                                  | `heading.attrs.fold` + a fold plugin (arrow widget, section-hiding decorations); per-reader state in localStorage. See [Foldable headings](#foldable-headings)                                                                                    |
| Code highlighting                                          | `@tiptap/extension-code-block-lowlight` + `lowlight`  | `.hljs-*` mapped to theme tokens (CSS)                                                                                                                                                                                                            |
| Math                                                       | `@tiptap/extension-mathematics` + `katex`             | `$…$` / `$$…$$`; `latex` surfaced in `docToText`                                                                                                                                                                                                  |
| Diagrams (LEGACY)                                          | none (Mermaid retired 2026-08)                        | legacy `diagram` nodes in stored docs render as a labelled source block everywhere; ```mermaid fences parse as plain code blocks. New diagrams are the Draftsman specialist's SVG + spec block ([diagrams.md](./diagrams.md))                     |
| Image / file embeds                                        | ,                                                     | custom `image` + `fileEmbed` nodes; upload via the files pipeline; slash + drag/paste                                                                                                                                                             |

**Agent authoring:** an agent can now create/update pages too, `markdownToDoc`
([`packages/content-core/src/markdown-to-doc.ts`](../packages/content-core/src/markdown-to-doc.ts))
converts a rich-markdown dialect into this schema's JSON, and the `page_*` tools
wrap the CRUD. See [`rich-writing.md`](./rich-writing.md). `markdownToDoc` also
imports Notion's `<aside>…</aside>` callout export as real aside blocks
(colour/angle cycled for variety).

**Markdown mode:** the detail header's **Markdown** button swaps the formatted
editor for a raw-markdown textarea over the same draft machinery (debounced
`markdownToDoc` into the autosave path; toggling back remounts the editor on
the parsed doc). Lossless because every app-native node has a reference-link
form (`mention:`/`media:`/`page:`, see [`rich-writing.md`](./rich-writing.md)
§2); block ids regenerate on each parse.

**Paste-to-convert:** pasting a markdown document straight into the editor
converts it to real blocks (callouts, asides, columns, tables, headings, …) via
the same `markdownToDoc`, so a Notion "Copy as Markdown" lands as a perfect
page, not literal `#`/`<aside>` text. `PageEditor`'s `handlePaste` only does this
for a **plain-text** paste (a rich copy carries `text/html`, left to TipTap's own
parser) that's **multi-line with strong block-markdown signals** (heading,
`<aside>`, `:::` fence, code fence, table, image, task list); ordinary text paste
is untouched. One ⌘Z reverts to raw text.

### Foldable headings

A heading can be made **foldable** (Notion's toggle heading). An arrow in front
of its text shows the state: sideways = folded, down = open. Folding hides the
blocks after it in the same parent, up to the next heading of the same or a
higher level (level <= its own), or the end of the parent. A heading inside a
callout or a column folds inside that container.

- **Document:** only `heading.attrs.fold` is stored: `null` (a normal heading,
  the attr is absent on every doc written before this), `'open'` (foldable,
  starts open) or `'closed'` (foldable, starts folded). Markdown: a trailing
  `## Title {fold}` / `## Title {fold=closed}` (Pandoc-style attribute; a plain
  markdown reader shows a normal heading with the marker as text). A heading
  whose own words end in the marker is written `\{fold}` so it stays text.
  `page_blocks_list` shows `meta.fold`. Rules + tests:
  `packages/content-core/src/heading-fold.ts` (+ `.test.ts`).
- **Fold state is per reader, never in the document.** Folding is a reading
  choice, like scroll position: one reader folding a section must not hide it
  for everyone, and must not make the draft "changed". The choice lives in the
  reader's `localStorage` (`pages.headingFolds`), keyed by the heading's block
  id (a UUID, so one map serves every page; the newest 1000 choices are kept).
  The same heading keeps its state across the editor, the read view, member
  and client views and the share reader in one browser. No choice yet = the
  document default (`fold` value).
- **Clicks:** the arrow always folds/unfolds. In the editor a click anywhere
  on a FOLDED heading opens it (and puts the caret there); on an OPEN heading a
  click in the text just edits, so to fold it you click the arrow. On read-only
  surfaces (no caret to place) a click anywhere on the heading row folds or
  opens it; a link in the heading still navigates, and a drag to select its
  words does not fold. The caret is never left inside folded content: moving it
  there (Enter at the end of a folded heading, an outline jump, search) opens
  the fold.
- **Making one:** drag handle menu **Make foldable** (and **Start folded** /
  **Start open** to set the default), the bubble menu's **Make foldable**, or
  the slash items **Foldable heading 1/2/3**. **Turn into → Heading N** makes
  it a normal heading again.
- **Rendering:** the editor draws the arrow as a widget decoration and hides
  sections with node decorations (`data-fold-hidden`). The static renders (the
  client's `StaticDoc`/`PageView`, and the server's `render-page-doc.ts` for
  the share reader) emit `<hN data-fold>`; `@mantle/share-ui/heading-fold-dom`
  adds the arrow and folds (the share reader runs it from `share-page.js`).
  CSS is in `packages/share-ui/styles/app.css`: hidden blocks are hidden on
  **screen only**, so print and PDF always show the whole page, and the
  arrows are not printed. Without script the page shows every section open.
- This is NOT the reverted 2026-05 details/toggle block: there is no new node
  and no NodeView, only one heading attribute plus decorations.

Components live in [`jackdaw/components/page-editor/`](../jackdaw/components/page-editor/):

- `extensions.ts`, the shared schema (used by both the live editor and the
  read-only renderer, so they render identically).
- `page-editor.tsx`, the editable surface (no chrome). `page-view.tsx`,
  read-only render (list preview).
- `bubble-menu.tsx`, selection toolbar (bold/italic/highlight/link/headings/…).
- `slash-command.ts` + `slash-menu.tsx`, `/` block picker.
- `drag-handle.tsx`, the gutter grip; **drag and click-menu are one element**
  via a native `onClick` (a Radix trigger preventDefaults pointerdown and kills
  the native dragstart, that was the "grab cursor but won't move" bug).
- `table-controls.tsx`, floating `+` buttons positioned off the live table
  rect (the TipTap DragHandle only positions the _left_ gutter).
- `callout.ts`/`callout-view.tsx`, `aside.ts`/`aside-view.tsx`/`aside-style.ts`
  (the gradient cousin of callout), `column.ts`, `mention.ts`/`mention-list.tsx`.

Editor route: [`jackdaw/app/(app)/pages/[id]`](<../jackdaw/app/(app)/pages>);
list (master-detail) at `/pages`. The page body uses base `prose` (16px).

### Custom-node pattern

`Node.create()` + `ReactNodeViewRenderer` (for interactive nodes like callout)
→ add to the **shared** `pageExtensions` → add a slash item → ensure
`docToText` walks it (see `BLOCK_TYPES`). Columns/tables are pure layout, so
they're schema + CSS with no NodeView.

---

## 5. How pages plug into the memory core

**The memory core's architecture was not changed.** Pages use the standard
"register a new content type" seam every type uses:

- `page` is in the extractor's `DEFAULT_EXTRACT_TYPES`
  ([`server/api/src/agent/extractor.ts`](../server/api/src/agent/extractor.ts)).
- `readNodeBodyRaw` has a `page` branch that returns `pages.doc_text`.
- `docToText` ([`packages/content/src/doc-to-text.ts`](../packages/content/src/doc-to-text.ts))
  flattens the ProseMirror JSON to plaintext (headings as `#`, to-do state as
  `[x]`/`[ ]`, mention/atom labels surfaced, callout/column/table content
  walked).

So on commit a page flows through the _existing_ pipeline, summary, embedding,
facts, entity reconciliation, exactly like a note. Saskia can find pages,
they contribute facts and `mentioned_in` edges, all via code that was already
there. **Pages are a new room wired into the existing electrical, not new
wiring.**

### @-mentions / links → graph edges (non-invasive)

`@` opens one picker over the owner's **existing** references, read-only via
`GET /api/mentions/search` (grouped: _Pages & notes_ first, then _People &
things_). Each chip carries `{ id, label, ref, kind }`:

- **`ref:'node'`**: a page/note. (Notes are markdown so they can't _author_
  mentions, but they're valid _targets_.)
- **`ref:'entity'`**: a person/project/place. ("Person" is an `entities` row,
  never `auth.users`.)

Edges are built **by id**, in the extractor's `reconcile_entities` step, after
its NER pass, `mentionRefs` (`@mantle/content`) splits the doc's chips into
entity ids and node ids:

- entity refs → `entity --mentioned_in--> page` (guaranteed regardless of NER
  recall; deduped against the NER pass);
- node refs → `node --references--> node` (backlinks); self-refs and deleted
  targets skipped.

Both are tagged `data.explicit:true` and fully idempotent: the step clears the
node's inbound `mentioned_in` _and_ its outbound `references` before rebuilding
(Phase-4b rule), so re-commits never duplicate. Single edge writer (the
extractor), no commit-path edge code. The mention name also lands in
`doc_text`, so NER still contributes edges for _un-chipped_ names typed as
plain text.

### Chunked retrieval (`content_chunks`, Phase 4)

A long document squeezed into one embedding searches poorly. The extractor now
also writes **per-section chunks**:

- `chunkDocText()` ([`packages/content/src/chunk.ts`](../packages/content/src/chunk.ts))
  greedy-packs lines to ~1500 chars, tracking the current heading as section
  context; long docs → many chunks, short docs → one.
- The extractor's `write_chunks` step **deletes the node's chunks then
  re-inserts** (idempotent, re-extract replaces, never accumulates), embedding
  each chunk.
- `searchChunks()` ([`packages/search/src/chunks.ts`](../packages/search/src/chunks.ts))
  does cosine search over `content_chunks`, joined to the node. Exposed via the
  MCP `search_chunks` tool. (Migration `0040`.)

This is generalised, not pages-specific, long emails/files benefit too.

---

## 6. What happens on edit + re-save (re-extract semantics)

A frequently-asked question; verified against the extractor. When a node is
re-indexed, derived memory core data is **rebuilt, not duplicated**:

| Artifact                                      | On re-extract                                                                                             |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `data.summary` + `embedding`                  | overwritten in place                                                                                      |
| Entities                                      | `reconcileEntity` reuses by name (no duplicate rows)                                                      |
| Facts                                         | vector-dedup + ADD/UPDATE/DELETE/**NOOP** classifier (an LLM call per candidate when a near-match exists) |
| `content_chunks`                              | delete-for-node, then re-insert (idempotent)                                                              |
| `mentioned_in` edges (inbound)                | **cleared for the node, then re-inserted** (idempotent)                                                   |
| `references` edges (outbound page→node links) | **cleared for the node, then re-inserted** (idempotent)                                                   |

The last row was a fix landed in Phase 4, previously the extractor _appended_
`mentioned_in` edges on every run, so re-extracts accumulated duplicates. Both
new derived artifacts (chunks, edges) follow the same **delete-then-rebuild
per node** rule.

**Re-extract is not free**: each runs the summary LLM and the fact classifier.
This is exactly why pages use draft/commit (re-extract only on deliberate
commit), and why short content's re-extract cost is bounded by the embedding
cache + `extract_cost_cap_micro_usd`.

---

## 7. Surfaces

- **Web API:** `/api/pages` (list/create), `/api/pages/[id]` (get/patch/delete),
  `/api/pages/[id]/draft` (PUT), `/api/pages/[id]/commit` (POST),
  `/api/mentions/search` (mention/link autocomplete, pages, notes, entities;
  read-only).
  Where pages sit (their folders) is the pages tree's: `GET /api/tree/pages`
  ([folder-tree.md](./folder-tree.md)); `POST /api/pages` takes `folderId`
  and `POST /api/pages/:id/move` files a page in a folder.
- **MCP (read-only for pages):** `page_list`, `page_get`, plus `search_chunks`
  (passage-level vector search across all content).
- **In-app agent (read + write):** the web assistant's builtins include
  `page_create` (pass `folder_id` to file it in a pages folder) / `page_update` / `page_delete` / `page_list` / `page_get`
  ([`packages/tools/src/builtins-pages.ts`](../packages/tools/src/builtins-pages.ts)),
  block-addressed edits (`page_block_*`), `page_move` (into a folder) and
  `page_split` (break a long page into pages along its headings, next to it,
  see §8 Phase 4b).
  Authoring goes through `markdownToDoc` (the LLM writes the rich-markdown
  dialect, not raw ProseMirror JSON), see [`rich-writing.md`](./rich-writing.md).
  _(The MCP surface above is still read-only; only the in-app agent authors.)_
- **Public sharing:** a page can be shared read-only at `/s/[token]`, see
  [`sharing.md`](./sharing.md). Offered on the **list preview** as well as in
  the editor, so sharing doesn't mean opening the page first. The preview's
  link serves the last committed content (sharing.md §7).
- **Reading, not just writing:** the preview header carries the same
  `<FocusToggle />` the editor does. Focus mode hides the shell's four chrome
  regions, and on a list screen it drops the list column too
  (`components/layout/focus-layout.ts`) so the page gets the whole viewport,
  otherwise the chrome would go and the biggest distraction would stay. The
  list is hidden rather than unmounted, so search text, scroll position and
  page number survive the round trip. The toggle is the only control in and
  out; the shell also drops focus on any change of PATHNAME, so selecting
  another row keeps it while navigating to a different screen ends it. Draw's
  preview works the same way ([`draw.md`](./draw.md)).
- **Export to Word (`.docx`):** a page (or a note) renders to a real Word
  document via `renderDocx` in `@mantle/content`; it walks the same ProseMirror
  tree the email renderer does, embedding page images through an injected loader;
  notes reach it through `markdownToDoc`, so one renderer covers both.
  `resolveExport()` dispatches by node type (`page`/`note` → `.docx`, `table` →
  `.xlsx`; see [`tables.md`](./tables.md)). A **Download** button in the page /
  note detail header hits `GET /api/export/[id]`; the `export_node` agent tool
  saves in Auto-filed / Exports when the caller may change it (the owner or an
  Admin Moderator), else at the top of Files (a dedicated `export` tool group
  granted to the persona + Pages / Ledger). OOXML opens cleanly in Word / Google
  Docs / LibreOffice.
- **Export to PDF:** `GET /api/export/[id]?format=pdf` prints the page (or a
  drawing's committed snapshot) through its own `/print/pages/<id>` surface
  with a render cookie for the acting admin: through the documents engine
  (Gotenberg, [`documents.md`](./documents.md)) when the Documents service is
  on, else the browser sidecar. The print options are query parameters,
  validated with safe defaults (`server/web/lib/print-options.ts`):
  `paper=a4|a3|a5|letter|legal`, `landscape=1`, `margin=<mm>` or
  `margin_top`, `margin_right`, `margin_bottom`, `margin_left` (0 to 60),
  `header=<text>`, `footer=<text>` (200 characters, text only) and
  `page_numbers=1` ("Page N of M" at the bottom right; a header or footer
  line grows its margin to 14 mm). Both engines honour them; the client's
  Export menu adds them to the download link (a mantle-client follow-up).

---

## 8. Known sharp edges / deferred

- **Editor reliability + polish (2026-05-24/25).** A pass over the worst jank:
  the block **drag handle** is centred on its row and lives in the editor's left
  padding so it no longer vanishes before you can grab it; the **slash / @-mention
  popups** reposition via a `ResizeObserver` + viewport clamp (no more first-open
  jump) and no longer close when the autosave fires (the autosave re-render was
  re-applying `editor.setOptions` + re-registering the drag-handle plugin,
  memoizing `editorProps` + the `<DragHandle>` props fixed it). The **divider**
  is a soft fade and **tables** get themed rounded corners. NOTE: an earlier
  finishing-batch (sub/superscript, text-align, audio, emoji, YouTube,
  details/toggle, full table ops) was built then **fully reverted**: only the
  colours + the reliability/polish above survived. Don't re-pitch the reverted
  set without solving their specific issues (see the project memory).
- **Backlinks panel + node-chip navigation**: ✅ **built.** `listBacklinks`
  (pages.ts) resolves inbound `references` edges; `<PageBacklinks>` renders a
  "Referenced by" section at the foot of the page; node-link `@`-mention chips
  navigate on click (`nodeHref` + the editor's `handleClick`). See the
  backlinks commit.
- **Responder/assistant chunk retrieval**: ✅ **built + eval-covered** (commit
  `9afbcd0`, "auto-chunk retrieval"). `loadConversationContext`
  ([`packages/runtime/src/agent/conversation.ts`](../packages/runtime/src/agent/conversation.ts))
  calls `searchChunks` (default `chunk_limit=3`, 0.65 cosine cutoff, keyword-found
  passages exempt since 2026-10-04, salience-
  aware, system-docs + telegram excluded) and injects the passages as the
  prompt's "Relevant passages" block, on **every** surface (web assistant +
  Telegram responder share this path). The recall eval's `prod` row counts
  `chunkHits` and a dedicated `chunks` retriever measures it
  ([`docs/recall-eval.md`](./recall-eval.md)).
- **Public sharing**: ✅ built (generalised to all content types). Revocable
  share tokens, a public `/s/[token]` route, a server-side sanitized
  JSON→HTML renderer, and scoped serving of embedded private assets. See
  [`sharing.md`](./sharing.md).
- **Tables:** whole-table delete via the block handle; per-row/column delete
  not yet wired. `+` adds relative to the current cell.
- **Columns:** fixed 2/3/4 via the slash menu, no drag-to-create or resize
  (the genuinely hard 80% of Notion columns), by design.
- **Image/file embeds**: ✅ built. `image` + `fileEmbed` nodes
  (`components/page-editor/image.ts`, `file-embed.ts`) reference a backing
  `file` node by id (upload via `POST /api/files/files`, serve via `?raw=1`).
  Insert via the slash menu or drag-and-drop / paste (`upload.ts` +
  `page-editor.tsx` handleDrop/handlePaste). Images also parse from markdown
  `![](…)`, so Saskia can embed by URL.
- **Formulas**: ✅ built. KaTeX via `@tiptap/extension-mathematics`
  (`inlineMath` `$…$`, `blockMath` `$$…$$`); stylesheet imported in
  `app/layout.tsx`; `latex` source flows into `docToText` for indexing.
- **Pages agent**: ✅ built (Phase 2a). Slug `pages`, role `custom`,
  model `anthropic/claude-sonnet-4.6`. Granted page tools (sans
  `page_update` and `page_delete`) + file + search tools. Writes to
  `draft_doc` only via `page_update_draft`; the live page is
  structurally protected. Saskia delegates page-edits to it via
  `invoke_agent({ agent_slug: 'pages', … })`. Seed: `bun run seed:pages`.
- **Block ids on every block-level node**: ✅ built (Phase 2b
  foundation). Every paragraph / heading / callout / column / list
  item / table cell / etc. carries an `attrs.id` (UUID, ~36 chars)
  that survives the editor's parse / serialize / save round-trip via
  the `BlockId` global-attribute extension. Source of truth:
  `@mantle/content`'s `ensureBlockIds` runs server-side on
  `markdownToDoc`, `getPage` (lazy backfill, legacy docs get ids on
  read, persisted on next saveDraft / commit), `saveDraft`,
  `commitPage`. The editor's `BlockId` TipTap extension preserves the
  attr on every block type so user edits don't strip ids placed by
  the agent.
  **Ids are UNIQUE per doc, enforced at both ends** (v0.120.1, a
  duplicated id makes every later twin unreachable: `findBlock`
  resolves the first match). Editor side: split/paste no longer copy
  an id (`keepOnSplit: false` + an `appendTransaction` plugin that
  mints missing ids and re-mints duplicates in place). Server side:
  `ensureBlockIds` re-mints any id that repeats an earlier block's
  (pre-order, first occurrence keeps it), so every read/save pass,
  including the `getPage` lazy backfill, self-heals docs and drafts
  corrupted before the fix. `replaceBlock` gives the first new block
  the target's id unconditionally (parse-minted ids would otherwise
  win and churn the address on every update).
- **`page_blocks_list` tool**: ✅ built (Phase 2b foundation).
  Lightweight TOC view: `[{ id, kind, depth, preview, meta? }]` per
  block, body NOT returned. Powers the agent's "what's in this page?"
  lookup. Agent reads the TOC, decides which blocks to touch (Phase
  2b mutation tools land next), then fetches only those.
- **Block-addressed editing tools**: ✅ built (Phase 2b). `page_block_get`,
  `page_block_update`, `page_block_insert_after`, `page_block_delete`. All
  write to `draft_doc`; first new block on `update` inherits the target's
  id (agent continuity); delete refuses to leave a container empty.
- **AI-assist side panel**: ✅ built (Phase 3a Pass 1). Side panel in the
  page editor, chat input, per-reply diff summary card (counts + collapsible
  per-change preview with red strike-through / green highlight), discard-
  draft button. Editor remounts on AI changes via prop-keyed effect.
  `/api/pages/[id]/ai-assist` invokes Pages via `invokeAgent`; Pages writes
  to `draft_doc`; user reviews + commits via the existing toolbar.
- **Editor visual diff (Phase 3a Pass 2)**: ✅ **built.** A "Review" mode in
  the editor paints exactly what Commit will publish vs the live page:
  - `computeDiffOverlay` ([`page-diff.ts`](../packages/content-core/src/page-diff.ts))
    turns (committed `doc`, draft) into the sets to paint, added (top-most),
    changed (deepest, so a changed inner block borders, not its shell), and
    TOP-LEVEL removed blocks with the text + anchor to ghost them. Pure +
    tested; recomputed client-side on every draft change so it always matches
    "what Commit will publish".
  - `DiffReview` ([`diff-review.ts`](../jackdaw/components/page-editor/diff-review.ts))
    is the editor overlay (same meta-driven decoration pattern as `focus-marks`):
    node borders for added (green/chart-4) + changed (amber/chart-5), and
    **widget "ghost" cards** for removed blocks (red, struck-through) rendered
    where they used to be, the only way to show a deletion, since removed
    content isn't in the draft. Never mutates the doc.
  - **Per-block Discard / Restore**: each added/changed block gets a hover
    "Discard" pill; each ghost a "Restore" button. They dispatch a bubbling
    `mantle:diff-action` event; `page-detail-client` does the surgery (revert a
    changed block to committed, delete an added block, re-insert a removed one)
    on the live doc, which autosaves + recomputes the overlay. Commit = accept
    all; the AI panel's Revert = reject all.
  - Toolbar **Review** toggle (auto-on after an AI run) with a change count;
    the ‹ › nav cycles the added/changed blocks.

  See [architecture.md §9g](./architecture.md#9g-web-assistant--full-multimedia-parity-with-telegram)
  for the surrounding /assistant context.

- **Gutter focus marker**: ✅ **built (2026-05-28).** A left-gutter
  "highlighter" for marking _many_ sections of a page, then handing exactly
  those blocks to Pages, the scalable answer to "rephrase these bits, leave
  the rest alone". Deliberately NOT a pen-over-text highlighter (that fights
  ProseMirror's selection model and spans partial blocks); the gutter maps
  cleanly onto the Phase 2b stable block ids.
  - `focus-marks.ts`, editor-only extension; highlights a SET of blocks by
    `attrs.id` via ProseMirror node decorations (left accent bar + tint).
    Driven by a meta transaction, so it never mutates the doc (and
    `PageEditor.onUpdate` now guards on `transaction.docChanged`, so a
    meta-only mark push can't trip autosave). Same decoration primitive the
    Phase 3a Pass 2 visual diff will reuse.
  - `focus-gutter.tsx`, a strip over the editor's 2.5rem left padding,
    shown only in marker mode (the drag handle steps aside). Drag → mark a
    contiguous run (added to the set; repeat for multiple ranges); click a row
    → toggle. Resolves blocks off `data-block-id` in the rendered DOM, hit-test
    by vertical rect (x/scroll-independent); id-less unsaved blocks skipped.
  - State lives in `page-detail-client` ("Mark" toolbar toggle + count + Clear),
    persisted per page in `localStorage` (survives reload + the AI-change
    editor remount); never serialized into the document.
  - Hand-off: the AI-assist panel shows "Focusing N marked sections" and sends
    `focusBlockIds`; `/api/pages/[id]/ai-assist` injects a FOCUS directive
    (`lib/focus-directive.ts`) telling Pages to operate ONLY on those ids and
    leave the rest byte-for-byte. **No new agent tools**: Pages already edits
    by block id; the marker just names the targets.
  - Deferred (next slice): **gutter break → new page**, a between-blocks
    "break here" / "extract marked range → new page" that creates a page from
    the selected blocks, next to this one, and drops a page link card in
    their place (Phase 4c realized through the gutter).

- **Block-editor safety skill (architectural note, not slated)**: Pages's
  HARD RULE block grew organically over the testing days (preserve words,
  preserve block kind, use `kinds` filter, mandatory pre-flight checks).
  If/when a second agent needs to do block-level edits (e.g. a future
  "Code Reviewer" agent editing pages, or Phase 4's split tool needing a
  doc surgeon), extract the rule set into a shared skill so the wisdom
  isn't trapped in one agent's `system_prompt`. Skills already support
  this shape (text + tool_slugs); the pattern matches `rich_writing`,
  which Pages + Saskia both attach. Don't extract prematurely, premature
  abstraction is its own cost; do it when the duplication actually arises.
  Origin: 2026-05-27 testing conversation, Alex's prompt: _"we must
  remember Skills... maybe design a more structured ruleset for the
  models that does tasks like pages."_

- **Hierarchy / sub-pages (Phase 4)**: **4a + 4b + 4c shipped 2026-05, and the
  NESTING RETIRED 2026-09-30 (folder system phase 7).** Pages no longer nest:
  a page is never the parent of another page, and a page's place is its
  folder in the pages tree ([folder-tree.md](./folder-tree.md), "Pages").
  Migration 0210 filed the old hierarchy into folders. What stayed:

  - **The page link card** (`childPage`, `[Title](page:<page-id>)` on its
    own line; `components/page-editor/child-page.ts` in jackdaw): a link to
    another page that refreshes its title and icon, and an embed edge (a
    shared page opens what it links to while it is shared). The `/page`
    slash command makes a new page NEXT TO this one (same folder) and
    inserts its card.
  - **`page_split`** (4b): every heading of the chosen level becomes a page
    of its own in the same folder; the source becomes a table of contents of
    link cards, written to draft. **`page_extract_section`** (4c) lifts one
    section into a page next to the source. Both byte-faithful, both
    indexing each new page on its own: the scaling lever for documents too
    big to hold in one transform.
  - **The Folder index block** (`folderIndex`, `[Folder index](folder:<id>)`
    or `folder:here`): a live, title-only list of a folder's pages, as the
    reader sees it, in place of what sub-page cards did for navigation.

  What went: `nodes.parent_id` on pages (cleared), `movePage` and
  `POST /api/pages/:id/move { parentId }` (it takes `folderId` now, through
  the tree's item move with the visibility confirm), `childCount` and
  `parentTitle` on list rows, `countPageDescendants`, the delete warning
  about nested pages, and the "Share sub-pages" cascade on a link
  (`setShareCascade`, `POST /api/shares/cascade`, `page_share`'s
  `children`): a set of pages is shared by sharing its folder.

---

## 9. Reading the code

1. `packages/db/src/schema/pages.ts` + `content-chunks.ts`, the storage.
2. `packages/content/src/pages/`, CRUD (`read.ts`, `tree.ts`) + draft/commit (`draft.ts`).
3. `packages/content/src/doc-to-text.ts` + `chunk.ts`, the memory core serializers.
4. `jackdaw/components/page-editor/extensions.ts`, the editor schema; follow
   imports for each feature.
5. `jackdaw/app/(app)/pages/[id]/page-detail-client.tsx`, the autosave/commit
   state machine.
6. `server/api/src/agent/extractor.ts` `write_chunks` + `reconcile_entities` steps,
   how a page reaches the memory core.
