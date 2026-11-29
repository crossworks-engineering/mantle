# Tables

Typed database grids, the Airtable/Notion-database content type. Where **Pages**
([`pages.md`](./pages.md)) is rich _prose_ (TipTap/ProseMirror, free-text table
cells), **Tables** is structured _data_: typed columns, per-row addressing,
totals, formulas, sort/filter views, and spreadsheet import. It exists because
coercing a real data table out of the Pages editor is a fight; Pages tables have
no column types, no totals, no formatting, no clean way to say "update row 3".

Since v2.1 a Table is a **workbook**: one node = one SQLite file = N **tabs**
(worksheets, like Excel). A multi-sheet spreadsheet imports as one Table with a
tab per sheet; `table_sql` joins across tabs; a **reference column** in one tab
offers values from another tab's column.

Tables mirrors Pages, one layer per concern, so the two share the same tree,
search, draft/commit, delegation, and memory-core-indexing machinery.

| Concern             | Pages                                                 | Tables                                                                                     |
| ------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Node type           | `nodes.type='page'`                                   | `nodes.type='table'`                                                                       |
| Sidecar             | `pages` (`doc`/`doc_text`/`draft_doc`/`version`)      | `tables` (registry: `storage_path`/`stats`/`shape_hash`/`draft_rev` + legacy JSONB mirror) |
| Source of truth     | ProseMirror `doc`                                     | the **workbook file** (`TABLE_DB_DIR/<owner>/<node>.sqlite`)                               |
| Addressing          | `block-ids.ts` (UUID per block)                       | native stable `tab.id` / `column.id` / `row.id`                                            |
| Pure ops            | `block-edit.ts` / `block-list.ts`                     | `table-model.ts` (doc) + `packages/tabledb` ops (file)                                     |
| Derived text        | `doc-to-text.ts`                                      | L1 profile + schema chunks (`packages/tabledb/src/profile.ts`, `schema.ts`)                |
| CRUD + draft/commit | `packages/content/src/pages/` (`read`/`tree`/`draft`) | `packages/content/src/tables/` (`read`/`write`/`draft`) + `table-storage.ts`               |
| Builtin tools       | `builtins-pages.ts` (`page_*`)                        | `builtins-tables.ts` (`table_*`)                                                           |
| Specialist agent    | `Pages` + `rich_writing`                              | `Ledger` + `table_authoring`                                                               |
| UI                  | `/pages` + TipTap                                     | `/tables` + TanStack grid + workbook tab bar                                               |

---

## 1. The data model

`packages/content-core/src/table-model.ts` is the doc-shaped heart: a pure, DB-free,
**browser-safe leaf** (Web Crypto, no `node:crypto`) so the API, the agent
tools, and the client grid all share one implementation.

```ts
type TableDoc = {
  // ONE tab's grid
  columns: Column[];
  rows: Row[];
  aggregates?: Record<columnId, AggregateKind>; // footer totals
  views?: View[]; // saved sort + filter
};
type WorkbookDoc = { tabs: (TableDoc & { id?; name })[] }; // multi-tab write shape
type Column = {
  id;
  name;
  type:
    | 'text'
    | 'number'
    | 'currency'
    | 'percent'
    | 'date'
    | 'datetime'
    | 'checkbox'
    | 'select'
    | 'multiselect'
    | 'url'
    | 'formula'
    | 'reference';
  format?: { currency?; decimals? };
  options?: { id; label; color? }[]; // select / multiselect
  formula?: string; // formula columns
  ref?: { tabId; columnId }; // linked (reference) columns — source
  width?: number;
};
type Row = { id; cells: Record<columnId, CellValue> }; // ← the addressing unit
```

Every tab, column, and row carries a **stable id**: the native addressing
primitive. "Update row X on tab Y" maps straight onto ids; no tree walking.

Pure ops (all return a new doc): `addRow`/`updateRow`/`deleteRow`/`setCell`,
`addColumn`/`updateColumn`/`deleteColumn` (re-coerces cells on a type change),
`setAggregate`, `computeAggregate`, `applyView`, `setView`, `ensureTableDoc` /
`ensureWorkbookDoc` (tolerant normalisers), `tableDocFromGrid` (the import
assembler), and `diffTableDocs` (doc diff → draft-op batch; the grid's save
path, see §5).

### Linked (reference) columns (v2.1)

`type: 'reference'` + `ref: {tabId, columnId}`: a **convenience picker** that
offers values from another tab's column, Excel data-validation style. It is
NOT a relationship; the picked value is **copied as plain text at pick
time** (no row-ids, no join, no live-follow: renaming a source value does not
propagate, by design, better for `table_sql`, which just sees an ordinary
column). Same workbook only (`table_sql` can't `ATTACH` other files).

A reference **stores as `select` (text)**: the engine's `storageType()` maps
`reference → select` at every storage/read/filter site, so linked cells
round-trip through the proven select path (the v0.136.0 single-text reference,
forward-compatible, no migration).

In the grid: **Link column…** in the type menu when unlinked; once linked, a 🔗
icon left of the type icon opens a menu (**Change source…** · **Delete link**).
Picking a standard type unlinks; delete-link keeps values as plain text. Via
tools: `table_column_add` / `table_column_update` take `reference: {tab, column}`.

Soft integrity: free text allowed, values missing from the source flagged
`DANGLING REFS`; deleting the source degrades to plain text, values intact. A
linked column advertises its source edge everywhere schema is
(`describeWorkbook().columns[].refersTo`, the profile, the schema chunk "Join
edge: …").

### Formulas: `table-formula.ts`

Same-row scalar expressions, referencing columns by name in braces:
`{Qty} * {Price}`, `ROUND({Total} * 0.15, 2)`, `IF({Paid}, 0, {Due})`. Evaluated
by **mathjs** (pinned at 15.2.0) through a thin compatibility layer,
`table-formula-mathjs.ts`. Broken/hostile input returns `null` (renders blank,
never throws). Formula columns are read-only, recomputed on read via
`resolveCell`, never stored in the file, and omitted from the SQL views. No
cross-formula references (cycle guard), no cross-row math (that's aggregates),
no cross-tab formulas.

**Joining text uses `CONCAT`, not `+`.** `+` is arithmetic only, as in Excel
(which uses `&`) and Airtable (`CONCATENATE`). This is deliberate: making `+`
loose enough to concatenate means loosening mathjs's type discipline, and that
discipline is what makes unit arithmetic work, an early cut of the migration
extended `+` for strings and silently broke `1 ft + 2 ft`.

Blank and unknown references still read as `0`, applied when binding the scope
rather than in the type system, so spreadsheet ergonomics cost nothing at the
unit layer.

`table-formula.ts`, the previous hand-written tokenizer + recursive-descent
parser, is retained for one release as a revertible fallback and as the
baseline in `table-formula-diff.test.ts`, which runs every expression through
BOTH engines and fails if they disagree outside a declared list. Nothing else
should import it.

---

## 2. Storage: the workbook file + the registry (v2)

Each table lives in its own SQLite file: `TABLE_DB_DIR/<ownerId>/<nodeId>.sqlite`
(+ `.draft.sqlite` while uncommitted edits exist). `TABLE_DB_DIR` defaults to
`/data/table-dbs` in compose, **both** `web` and `api` mount it (tool handlers
run in both processes; the `/debug` sanity check screams if a file is visible
from one side only). Engine: `packages/tabledb`.

In-file layout (engine-managed; agents/users never run DDL): `_meta`, `_tabs`,
`_columns` (incl. `ref_json`), `_views`, `_aggregates`, one physical table
`t_<tabid>` per tab (`_rid` PK + `_pos` row order + `c_<colid>` columns), a
display-named SQL **view** per tab (what `table_sql` queries), and an FTS5
trigram shadow `t_<tabid>_fts` per tab on published files (drafts never carry
shadows; promote rebuilds them).

The Postgres `tables` row is the **registry + lock spine** (migration `0120`):
`storage_path` (NULL = legacy JSONB), `size_bytes`, `stats` (per-tab counts),
`shape_hash`, `engine_version`, `draft_rev` (the draft-op etag). Every writer,
UI autosave, agent op batch, migration, serializes on
`withTableRegistryLock` (`SELECT … FOR UPDATE`).

**Draft/commit:** edits land on the draft file as **op batches**
(`applyTableOps` → `applyOpsToFile`, atomic per batch, `draft_rev` etag; a
stale `if_rev` gets 409). Commit **promotes the server draft**: VACUUM-INTO
snapshot → atomic rename over the published file → FTS rebuild → stats/shape
re-derived from the file. The client never posts the doc at commit time, so a
windowed doc can never truncate the table. Commit is the **only** path that
re-indexes (one extraction per commit, cost-safe).

**Limits:** the doc materializer loads ≤ `MATERIALIZE_MAX` (10k) rows per tab,
beyond it reads go windowed (keyset/offset over the file) and whole-doc writes
are refused. Imports go up to `TABLE_IMPORT_MAX_ROWS` (default 2M) and error
explicitly past it, part-splitting is dead.

**Legacy JSONB:** pre-v2 tables migrate lazily (first write) and via a
background sweep (5/tick, 5-min interval). The JSONB `data`/`draft_data`
columns stay dual-written as a rollback mirror **only** for single-tab,
in-window docs, a multi-tab workbook's file is its sole carrier.
`retire-table-blobs.ts` retires the blobs one release after v2.

**Durability:** the scheduled backup and `db-dump.sh` snapshot every workbook
(VACUUM INTO) alongside `pg_dump`; boot/CI/prod-image probes verify
`node:sqlite`; a missing published file throws (`mustExist`, never silently
recreated).

### Indexing: profile + schema chunks, never rows

Rows are **never embedded** (§12.1 amendment: row dumps were the dominant chunk
pollution on a production memory core). A table indexes as:

- one **profile** chunk (title + tab summary + LLM overview),
- one **schema** chunk (v2.1 P3): the data dictionary, tabs, columns, types,
  row counts, view + FTS names, reference join edges, so retrieval lands on
  schema and grounds a `table_sql` call directly,
- one **profile > _tab_** chunk per tab (columns, distinct counts, top values,
  identifier-like/prose/`MIXED DATE FORMATS`/`DANGLING REFS` flags).

The extractor also writes a one-line `schemaDigest` into `nodes.data`, which
the **corpus map** renders inline for every table entry. The first 200 rows
(spent across tabs) live only in `tables.data_text` for list ILIKE. The
`shape_hash` gate keeps the LLM summary when a commit didn't change the shape,
cell edits refresh only the cheap deterministic layers.

---

## 2b. Tables vs. built spreadsheets

Two things in this system produce an `.xlsx`, and they are not alternatives:

|           | `table_create` / `table_from_file` → `export_node`      | `sheet_build`                         |
| --------- | ------------------------------------------------------- | ------------------------------------- |
| Produces  | a stored table under `/tables`, downloadable            | a file under `/files`, nothing stored |
| For       | data the user keeps querying, filtering, adding rows to | a document the user sends             |
| Rows      | typed, addressable by stable id, editable later         | written once                          |
| Structure | one grid per tab                                        | title block + grid + totals           |

**A table is data you query; a sheet is a document you send.** Both writers
share one palette ([`packages/content/src/xlsx-style.ts`](../packages/content/src/xlsx-style.ts))
so files from either look like they came from the same place — no colour should
ever be defined outside that module.

`sheet_build` ([`build-sheet.ts`](../packages/content/src/build-sheet.ts)) takes
rows as objects keyed by column `key`, never positional arrays: a value omitted
from an array shifts every column after it, producing a file that is wrong and
looks right. It is capped at 10 sheets / 5,000 rows a sheet / 20,000 total —
past that the data is not a document, and belongs in a table.

---

## 3. Import: `@mantle/files/sheet-to-grid`

`parseSheetToGrid(buf)` (exceljs; `async`) → one `ParsedSheet` per non-empty sheet, each
with typed columns (inferred from every row: number/checkbox/date/datetime/text,
UTC-safe date detection, so text in a number column at any row makes it a text
column and no value is lost) + aligned rows. `tableDocFromGrid` assembles a
`TableDoc` per sheet. **One workbook per file: every sheet becomes a TAB** of
the same table (v2.1), no more sibling-table splitting. (CSV has no real
types, so its `true`/`false` infer as text, retype in the UI; xlsx booleans
infer as checkbox.)

Ingest paths call **`parseSpreadsheetToGrid(buf, ext)`** instead — same thing,
and it runs in the parser service: a legacy `.xls` / `.xlsb` is converted
to `.xlsx` first (via anydoc, `packages/files/src/legacy-sheet.ts`) so every
import path produces identical grids ([parser.md](parser.md)).

`parseTextToGrid(text)` is the same path for **pasted tabular text** (markdown
pipe table, TSV, or quote-aware CSV, parsed with `fast-csv`) → the
`table_from_text` tool.

**A Table comes from a person asking.** On the Tables screen, `POST
/api/tables/import` takes a multipart `file` (`.xlsx`, `.xls` or `.csv`, up to
64 MB, buffered) and makes a new committed Table with every sheet with rows as a
tab, where New table would put it (`?ws=`). Whoever may press New table may use it.
No file lands in Files. Each import starts one paid summary, so the route has a
limit (`tablesImport`, 30 an hour per login). `table_from_file` makes one from a
file already in Files, and stamps `sourceFileId`. Each is a copy, with no link to
the file's later bytes.

**An upload in Files makes a database, not a Table.** A spreadsheet uploaded
_anywhere_ (Files screen, chat attachment, email, Telegram) gets a read-only
database that stays with the file, read with `file_sql`
([file-ingestion.md](file-ingestion.md), section 3b). On a box with no
`MANTLE_NO_AUTO_TABLES` line it also becomes ONE Table with a tab per sheet
(`maybeAutoTableSpreadsheet` in `server/api`), published, indexed, deduped by
`data.sourceFileId` so a re-ingest never doubles. Sheets are capped at
`MAX_AUTO_TABLE_TABLES` (20) tabs per upload. That Table takes the file's home and
grants once, when it is made, and is an ordinary item after that
(docs/workspaces.md, "Parts of a file").

**No app reads a Table.** Apps have no Table access, even when the running member
has the Write switch (owner decision, 2026-11-05). An app reads a file's rows with
`file_sql`, keeps its own rows in `host.db`, and may give people a read-only Table
with an app export. See [app-authoring-guide.md](app-authoring-guide.md).

---

## 4. Tools + the Ledger agent

`packages/tools/src/builtins-tables.ts`, the `table_*` builtins. Every
row/column/query/view tool takes an optional **`tab`** (name or id; default:
first tab).

Reads: `table_list`, `table_get` (advertises `tabs` + the SQL surface),
**`table_schema`** (the data dictionary for up to 20 tables in ONE call,
survey before fetching any rows), **`table_sql`** (read-only SELECT over the
per-tab views, in a child process killed at its deadline, with a kernel
memory limit of 1024 MB per child, 16 MB a value and 16 MB a reply
(`packages/tabledb/src/sql-runner.ts`), row caps, FTS `MATCH` with
double-quoted terms; cross-tab JOINs are just SQL, the schema chunk names the
join edges), `table_rows_list`, `table_row_get`, `table_query` (filter-object
lookups with parity-gated SQL pushdown; aggregates over the full matched set),
`table_aggregate` (GROUP BY).

Edits (→ the draft, atomic op batches, review hint): `table_row_add`/`update`/
`delete`, **`table_rows_add`** (bulk append, up to 200 rows in ONE atomic
call; the right tool whenever an agent has more than a couple of rows to add,
instead of burning the per-turn tool budget row by row),
**`table_rows_upsert`** (bulk merge keyed on chosen column(s): new keys
added, changed rows patched, identical rows reported unchanged; the one-call
form of "refresh this table from an export"; with `key: ["@row_id"]` it
updates many rows by their row id instead, for a table with no unique key
column, and an unknown id rejects the whole call), `table_cell_set`, `table_column_add`/`update`/`delete` (add/update take
`reference: {tab, column}` for linked columns),
`table_set_aggregate`,
`table_set_view`, and the tab CRUD, **`table_tab_add` / `table_tab_rename` /
`table_tab_delete`** (refuses the last tab). Plus `table_create`,
`table_from_file`, `table_from_text`, `table_update` (metadata),
`table_commit`, `table_delete` (`requiresConfirm`), `export_node` (§6). Cells
accept column **name or id**. Oversized reads spill to the `read_result`
store. Windowed reads self-announce truncation (`truncated`/`next_offset`).

**The retrieval ladder** (taught by the `tool_grounding` skill): corpus-map
schema digest → `table_schema` → `table_sql`. Identifier-shaped terms with no
chunk hit sweep the tables' FTS shadows (`WHERE <fts> MATCH '"THE-TERM"'`).
Search only ever indexes a table's profile/schema, rows live behind
`table_sql`.

**"Ledger", the Tables agent** + **`table_authoring` skill** (system
manifest): granted the safe authoring subset (no `table_delete`) plus
file/search tools; wired into every entry agent's `delegate_to`. The skill
teaches the workbook model (tabs, reference columns), formulas, totals, views,
and the draft discipline: `table_rows_list` before editing, edits write to
draft, report `/tables/<id>`, only `table_commit` when the user says publish.

**History (apps first-class plan, Phase 4).** Every commit keeps the
published workbook it replaces on the table's history line (`node_snapshots`,
node_kind `table`, trigger `commit`): a hard link to the file the commit is
about to replace, under `TABLE_DB_DIR/_snapshots/<owner>/<table>/`, so it
costs no copy. Each kept entry is a whole workbook, so the newest 20 commit
entries stay per table, and only as many as fit in `TABLE_HISTORY_MAX_MB`
(default 512; the newest always stays); the owner's own
(`manual`) are never pruned and count against `APP_SNAPSHOT_MAX_MB` (shared
with the apps). Not kept: an app-bound table's sync (the app is the master),
and commits under a limited viewer, a non-Admin user's included (the
history is admin data; the personal spaces it also skipped were folded into
private workspaces by migration 0267). Tools (owner only, group `tables`, and on MCP):
`table_history`, `table_snapshot_create`, `table_snapshot_restore`
(`requiresConfirm`; puts the version into the DRAFT, `commit: true`
publishes it, `discard_draft` drops a draft in the way) and
`table_snapshot_delete` (`requiresConfirm`). `table_commit` takes a `note`.
REST: `GET/POST /api/tables/:id/history`, `DELETE …/history/:sid`,
`POST …/history/:sid/restore` (`{ discardDraft?, commit? }`, 409
`reason: 'draft'`), `GET …/history/:sid/download` (the `.sqlite` workbook).
The table backup copies `_snapshots`; the nightly `app-trash-purge` removes a
deleted table's history 30 days after its newest entry.

The `/tables/<id>` editor wires the global assistant overlay to the open grid
(`useSurfaceAssist`): Ledger edits the draft server-side and the grid reloads
it live; the header Commit/Discard publish or revert.

---

## 5. UI: `/tables`

**Master-detail shell** (`tables/page.tsx` + `tables-shell.tsx`): resizable +
collapsible left list (persisted), URL-driven selection/search/tags/pager,
`useRealtime(['table'])`. `/tables/[id]` redirects into `?selected=<id>`.

The editor (`[id]/table-detail-client.tsx` + `components/table-grid/`):

- **Workbook tab bar** (v2.1): switch (flushes pending edits), add
  (auto-switches), rename (double-click or menu), delete (falls back to the
  first tab; refuses the last). Tab changes are draft ops, Discard reverts.
- **Op-based saves**: the grid's whole-doc `onChange` is diffed
  (`diffTableDocs`) into an op batch scoped to the active tab and POSTed to
  `/draft-ops` with the `if_rev` etag (409 → reload). Legacy JSONB tables keep
  the whole-doc PUT. Reordering rows/columns isn't expressible as ops yet,
  single-tab tables fall back to a whole-doc save; multi-tab surfaces the
  limitation.
- **TanStack-backed typed grid**, virtualized (`@tanstack/react-virtual`):
  editable cells per type, number/currency/percent, date/datetime pickers,
  checkbox, select/multiselect combobox with inline create, **reference cells
  as a combobox that fetches the source column's distinct values**
  (`?distinct=` on the rows route, draft-first, typeahead, free text allowed),
  read-only formula. Column header menu (rename · retype · total · sort ·
  insert · delete); the retype menu excludes `reference` (create via the
  assistant / `table_column_add`, which takes the source).
- Past the materialize window the grid is a read-only leading window with
  "Load more" (per tab); edits go through the assistant's row tools.
- Import (xlsx/csv → tabs on this table's draft), export, emoji, the
  draft → **Commit**/Discard status machine. The list screen's Import makes a new
  committed Table (section 3).

API routes under `app/api/tables/`: `route` · `import` · `[id]` (`?tab=`) · `[id]/draft`
(whole-doc PUT) · `[id]/draft-ops` (op batches + `if_rev`) · `[id]/commit` ·
`[id]/discard-draft` · `[id]/rows` (windowed reads, `?tab=`, `?distinct=`) ·
`[id]/import` · `[id]/export`.

---

## 6. Export

- **`.xlsx`**: `renderXlsx` (`exceljs`-backed) maps the typed doc to formatted
  cells + a totals row. Web: the detail-header Download → `GET /api/export/[id]`.
  Agent: `export_node` saves in Auto-filed / Exports when the caller may change it
  (the owner or an Admin Moderator), else at the top of Files.
- **`.sqlite`** (v2): the workbook file itself via `[id]/export?format=sqlite`:
  a consistent VACUUM-INTO snapshot, openable in any SQLite client.

---

## 7. Deliberately deferred

Public sharing of tables (`/s/[token]` + a `renderTableDoc`), row/column
drag-reorder ops (the differ falls back today), cross-**workbook** references
(same-file only by design), reference row-id/FK mode with lookup columns,
cross-tab formulas, in-grid editing past the 10k window, real-time multi-cell
collab.
