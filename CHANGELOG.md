# Changelog

Notable changes per release. Releases are tagged `vX.Y.Z`; every tag builds
the `linux/amd64` image (`titanwest/mantle:vX.Y.Z`) and attaches the matching
deploy bundle. Entries begin at v0.103.0. Earlier history lives in git.

## v0.804.25: TIFF and PDF previews

- **Added:** a TIFF and a PDF get a thumbnail and a view copy. The parser draws page 1, then makes the small copy. It is cached by the file's bytes and asks no model.
- **Added:** an enterprise file type that a password locks says so, and names the lock. Nothing is decrypted.
- **Fixed:** two parser fixes for large pictures.
- Migration: `0411_raster_sheet_render_mark` (marks the whole-sheet pictures made before, so no file is read again).

## v0.804.24: the build identity

- **Fixed:** the build identity no longer freezes at 0.0.0, so the box status and the update check show the real version.
- No migration.

## v0.804.23

- Test fix only. No change for a box.

## v0.804.22: client pair v0.18.23

- The client pair is v0.18.23: the Bulletin board screen is in the base client, shown only by the edition switch.

## v0.804.21: edition switches

- **Added:** one switch per edition feature, with one answer in every process. The order: the box's `.env` (`MANTLE_EDITION_FEATURES`), then the settings pack, then the edition's default. A base box runs no edition feature.
- **Added:** `GET /api/shell` sends the edition switches (`features.edition`), so the client shows an edition screen only when it is on.
- **Changed:** the settings pack is part of the reconcile key, and `roll.sh` copies the pack to the box.
- **Note:** the compose file changes (the pack folder mount): roll with the release compose.
- **Docs:** `docs/editions.md`, "Edition switches".

## v0.804.20

- Build dependency update (actions/setup-node). No change for a box.

## v0.804.19: client pair v0.18.22

- The client pair is v0.18.22: the folder tree shows five folder levels.

## v0.804.18: five folder levels

- **Changed:** folders go five levels below a kind's root, not three.
- Migration: `0410_folder_depth_five`.

## v0.804.17: document limits

- **Changed:** the capacity limits of a memory core move to watch at 40,000 documents and split at 100,000.

## v0.804.16: dependency updates

- **Changed:** December minor and patch updates, @babel/parser 8 and chokidar 6.

## v0.804.15: box usage

- **Added:** the box status has a usage part: how much people use the box, as numbers only.

## v0.804.14

- **Docs:** the client ships no Node. Bun runs its box host; its tools still load the contract packages on Node.

## v0.804.13: backup snapshots

- **Fixed:** each backup run snapshots into its own folder, so two runs at the same time do not remove each other's snapshot.

## v0.804.12: client pair v0.18.16

- The client pair is v0.18.16: the Scan reader test checks the file size first, and Clear empties the file input.

## v0.804.11: scanned page reads

- **Fixed:** a scanned book page whose cut cannot start in the job's time is left for a later read, with a warning that names the run's time. A read again reads that page.
- **Docs:** the limit of the Scan reader check on a very large sheet.

## v0.804.10: client pair v0.18.15

- The client pair is v0.18.15: the Scan reader form and its texts.

## v0.804.9

- CI fix only. No change for a box.

## v0.804.8: the Scan reader reads the page picture

- **Changed:** the Scan reader's model reads the page picture itself. Claude Haiku 5.5 is the shipped model.
- **Changed:** an answer at the token cap is cut, an empty answer is no read, and a call has 120 seconds.
- **Fixed:** a scanned page whose picture is too large is drawn again smaller. A page picture past 7 MB is fitted.
- **Removed:** the PDF parser engine call.
- Migration: `0409_scan_reader_picture_model` (moves the boxes to the new model).

## v0.804.7: client pair v0.18.14

- The client pair is v0.18.14: company sign-in links and email change on the Users screen, and the page layout.

## v0.804.6: change a login's email

- **Added:** an Admin changes a login's email. The company sign-in link and the email are on MCP too (`user_email_set`, `user_sso_set`, `user_sso_list`).

## v0.804.5: the decider on every box

- **Changed:** the decider is required on every box. Missing uses are filled at boot, and `pdf_kind` is live with its page asks on.
- The client pair is v0.18.12 (the UI lift: solid cards and fields).
- Migration: `0408_decider_pdf_kind_live`.

## v0.804.4

- **Fixed:** a scanned page with a figure no longer fails the too-few-lines check.

## v0.804.3: client pair v0.18.11

- The client pair is v0.18.11: a read-only view of a PDF's DocLang file in Files.

## v0.804.2: DocLang view

- **Added:** a read-only view of a PDF's `.dclg` file for Files.

## v0.804.1

- **Fixed:** a legacy sheet file that holds a web page or a picture is read by its bytes, not its name.

## v0.804.0: DocLang

- **Changed:** a mixed PDF book writes its own `.dclg` file on DocLang 0.11. The Granite reader is retired.
- **Changed:** the `.dclg` file is a hidden part of its PDF.

## v0.803.34

- **Changed:** `roll.sh` refuses a box whose Postgres image has no digest.

## v0.803.33: show_image

- **Changed:** `show_image` lets the model see the picture it shows.

## v0.803.32: client pair v0.18.10

- The client pair is v0.18.10: the Recall edit area fills its box, and Agent control is in the profile menu.

## v0.803.31: the DocLang writer

- **Added:** a mixed book (text, forms and sheets) is read in page windows and written as one `.dclg` file beside its PDF, with the PDF's rights.
- **Docs:** `docs/pipelines.md`, "The DocLang writer".

## v0.803.30

- Enterprise reader fixes.

## v0.803.29

- **Fixed:** app data over MCP: `:host_me_name` is the login's display name, as in the app.

## v0.803.28: forms in sheets

- **Added:** a form in a workbook gets the tab Cells. A merged cell shows once in the text.
- **Fixed:** a table linked from the package root reads.

## v0.803.27: the DocLang file reader

- **Added:** the DocLang file Reader (`.dclg`). No model.

## v0.803.26: the DocLang reader

- **Added:** the AI worker kind `doclang_reader` and the Agent `pdf-doclang-read`, on demand only. A System user makes the worker by hand.
- Migration: `0407_ai_worker_kind_doclang_reader`.

## v0.803.25: client pair v0.18.9

- The client pair is v0.18.9: the settings pack's product name and logo, and list search finds names.

## v0.803.24: settings packs

- **Added:** the settings pack: a customer's product name, logos, feature defaults and manifest entries, read from a folder at boot. A bad pack never stops a box: it logs one line and shows its fault codes on the box status.
- **Note:** the compose file changes (the pack folder): roll with the release compose.
- **Docs:** `docs/editions.md`, "The settings pack".

## v0.803.23

- Enterprise reader fixes.

## v0.803.22

- Form read fixes.

## v0.803.21: form fields

- **Added:** the page option datasheet is split into form and datasheet. The Agent `pdf-form-read` reads form pages into the tab Form fields.
- **Changed:** every vision read runs at one low temperature (`VISION_READ_TEMPERATURE`, 0.1).

## v0.803.20

- **Fixed:** a workbook whose main namespace has a prefix reads, and sheets linked from the package root keep their names.

## v0.803.19

- **Fixed:** no too-few-lines check on a drawing sheet past A3.

## v0.803.18

- **Fixed:** a page the Scan reader's provider refuses as unparseable is drawn again and sent one more time.

## v0.803.17: client pair v0.18.6

- The client pair is v0.18.6: a picture zooms and pans, and a large one shows its small copy first.

## v0.803.16: picture view copies

- **Added:** a picture gets a view copy, a WebP of 2048 px, shown before the full file.

## v0.803.15

- Test file update only.

## v0.803.14

- **Fixed:** a folder delete that races an upload into the same name keeps the upload's bytes.

## v0.803.13

- **Fixed:** a date cell past the date range reads as empty, not as a failed workbook.

## v0.803.12

- **Changed:** the client compose passes `MANTLE_SERVER_ORIGIN_ALIASES` to the owner UI host.

## v0.803.11: appendBody

- **Added:** `task_update` takes `appendBody`: one stamped entry added to the end of a task's body, safe for two writers.

## v0.803.10: client pair v0.18.4

- The client pair is v0.18.4: the first click on a far link is faster, and a font is revalidated by its tag.

## v0.803.9

- **Fixed:** a scan read's error says why it gave nothing, and a scan read that could not run rests after its retries.

## v0.803.7 and v0.803.8: font and share caching

- **Changed:** a font is revalidated by the hash of its bytes, and the share bundle is cached by how each file is named.

## v0.803.6: client pair v0.18.3

- The client pair is v0.18.3: the edition slot and its menu items, the Activity queue strip, and a drawing's picture in the viewer and on its tile.

## v0.803.5: previews

- **Added:** a drawing file's render is its preview, one per file.

## v0.803.4

- **Fixed:** a drawing's render is drawn again on a person's read again.

## v0.803.3: edition manifest lists

- **Added:** the edition manifest stub holds HTTP tools, Recall maps and own pipelines.

## v0.803.2: queue counts

- **Added:** the extract queue's counts on `GET /api/activity`.

## v0.803.1

- **Added:** the app SQL time limit is a box setting (`APP_SQL_TIMEOUT_MS`).

## v0.803.0: the edition slot

- **Added:** the edition slot in base. An edition adds its own tools, routes, screens, manifest entries and themes over a base release, and never replaces a base file.
- **Docs:** `docs/editions.md`.

## v0.802.1

- Enterprise reader build changes.

## v0.802.0: Paper.js

- **Added:** apps and Present canvases can use Paper.js (paper-core) to edit line work.

## v0.801.3

- **Changed:** the MCP server instructions fit in 2,048 characters.

## v0.801.2

- Enterprise reader fixes.

## v0.801.1

- **Fixed:** an extract part whose answer does not parse is asked once more.

## v0.801.0: Claude keeps what it learns

- **Added:** three MCP tools: `brain_brief` (the context an in-app turn gets, with no model call), `chat_record` (a login records a question and a short answer; facts become a learned note) and `skill_get`.
- **Added:** after 15 calls with no record, one reminder line in a tool reply, once per session.
- **Changed:** every MCP call row is kept. The 90-day reap is gone.

## v0.800.3

- **Fixed:** a restart closes the trace rows the stopped process left running.

## v0.800.2: parser copies

- **Added:** extra parser copies (`PARSER_EXTRA_COPIES`). The client spreads jobs over them.
- **Docs:** `docs/parser.md`, `docs/deploy.md`.

## v0.800.1: Postgres memory per box

- **Added:** Postgres memory settings per box: `PG_SHARED_BUFFERS`, `PG_EFFECTIVE_CACHE_SIZE`, `PG_MAINTENANCE_WORK_MEM`, `PG_WORK_MEM` and `PG_SHM_SIZE`.
- **Note:** the compose file changes: roll with the release compose.

## v0.800.0: the phone and narrow layouts

- The client pair is v0.17.13: heavy panes load when an item opens, and the screens work on a narrow window and a phone.

## v0.712.63: the app publish guard

- **Added:** an app draft records its last writer. A publish of another login's draft, or of one with no writer, asks a confirm.
- Migration: `0406_app_draft_updated_by`.

## v0.712.62: the reranker

- **Added:** the reranker: an AI worker that orders the passage search's hits. It is on by default, through OpenRouter.
- Migration: `0405_ai_worker_kind_reranker`.

## v0.712.61

- **Fixed:** a model read of nothing is partial (`model_unread`), so the gap shows and the file is on the list to read again.

## v0.712.60: client pair v0.17.12

- The client pair is v0.17.12: folders in pages of 500, the glossary's names, and errors read by their code.

## v0.712.59: one grant rule

- **Changed:** the grant rule is written once in SQL. The statement guards and the row rules are made from the access matrix at migrate.
- Migrations: `0403_chunk_access_copies_gone` and `0404_one_grant_rule`.
- **Docs:** `docs/edit-check.md`.

## v0.712.58: client pair v0.17.11

- The client pair is v0.17.11: the client names its oldest memory core (v0.712.38) and drops the code for older ones.

## v0.712.57

- **Changed:** tool aliases are for builtins only, and timers keep the checked arguments.

## v0.712.56

- **Changed:** one save behind the AI worker routes and tools.

## v0.712.55: one name per thing

- **Changed:** a memory core is called a memory core everywhere a person or a model reads it (it was "brain"). Tool names, env vars and paths do not change.
- **Added:** one table of error codes. A tool replies with a code and a safe text, and the busiest routes answer with a code.
- **Docs:** `docs/glossary.md`.

## v0.712.53: long texts read whole

- **Changed:** the model reads all of a long text, in windows of 24,000 characters, and one summary comes from the part summaries. A text past 1,000,000 characters says how much was read.
- **Changed:** a part asks for at most 25 facts.

## v0.712.52: file watcher and paging

- **Added:** the folder file list takes a limit and a cursor (route and `file_list`).
- **Fixed:** the watcher scans the disk at boot and syncs files with no row. A run that asks no model is tried once more after a kill.
- Migration: `0402_nodes_type_updated_idx`.

## v0.712.50 and v0.712.51: chat history trim

- **Changed:** the recent chat history drops exchanges that are on a different topic. The last 3 exchanges always stay.
- **Added:** the plant bench set (made-up data) with chat history cases.

## v0.712.49: better context

- **Changed:** a short follow-up gets the last turns in its query. A table or a file database in the context brings the rows that hold the question's words.

## v0.712.48: client pair v0.17.10

- The client pair is v0.17.10: a failed save says so, one date format (en-GB, 24 hour), a smaller first load, and the Dashboard row goes.

## v0.712.47: the plant bench

- **Added:** the plant bench set: 36 fixed memory cases on a made-up plant, with a baseline.

## v0.712.46: memory audit fixes

- **Changed:** a passage names its item id. A turn with no automatic memory says so. A file database's description is a passage of the file. Workspace assistants remember a member's own thread.
- **Changed:** `file_read` gives text, and an unknown argument is an error.

## v0.712.45: steadier reads

- **Fixed:** a file whose read is in the dead letters shows failed, not waiting. The 3 extract lanes carry a heartbeat, so a killed job runs again in minutes.
- **Changed:** a bearer's "last used" stamp is written once a minute per token. An id that is no uuid answers 404.
- **Removed:** 5 env names that nothing read.

## v0.712.44: client pair v0.17.9

- The client pair is v0.17.9: Secrets screens for every login, and Search languages under the Translator worker.

## v0.712.43: Secrets for every login

- **Changed:** the secrets routes answer the caller's rights with each secret. The narrow role holds no right on the secrets table.
- Migration: `0401_structure_item_no_secret`.

## v0.712.42

- **Changed:** 14 minor and patch updates.

## v0.712.41

- **Fixed:** the PDF router reads an OCR'd A4 scan as a typed page (kind rules 6).

## v0.712.39 and v0.712.40: Entra app script

- **Added:** `scripts/entra-app-create.sh` makes the Microsoft Entra sign-in app for a box.

## v0.712.38: client pair v0.17.6

- The client pair is v0.17.6: a revealed secret is never read by an agent's look at the screen.

## v0.712.37: workspace secrets

- **Added:** a secret is a workspace kind. Members keep and share sealed passwords and codes in a workspace. Each write is in the caller's scope, and each reveal is logged.
- **Fixed:** a picture read cut at its token cap is not a final no-text read. A one-page scan past 10 MB is drawn again smaller.
- Migration: `0400_secrets_workspace_kind`.
- **Docs:** `docs/secrets.md`, `docs/workspaces.md`.

## v0.712.36

- **Changed:** the shipped vision worker model is google/gemini-3.1-flash-lite.

## v0.712.34 and v0.712.35: spend

- **Fixed:** one price row per model, the shipped models priced, and OpenRouter's billed cost reaches the recorder for every capability.
- **Added:** unpriced calls per model in the spend rollup. A maintenance task prices the stored $0 steps.

## v0.712.33: client pair v0.17.5

- The client pair is v0.17.5: Bun 1.4.5, and the Electron desktop app is removed.

## v0.712.32: missing file databases

- **Added:** `pipeline_reread missing` reads again a file that has no file database. No model.

## v0.712.30 and v0.712.31

- **Fixed:** no watcher row for a file gone from disk.
- Enterprise reader changes.

## v0.712.29

- **Fixed:** a big sheet reads in full. A zip bomb is still refused.
- Enterprise reader changes.

## v0.712.28: Microsoft Project

- **Added:** native Microsoft Project plans (`.mpp`, `.mpt`) are read.

## v0.712.27: Access databases

- **Added:** the Access Reader (`.accdb`, `.mdb`): a typed tab per table. A damaged table keeps the rows read before the fault. A password-locked database is not read.

## v0.712.26

- **Added:** code, config and log files read as text. `.jfif` and `.jpe` read as JPEG, `.wbk` as `.doc`.

## v0.712.25

- **Fixed:** a one-page scan read by the book's Agent gets its extract.

## v0.712.24

- **Fixed:** a type no reader takes gets the default text on the cost guard's local read too.

## v0.712.23: security updates

- **Changed:** Bun 1.4.5 (a security release), Gotenberg 8.40.0, browserless v2.64.3, Tailscale v1.104.7, Ollama 0.40.18, and the sandbox image 24.04-v6. pgvector and Caddy are pinned by digest.
- **Fixed:** the documents service refuses a control character in an encrypt password and sends plain file names only.
- **Note:** the compose file changes: roll with the release compose.

## v0.712.22: client pair v0.17.2

- The client pair is v0.17.2: provider key status on the fleet, and company sign-in after an unclear Test.

## v0.712.21: search languages

- **Added:** search languages: a memory core can search in extra languages. A question is also searched in its translations, and the original words rank first.
- **Docs:** `docs/memory.md`, `docs/ai-workers.md`.

## v0.712.20: grants over MCP

- **Added:** `access_grant_add` and `access_grant_remove`: the Grant Access panel over MCP, with a confirm for a widening.

## v0.712.19: company sign-in label

- **Added:** the company sign-in button label is set from the screens. A secret can be saved after an unclear Test.
- **Changed:** a System user, not an admin, holds the technical areas, in every text.
- Migration: `0399_sso_label`.

## v0.712.18

- **Changed:** the file-database Recall prompt names the mail types.

## v0.712.17: mail files

- **Added:** the mail Reader (`.eml`, `.msg`, `.mbox`): headers and the whole body as text. Attachments are named only.

## v0.712.16

- **Changed:** agents find and read a file's database first.

## v0.712.15: provider key status

- **Added:** the Control Center shows which provider keys each box holds, when they were set and whether they work.

## v0.712.14

- **Fixed:** the SSO env step recreates only the running app services.

## v0.712.13

- **Fixed:** a long sheet keeps every row in its database, written in slices.

## v0.712.12

- **Fixed:** every page of a scanned drawing set is read, and a page not read is stated.

## v0.712.11: closed lab models

- **Changed:** the Scan reader and the Translator's fallback and high models are closed lab models.
- Migrations: `0397_scan_reader_lab_model` and `0398_translator_lab_models`.

## v0.712.10

- Enterprise reader update.

## v0.712.9

- **Fixed:** the Links Transformer reads a class's limits from its Range lines.

## v0.712.8

- **Docs:** the configuration tables back in their one-line form.

## v0.712.7

- **Fixed:** the Links Transformer keeps the unit of a temperature limit.

## v0.712.6

- Code format only.

## v0.712.5: file_sql overview

- **Added:** `file_sql` with no SQL gives a short overview of a file with many tabs, with link help.

## v0.712.4

- **Fixed:** a reader that fails on bytes of its own format is `document_unreadable`, never `no_parser`.

## v0.712.3: files coverage check

- **Added:** a files coverage check: per type, how fully files are read, as numbers only.

## v0.712.2

- **Added:** where `pdf_kind` is live, the page answers name each page's lane and the file's Reader. A person's run of one PDF reads an older paid vision read again and keeps the paid rows.

## v0.712.1

- **Added:** a person's run of one PDF asks for the pages with no stored type, under the day cap.

## v0.712.0: PDF page types

- **Added:** PDF page types, in shadow. At upload, the router reads each page's facts in windows of 25 pages with no model and draws each page it is unsure of for the decider.

## v0.711.0: Links

- **Added:** Links, the second Transformer. It writes the tabs Links and Link nodes for a PDF's database, from the material and group lines it finds.
- **Docs:** `docs/pipelines.md`, "Links".

## v0.710.1: client pair v0.17.0

- The client pair is v0.17.0: fleet chat handles, To threads, file and IT desk lines, and the Control Center broadcast as a read-only Announcements chat with push.

## v0.710.0: fleet chat and the graph walk

- **Added:** fleet chat, phase 1: group handles and copy lines on one box, files on messenger lines, and the IT desks over Send to IT.
- **Added:** a Control Center Admin sends one message to every person on the fleet (`control_broadcast`).
- **Changed:** the knowledge graph walk runs in two database functions, breadth first, each entity once, and skips retired edges by default.
- Migrations: `0394_messenger_handles`, `0395_fleet_broadcast` and `0396_graph_functions`.
- **Docs:** `docs/knowledge-graph.md`.

## v0.709.2: client pair v0.16.1

- The client pair is v0.16.1: an area capture shows a mini app or a Present canvas in the picture.

## v0.709.1: client pair v0.16.0

- **Fixed:** an archive extract stopped in the middle reads as failed after 3 hours.
- The client pair is v0.16.0: Extract contents for an archive, a file job that waits on its provider, and Books at once.

## v0.709.0: scan reads, kept answers and archives

- **Added:** non-book scanned PDFs and chat PDFs are read page by page by the Scan reader. One upload's chat turn, background extract and book read share each page, so no page is paid for twice.
- **Added:** kept answers. Every paid AI answer of queue work is kept before a wait, so a wait is only a wait and a provider's "not now" loses nothing.
- **Added:** Books at once is an admin setting, over HTTP and MCP.
- **Changed:** an archive is an archive. Extract contents runs only when a person asks.
- **Removed:** versions are never guessed from file names. `pnpm maintain name-versions-clear` clears the old marks.
- Migrations: `0392_ai_answer_cache` and `0393_extraction_book_concurrency`.
- **Docs:** `docs/provider-http.md`, `docs/ai-workers.md`, `docs/files.md`.

## v0.708.1: client pair v0.15.0

- The client pair is v0.15.0: the System workspace screens, the Translator and Scan reader settings, and a book's pages read per method.

## v0.708.0: the Translator, the Scan reader and the System workspace

- **Added:** the Translator AI worker and its `translate` tool. Every workspace translates, and saves where the caller may write.
- **Added:** the Scan reader, an optional AI worker that reads a scanned page picture for less than a vision model.
- **Added:** the System workspace. An Admin user manages people, workspaces and branding. The technical side (settings, models, agents, connectors and keys) belongs to the System workspace.
- Migrations: `0389_ai_worker_kind_translator`, `0390_ai_worker_kind_scan_reader` and `0391_system_workspace`.
- **Docs:** `docs/workspaces.md`, `docs/actors.md`.

## v0.707.0: large PDFs as books

- **Added:** a long PDF is a book. The book Reader reads it in page windows (text layer, tables and page pictures), in its own lane, and a read again resumes at the first window not done.
- **Added:** a file read in part says so, for every input type (`read_cut`).
- **Fixed:** a file with more than 1 MB of text saves (the search text is built from capped parts).
- **Changed:** `recall_eval` keeps its gold set through re-created items.
- **Note:** the compose file changes (`MANTLE_PIPELINE_ASKS_PER_DAY`): roll with the release compose.
- Migrations: `0386_images_key`, `0387_read_cut_key` and `0388_search_tsv_parts`.
- **Docs:** `docs/pipelines.md`, "Page windows".

## v0.706.3: client pair v0.14.1

- Enterprise reader fixes.
- The client pair is v0.14.1: no Moderator switch on the Admin workspace, and the default model choices.

## v0.706.2: Sync in full, and the model check

- **Added:** Sync takes in feeds, mail, attachments and folders in full.
- **Added:** the model check: does a box run the shipped default models? Over MCP (`config_models_check`), HTTP and the fleet.
- **Changed:** the default models are the reference box's models.

## v0.706.1: client pair v0.14.0

- The client pair is v0.14.0: the Files screen with its drop zone, Move to, file history, status icons, Details, Reindex and Needs attention.

## v0.706.0: Files screen, file history, file status and Reindex

- **Added:** a better Files screen. A drop zone shows where the files go, and files drop on a folder in the tree. Select many files and use Move to; the folder picker has New folder. The file header has Move.
- **Added:** file history. A file with the same bytes is skipped and shown as "Already here". A file with new bytes asks Override, Override all, Skip or Skip all, and the old bytes stay as a version. The newest 10 versions stay per file (`FILE_HISTORY_KEEP`) and the box keeps 2 GB of them (`FILE_HISTORY_MAX_MB`), a soft cap that never removes the newest version of a live file. A deleted file keeps its history for 30 days. An Admin, and the Moderators of the home or of a workspace that holds the file, restore a version. A History sheet in the client; routes and the MCP tools `file_history_list`, `file_history_restore` and `file_history_delete`.
- **Added:** a status icon per file: in the brain, read in part, waiting, running, failed, database ready (with the pipe icon) and older read. The Details sheet shows how the file was read, with a Pipeline section and Where it went (`GET /api/files/files/:id/processing`, MCP `file_processing`).
- **Added:** read stamps on a file (`read_by`, `pipeline_read`). Files read before this release show no older-read mark.
- **Added:** Reindex (`POST /api/files/reindex`, up to 200 files per call, started by a person). MCP `file_reindex` is MCP-only.
- **Added:** a Needs attention panel: files read by an older reader or pipeline, failed, or read in part (`GET /api/files/stale`, MCP `file_stale_list`).
- **Changed:** MCP `file_list` rows carry the file status.
- **Changed:** on a replace, the old extracted images are kept and marked older. A new image pass runs only after a person replaces or restores the file.
- **Docs:** `docs/files.md`, `docs/configuration.md`.
- Migrations: `0384_file_history` (file versions) and `0385_file_read_stamps` (the read stamps).

## v0.705.0: shared workspace rights, Microsoft 365 inside Sync

- **Changed:** rights on an item shared into a workspace (not its home). A Moderator of that workspace may now read, create and upload (items and folders), write, and move the item to another folder inside the workspace, with the Write switch on or off. A Moderator of a shared workspace does not delete it or move its home. A user of the workspace reads it, and writes it only with Write on; a user no longer adds new items to a shared folder. Items whose home is the workspace keep their rules. App code stays with the app's home Moderators.
- **Changed:** an Admin user counts as a Moderator of the home of any item it can read: it edits, deletes, moves the home of and shares those items. An item it does not read stays not found.
- **Added:** the item caps carry `mayMove`. The client shows Move from it, so a Moderator of a shared workspace sees Move but not Delete. A brain without the field keeps the old behaviour (`mayManage`).
- **Added:** Microsoft 365 is back inside the Sync service: OneDrive and SharePoint files, Outlook mail in through the contacts gate, and Outlook send, in Settings > Accounts. New MCP admin tools `sync_*`. `sync-copy-accounts` also moves an old Microsoft app, account, drive and file map.
- **Note:** on a box that used Microsoft before, turn Sync on, then run `sync-copy-accounts` (a dry run first). On a new box, set the Microsoft app in Settings > Accounts, then Connect.
- **Note:** the Write switch no longer limits a Moderator of a workspace that holds an item. On a brain where every login is a Moderator of one workspace, every login may now write and move what is shared into it.
- **Docs:** `docs/workspaces.md`, `docs/actors.md`, `docs/edit-check.md`; accepted risks in `docs/agent-ui.md`.
- Migrations: `0382_sync_items` (the Sync file map) and `0383_shared_item_rights` (the rights above).
- The client pair is v0.13.0 from v0.705.1.

## v0.704.0: honest extraction state, sandbox housekeeping, Sync mail and calendar feeds

- **Added:** each file carries its extraction state: indexed, partial (pages n of m), failed, skipped (with a reason and a hint), pending or name only. It comes from the keys the extractor already writes, with no new column. `file_get`, `file_list`, the Files routes and `node_read` give it. `file_list` with `extraction` (the route takes `?extraction=`) lists the files in one state.
- **Added:** a new read failure sends the box Admins one push, which opens the Not read list in Files. A partial read sends none.
- **Changed:** the scan OCR records how many pages it read, so a long scan shows as partial, not as read in full. A file no model may read, whose local read gave its name only, is not marked as read.
- **Changed:** sandboxes. A stopped sandbox does not count toward the limit, and the default `SANDBOX_MAX_COUNT` is 100 (was 3). The disk budget still bounds stopped ones. Every sandbox tool and route needs the settings area, and an Admin user works in every sandbox, not only in the ones they made.
- **Added:** Sync M2. The Sync service links IMAP/SMTP mailboxes and ICS calendar feeds. It reads new mail every 5 minutes, pulls each feed every 30 minutes and sends mail, one job at a time. A mailbox never logs in in plain text. The state of each account lives sealed in the new brain table `service_state`; the sidecar keeps no disk. Its account screens show in Settings > Sync, in a sandboxed frame.
- **Changed:** `email_send` and `email_page` are back, and the Sync service sends the mail. They still wait for a person's approval by default, and the send policy switch and the Sync switch still gate them. A new contact starts a mail backfill again.
- **Added:** the maintenance task `sync-copy-accounts` copies the mailboxes and feeds a box linked before Sync into `service_state`, with the same ids and no new password.
- **Note:** the compose file changes (`SYNC_URL`, `SYNC_TOKEN`, `SYNC_BRAIN_URL`, `SANDBOX_MAX_COUNT`): roll with the release compose. The roll writes `SYNC_TOKEN`. Migration 0381 switches the `email_send` and `email_page` tool rows back on, also where an Admin switched them off before. To keep one off, switch it off again in Settings > Tools. A box that linked mail or feeds before Sync runs `sync-copy-accounts` once with Sync on.
- Migrations: `0380_service_state` (the sealed state of an optional service) and `0381_email_send_back` (switches the two tool rows on again).
- The client pair is v0.11.0.

## v0.703.1: client pair v0.11.0

- **Changed:** the client pair is v0.11.0: uploads have "Retry failed", the Sync screens are in, the contact share code screens are gone, and the client runs on Next.js 16.4.6.
- No migration.
- The client pair is v0.11.0.

## v0.703.0: contact share codes removed, the Sync service, web keep-alive

- **Removed:** contact shares and their codes. Logins with workspaces and password shares replace them. Contacts stay as the email gate, and open links stay as they are. The code route, the code prompt, the "Shared with you" menu, the contact share routes and the visitor cookie are gone. Migration 0378 deletes every contact share row (a kept one would read as an open link with no code).
- **Added:** the optional Sync service (`sync`, image `mantle-sync`, compose profile `sync`), off by default, switched in Settings > Services. It is the one place for everything that syncs with an outside account. In this release it has `/health` and `/status` only. While it is off, the client hides Email and Contacts, and agents and MCP get no email or contact tools.
- **Added:** `service_list` and `service_set`: Settings > Services over MCP. MCP leaves out each tool whose optional service is off.
- **Removed:** the old outside-account sync: the `worker_email`, `worker_microsoft` and `worker_calendar` services (about 400 MiB always on), IMAP sync, backfill, discover and SMTP send, their routes (`/api/microsoft`, `/api/calendar`, `/api/email/discover`, account edit and connect), and the tools `email_send` and `email_page`. Email is read-only until Sync M2: the Email reader, `email_list` and `email_get` read the stored mail. Every stored mail, event, contact, synced file and account row is kept.
- **Changed:** an Entra MCP connector takes a manual app with the tenant authority, as Settings > Microsoft is gone.
- **Fixed:** a file synced from OneDrive can be deleted again: `ms_drive_items.node_id` is now `ON DELETE CASCADE`.
- **Fixed:** the web listener keeps an idle keep-alive socket 130 s, longer than the 2 minute upstream pool of Caddy. Before, a POST that Caddy sent on a socket the server was closing could end as a 502 with no CORS headers.
- **Note:** the compose file changes (the `sync` service, the three old workers gone): roll with the release compose. The queue setup removes the nine old queues and their schedules.
- Migrations: `0378_contact_shares_gone` (drops `contact_share_codes`, `share_access_log`, `shares.contact_id` and `shares.can_write`) and `0379_ms_drive_items_node_cascade`.
- The client pair is v0.10.1.

## v0.702.2: parser memory, parser defaults 2 CPUs and 3 GB

- **Fixed:** the parser runs the garbage collector of a job in step, so the pictures of a very large page (about 100 M pixels) stay under 2 GB.
- **Changed:** the parser defaults are 2 CPUs and 3 GB (were 1 CPU and 2 GB).
- **Note:** the compose file changes: roll with the release compose. A 1-vCPU box sets `PARSER_CPUS=1`. A 4 GB box sets `PARSER_MEM_LIMIT=2g`.
- No migration.
- The client pair is v0.10.1.

## v0.702.1: PDF sheet read gaps

- **Changed:** `pdf-sheet-read` 1.1.0 asks the vision worker about each page whole and about its two halves, so small text on a large sheet is read. At most 31 asks a file. A blank picture is never asked.
- **Fixed:** a sheet that is one large embedded image (up to 100 M pixels) is drawn for the Agent. A picture that is not drawn fails the run, so no paid row is lost.
- **Changed:** a vision call of the sketch read or of an Agent is tried one more time when it gets no status or a 5xx, never on a 4xx.
- **Changed:** the text of the Agents goes into passages of its own, so search finds it. A run that changed nothing writes nothing.
- No migration.
- The client pair is v0.10.1.

## v0.702.0: PDF sheet read Agent, PDF reader 1.1.0

- **Added:** the built-in Agent `pdf-sheet-read`. It reads a PDF of kind scan, isometric, unsure or other drawing page by page with the vision worker, into the tabs `Title block` and `Sheet list`. At most 10 pages and 11 asks a file. Options: `more_fields` and `pages` (1 to 10).
- **Added:** an ask can carry a list part. The core writes the question and checks the list in the answer as data (text of 120 characters, 400 items, no doubles).
- **Added:** the text of the tabs of an Agent goes on the file node (`data.agent_text`), so a plain search finds the fields and the list. This is also true for `iso-title-block`.
- **Changed:** `drawing-pdf` 1.1.0. A list of codes in a table no longer gives tag rows (on the test set, false tags went from 72 to 10 and true tags stayed at 11). Every page of a drawing file has its rows, a typed page too. A drawn page with no text layer gets its lines and curves in the tab `Segments` (250,000 a file at most). The File tab has `Vision text` and the kind rules version 2.
- **Changed:** the extract gives the summary the kind of a PDF as a fact, so a summary no longer calls an isometric a P&ID.
- **Note:** PDF databases that `drawing-pdf` 1.0.0 read show as older. `pipeline_reread` reads them again with no model and no cost. A file with a sketch read is skipped, as before.
- Migration: `0377_agent_text_key` (the extractor key `agent_text`).
- The client pair is v0.10.1.

## v0.701.0: Agent pipelines, the raster drawing Reader, a default text for any file

- **Added:** the Agent role of a pipeline. An Agent asks a model about a file and writes the answers to a tab of the file's database. It is the one role that costs money. It may ask the AI workers of the box only (now `vision`), never an agent with tools. Its answers are kept by input hash.
- **Added:** the built-in Agent `iso-title-block` reads the title block of a piping isometric (a TIF scan, an SMF raster or an HP-GL plot) into the tab `Title block`, with at most 2 asks a file.
- **Added:** the built-in Reader `drawing-raster` reads `.tif`, `.tiff`, `.smf` and `.000` drawings with no model: the tab `Drawing`, a short text and pictures of the sheet. A photo TIFF, a tiled TIFF and a `.000` that is not HP-GL/2 are not its files.
- **Added:** when the build of an upload writes a file's database, one run is queued for each Agent that reads the file type and is not off in the file's home workspace. `pipeline_run` with `apply` fills a tab later. No timer, sweep or retry starts a run. A Reader's run on demand, a read again and the maintenance tasks ask no model.
- **Added:** the guards are in the one place where an ask becomes a paid call: the off list, the model work switch of the file, a day cap of the asks of all Agents (`MANTLE_PIPELINE_ASKS_PER_DAY`, 20,000 by default, 0 stops every Agent) and the cap of asks a file. Each paid ask is a trace step `pipeline_ask` with its cost. `pipeline_list` shows the asks of the day and the cap.
- **Added:** a file that no reader takes gets a short default text: its name, type and size, and for a ZIP or TAR the names of its entries. No model makes it and no entry is opened. So meaning search finds the file.
- **Note:** after this roll, a new upload of a raster or plot drawing that `drawing-raster` takes starts paid vision asks. To stop that in a workspace, switch the Agent off there with `pipeline_set` (`off_in`).
- No migration.
- The client pair is v0.10.1.

## v0.700.2: `app_render`

- **Added:** `app_render` draws a mini app in the browser sidecar and returns a PNG with the errors it raised, as `present_render` does for a canvas. It is read-only: the app's own SQLite opens read-only, and every other bridge call is refused. It has the same rights as opening the app. It is in the apps group and on MCP.
- No migration.
- The client pair is v0.10.1.

## v0.700.1: `design_guide` for builders

- **Added:** `design_guide { topic }` gives the design rules for those who build mini apps, decks, dashboards and landing pages, one section at a time, with no spend. The text is the Impeccable skill v4.9.1 (Apache 2.0), with a Mantle part adapted from it. It is in the apps and present groups and on MCP; `app_create` and `present_create` point at it on MCP. It is for what users build, not for the Mantle UI.
- No migration.
- The client pair is v0.10.1.

## v0.700.0: Pipelines: one read of a PDF, the same hatch in every process, a clearer compare

- **Changed:** a PDF is read one time: the router hands its page facts to the Reader's job.
- **Changed:** the PDF decider can make an unsure file more of a drawing, never less.
- **Changed:** the parser image builds ezdxf from a fork of 1.4.5 (`EZDXF_COMMIT`) whose hatch offset is fixed, so a patterned hatch draws the same in every process.
- **Changed:** the Reader memo keeps two queues, one for CAD and one for the other Readers, so the run of an own Reader cannot push out the run of a drawing between its passes.
- **Changed:** `pipeline-compare` ends with where a difference is (by tab, by kind, and by column for a hash). It prints a tab or column name only when a built-in pipeline declares it. A hatch drawing stored before the ezdxf fork shows a difference once.
- **Fixed:** the picture pass opens its own trace as a `pipeline_run` of the upload, never an `extractor_run`, so the sweep no longer takes a file whose extract has not run as extracted.
- **Fixed:** the failure of a pipeline step counts on the file that its request names, so a Reader's job on the router's facts reaches the final verdict.
- No migration.
- The client pair is v0.9.26.

## v0.607.0: own Readers give text and pictures

- **Added:** an own Reader gives the text of a file where the core has no text route, and its pictures where the core reads none, under the off list. One run of a Reader serves the database, text and picture passes (one memo of a Reader's run). A text-only file keeps its stamp.
- **Added:** `pipeline_list` rows carry `problemCode`, and `pipeline_test` gives `textLength`. The templates give a short text, and a made-up text-only template (`.qnote`) is added.
- **Changed:** the Reader memo keeps four runs: two for CAD and two for own Readers.
- No migration.
- The client pair is v0.9.26.

## v0.606.0: own pipelines

- **Added:** own pipelines. An Admin with the settings area, or the Admin's agent through MCP, installs a Reader of their own for an extension that no other Reader reads, in TypeScript on Bun or in Python: `pipeline_install` (`POST /api/pipelines`), `pipeline_get` (`GET /api/pipelines/:id/package`) and `pipeline_remove` (`DELETE /api/pipelines/:id`). It asks no model. A package has at most 200 files and 5 MB. A built-in id always wins.
- **Added:** `pipeline_test` runs a draft package from its own folder and then removes it.
- **Added:** `docs/pipeline-template/` holds a made-up Reader in Bun and in Python. `scripts/probe-own-python-pipeline.sh` runs the Python one in a built parser image.
- **Added:** `MANTLE_PIPELINES=curated` makes a box run curated pipelines only: the install refuses, and an own pipeline installed before runs nothing.
- **Note:** the compose file changes: web writes the packages to `${MANTLE_DATA_DIR}/pipelines`, and the parser mounts that folder read-only (its one mount). Roll with the release compose.
- Migration: `0376_pipeline_state_package` (the package of an own pipeline on its `pipeline_state` row).
- The client pair is v0.9.26.

## v0.605.4: `pipeline-compare` on files read before stamps

- **Changed:** `pipeline-compare --older` also compares the databases read before stamps against a run now, and counts them in their own words. A PDF with no stored kind is not compared, so no router runs.
- **Note:** v0.605.3 has a release commit but no tag. This entry holds its change.
- No migration.
- The client pair is v0.9.26.

## v0.605.2: one registry of the pipelines of a box

- **Changed:** one registry (`boxPipelines`) gives the pipelines of a box, and one manifest check (`checkManifest`) is for a built-in and an own manifest. This prepares own pipelines.
- **Changed:** the failure key of a file carries the pipeline version, so a file that reached its final failure gets its tries again after this change.
- No migration.
- The client pair is v0.9.26.

## v0.605.1: the trace of an upload's database read

- **Changed:** the database read of an upload runs in its own trace of kind `pipeline_run` (source upload), so the `file_database` and `auto_table` steps and the cost of the PDF decider land in it. No `extractor_run` opens before the extract, so the sweep still queues a file whose extract died.
- **Fixed:** `roll.sh` reads the release compose into a variable before its parser check. Before, a pipe under `pipefail` gave a false no at random on a large compose file.
- **Fixed:** `pipeline-compare` reads a stored tab by its stored column names, and a clock column is null on both sides.
- No migration.
- The client pair is v0.9.26.

## v0.605.0: every built-in pipeline runs as a package, an off list per workspace, the PDF router

- **Changed:** every built-in Reader runs as a package in the parser (the job `pipelineRun`): `sheet`, `plan-mspdi`, `plot-dwf`, `drawing-cad`, `drawing-pdf`, and the Transformer `site-tags`. Golden files of made-up inputs hold the rows of the old path.
- **Added:** the built-in router `pdf-router` names the kind of a PDF, so the right Reader gets it. Its runs are counted. `pipeline_set`, `pipeline_run`, `pipeline_reread` and `pipeline_test` refuse a router.
- **Changed:** where a pipeline runs. A pipeline is on in every workspace, and an Admin switches it off in a workspace with `pipeline_set` (`off_in`). A Reader that is off spends no parser job and no model call on a new file of its type in that workspace. The paid sketch read of a scan obeys the off list too. A set with `workspaces` is refused.
- **Added:** the maintenance task `pipeline-compare` shows whether a pipeline gives the same result on real files.
- **Changed:** the cap on delimited text (`MANTLE_FILE_DB_CSV_MAX_MB`) is one rule for every caller. It goes by what the reader does with the bytes, not by the name, and a wanted Table no longer lifts it. Past it the file records too-large, with no parser job and no Table.
- **Changed:** the parser stops a `pipelineRun` job at the time limit of its pipeline, and the brain waits 420 s for every pipeline. A result over the answer cap is `too_large`.
- **Fixed:** a busy or unavailable parser at upload queues one run on demand of the file, so a drawing does not silently lack its Site tags.
- **Changed:** the docs and the tool help call an `after` pipeline a Transformer.
- **Note:** migration 0375 clears the workspace list of every pipeline. After it, every pipeline, Site tags too, is on in every workspace. To keep one off in a workspace, set its off list with `pipeline_set`.
- Migration: `0375_pipeline_state_off_in` (renames `pipeline_state.workspaces` to `off_in`).
- The client pair is v0.9.26.

## v0.604.0: Pipelines phase 1 and 2, limits for small boxes, `file_sql` over many files

- **Added:** Pipelines phase 1. One registry names the built-in readers that make a file's database (spreadsheet, project plan, PDF drawing, DWF plot set, CAD drawing), and one lookup picks the reader of a file. Each new file database carries a stamp in `_meta`: the pipeline, its version, the contract and the shapes. No reader's rows change. See `docs/pipelines.md`.
- **Added:** `GET /api/pipelines` and the MCP tool `pipeline_list` (an Admin with the settings area): the built-in pipelines with the count of files each read, and how many were read at an older version. Numbers only, for the whole box.
- **Added:** file rows carry `dataView`, and the Data answer carries `readBy` (the pipeline and version from the stamp).
- **Added:** the maintenance task `pipeline-reread` reads again the files a pipeline read at an older version or before stamps. Terminal only, a dry run by default, 100 files a run and 1,000 at most, no model call and no extract job. For PDF drawings it is a dry run only.
- **Added:** Pipelines phase 2, the state of a pipeline. The table `pipeline_state` keeps, for each pipeline of a box, its options and the workspaces it is attached to. `PATCH /api/pipelines/:id` and the MCP tool `pipeline_set` set them (an Admin with the settings area). There is no on and off switch: off is attached to no workspace.
- **Added:** `after` pipelines: a pipeline that adds tabs to a file's database after the reader made it. The first one is Site tags: it reads the texts of a CAD or PDF drawing and adds the tab `Site tags`, one row for each instrument tag, line number and equipment tag. It is attached to no workspace until an Admin attaches it, so a box that never sets it is as before.
- **Added:** the PDF drawing reader has two options for the title block box. A changed option makes the files it read `older`; it never changes a file's kind.
- **Added:** test a pipeline on one file: `POST /api/pipelines/:id/test` and the MCP tool `pipeline_test`. It writes nothing and asks no model. The answer has at most 20 tabs and 100 columns a tab.
- **Added:** run on demand: `POST /api/files/files/:id/run`, `POST /api/files/folders/:id/run` and the MCP tool `pipeline_run`. A member with the edit right on the item picks a pipeline; a dry run comes first; each file is one queue job with no model call and no retry. The reader of a PDF drawing is refused for now (the word `pdf`).
- **Added:** each pipeline has a description, and the list shows it. A router, when a later phase brings one, uses the same field. The list also shows how many times a pipeline ran in total (`runs`, `lastRunAt`) and the versions the files were read at (`versions`).
- **Added:** read the older files again: `POST /api/pipelines/:id/reread` and the MCP tool `pipeline_reread` (an Admin with the settings area; a key or a linked brain reaches it only when the tool is named). A dry run first, 100 files a call and 1,000 at most, a busy queue is refused, no model call.
- **Added:** `file_sql` runs one read-only statement across a list of files or a folder (`file_ids`, `folder`, `below`, `then_sql`, `after`), with caps on files, rows, bytes and time. `FILE_DB_READERS` sets the most SQL reader processes of one server process.
- **Changed:** limits for small boxes. A drawing (DWG, DXF, DGN, DWF) is read in its own lane, one at a time, so documents do not wait behind drawings. The parser has a lower CPU weight (`PARSER_CPU_SHARES`, 512). `scripts/box-maintain.sh` runs with a low CPU weight, prints the box's load and waiting extract jobs, and refuses a busy box (`--force` starts it anyway).
- **Changed:** `dwg-reindex` and `pipeline-reread` refuse `--limit=0`, a negative limit and a limit that is not a number (exit 2). A limit of 1 or more is as before.
- **Fixed:** the Control Center keeps a model id that starts with `~` or `@`; an id it cannot take shows as "(model id not shown)", not as no model.
- **Note:** the compose file changes (the parser's CPU weight): roll with the release compose. Roll the parser and the web images together.
- Migrations: `0373_pipeline_state` (the state and the run counters of a pipeline) and `0374_pipeline_run_trace_kind` (the trace kind `pipeline_run`).
- The client pair is v0.9.26.

## v0.603.0: drawing redraw quality, Control Center sign-in for itself, invites from the Control Center

- **Changed:** `drawing_redraw` sets each label where the drawing has it: the parser stores a text's justification point, side, lines and underline (Texts columns `Anchor X`, `Anchor Y`, `Align`, `Text lines`, `Line gap`, `Underline`, `Block handle`), and CAD text codes are decoded. A text with a width factor has its true length. A text in a symbol is filled.
- **Changed:** `drawing_redraw` finds the sheet: its border, the frame layers and what lies outside the sheet (a table under the border) start off, with one Frame switch; the answer gives `sheet`. SOLID, TRACE and LEADER are shapes, an arrow head is filled, and a dashed line is drawn dashed. Symbols carry their fill and stroke as attributes, and a placement keeps its full turn and scale.
- **Fixed:** a canvas read shows the author's summary at once after a redraw into the same canvas.
- **Added:** company sign-in for the Control Center box itself: `POST /api/fleet/sso` takes this box as a target and runs the same four cases in process, under the same rules (a `.env` mode line wins, one step up only, tenant and client ID only in `setup`).
- **Added:** `POST /api/fleet/invite` (people only, a CC Admin with a fresh password check): the Control Center asks a linked box for a member invite with the box's own invite path. The code is locked to a one-time key and is kept in no row and no log at the Control Center. Never an Admin, never a password.
- **Added:** the box list of a Control Center, and `control_box_list`, give the IPs each box address resolves to.
- **Docs:** Fleet status in `docs/control-center.md`.
- **Note:** roll the parser and the web images together. Run `dwg-reindex --symbols` once more on each box, so old drawings get the new text columns. Roll the Control Center box first. A box with the default scope takes invites from its Control Center; `MANTLE_CONTROL_CENTER_SCOPE=none` refuses them.
- No migration.
- The client pair is v0.9.25.

## v0.602.0: company sign-in from the Control Center, drawing redraw

- **Added:** company sign-in set from the Control Center. Three fixed cases on the signed call (`sso_status`, `sso_set`, `sso_test`): a CC Admin stages a box's tenant ID, client ID and client secret while the box is in `setup`, and runs Test. The box seals the secret with its own master key; the CC keeps no secret (the sealed job is deleted when taken, the audit row keeps a hash). A `.env` value always wins over a staged one. Route `POST /api/fleet/sso`, people only, with a fresh password check.
- **Added:** the one-way mode switch (`sso_mode`): the CC raises a box's mode one step at a time, off, setup, optional, required, never down, and only while the box `.env` has no `MANTLE_OIDC_MODE` line. Each process reads the mode again every 60 seconds; the step into required ends the sessions the rule refuses once, with the boot step's own code. `scripts/sso-env.sh --mode cc` hands the mode to the CC.
- **Added:** `drawing_redraw` rebuilds a DWG, DXF or DGN as a Present canvas from its own symbols, lines, shapes and texts (switches, layers, the frame off by default). Texts get Height, Rotation and Width; a file database gets a Shapes tab. No model call. Old files need one `scripts/box-maintain.sh --files-writable <box> dwg-reindex --symbols --apply` pass. The parser and web images roll together.
- **Migration:** 0371 (`sso_setup.issuer`, `sso_setup.client_id`, `control_boxes.sso_view`), 0372 (`sso_setup.mode`).
- **Note:** roll the Control Center box first, then the other boxes; a box a release behind answers `bad-call` to the sign-in cases. Before pinning an older image on a box that took its sign-in values or mode from the CC, write them into its `.env` with `scripts/sso-env.sh`.
- The client pair is v0.9.24.

## v0.601.0: P&ID symbols, uploads into shared folders, Control Center tool channel

- **Added:** P&ID symbols. A DWG, DXF or DGN file's database gets a `symbols` tab (each exact block shape once, with its SVG, its turn-free shape key for grouping, its tag names) and a `placements` tab (each insert: shape key, position, turn, scale, layer, tag values). No model call. Old files get the tabs only when a person runs, once per box, `scripts/box-maintain.sh --files-writable <box> dwg-reindex --symbols --limit=1000 --apply` (`--dry-run` first).
- **Changed:** a NEW item (upload, new file, copy, export, new page) placed in a shared folder takes the folder's sharing with no confirm, for a person, an agent and an API key (owner's word, 2026-11-12). Moving an existing item into or out of a shared folder still asks. The `confirm` field is still accepted.
- **Added:** the Control Center runs a box's own admin tools over the signed channel (`tool` and `tools` on `POST /api/control/call`; CC tools `control_tool_list`, `control_tool_call`). A linked box is in `admin` scope by default: settings, assistants, keys, the workspace list, `users_list` and `workspace_user_set`; no sandbox, run, terminal or data reads. `MANTLE_CONTROL_CENTER_SCOPE=full|none` changes it; any other word counts as none.
- **Added:** the Control Center compares two boxes and writes worker and agent models to a box, and has a Default Model card.
- **Migration:** 0370 (`control_boxes.tool_job`).
- **Note:** roll the Control Center box first, then the other boxes. A box owner who does not want central admin sets `MANTLE_CONTROL_CENTER_SCOPE=none` before the roll.
- The client pair is v0.9.23.

## v0.600.5: DWG drawings are read with ezdwg only

- **Changed:** a DWG is read with the ezdwg reader only. The parser builds one drawing from the reader's rows (`server/parser/cad/dwg_read.py`). The `dwg2dxf` program leaves the parser image. The image builds ezdwg from a pinned fork commit (`ezdwg-build` stage); `docs/parser.md` has the way back.
- **Added:** MULTILEADER and WIPEOUT are in the picture, and the attribute text of a MULTILEADER block label is in the search text.
- **Added:** a DWG that is only partly read says so: a "Partly read" line, and "Not converted: N of M" as for DGN.
- **Known gap:** ezdwg does not decode the column data of MTEXT. Such a text keeps its words but loses its column layout. REGION, and a LEADER with fewer than 2 points, are not converted and are counted.
- **Note:** DWG files already on a box keep their old result until a person runs, once per box, `scripts/box-maintain.sh <box> dwg-reindex --dwg-reader --limit=1000` (`--dry-run` first; repeat until nothing is left). It makes no model call. `--pdf`, `--dgn-data` and `--dwg-reader` do not go together in one run.
- **Note:** the web image and the parser image roll together.
- No migration. The client pair is v0.9.22 (the decider form shows the `pdf_kind` use).

## v0.600.4: model_call can refuse providers that keep data

- **Added:** `model_call` takes `no_data_collection: true`. The call then goes only to OpenRouter providers that do not keep or train on the data. Another provider is refused before a key is read. A value that is not a boolean is refused.
- **Fixed:** `model_call` `tokens.in` counts cache-write tokens, as the trace does. The cost was always right.
- No migration. The client pair stays v0.9.21.

## v0.600.3: PDF drawing extraction, phase 1

- **Added:** a PDF gets a kind with no model: P&ID, isometric, scan, other drawing or document, for the file and for each page. The kind is in the file's own read-only database (File and Pages tabs). For a file that the rules cannot name, the decider use `pdf_kind` is asked once, in shadow.
- **Added:** a P&ID PDF gives rows with no model: Texts, Tags (ISA-5.1 instrument tags), Lines (line numbers), equipment tags and Markups (the text of markup annotations), read with `file_sql`.
- **Added:** a scan, isometric or other drawing is cut into text pieces (OpenCV in the parser) and read by the vision worker: at most 40 calls for each file, once for its bytes. The read asks the model for the least thinking through OpenRouter, so hidden thinking does not fill the answer.
- **Note:** PDF files already on a box get the new rows only after a person runs `dwg-reindex --pdf` (dry run, then `--apply`). It makes no model call. See `docs/maintenance-runner.md`.
- **Note:** the read of a scan or sketch is not exact. A person must check its rows.
- No migration. The client pair stays v0.9.21.

## v0.600.2: the batch of v0.600.1, with a CI fix for the sandbox image

- Holds everything listed under v0.600.1 (v0.600.1 was never tagged).
- **CI:** the sandbox image build gives its build containers fixed DNS resolvers. The arm64 build of `24.04-v5` could not resolve the Ubuntu mirror.
- The client pair stays v0.9.21.

## v0.600.1: DGN item data, file database explorer, model calls through the brain

- **Added:** DGN drawings give item-type data (line numbers), tag elements and shared-cell content, and 3D texts are turned. The parser image builds ezdgn from a pinned fork commit (`ezdgn-build` stage); the way back to the PyPI release is one change (`docs/parser.md`).
- **Note:** DGN files already on a box get the new data only after a person runs, once per box, `dwg-reindex --dgn-data` (dry run) and then `dwg-reindex --dgn-data --apply`. It is model-free and changes no summary, search text or picture.
- **Added:** see file databases: `POST /api/files/files/:id/database` (describe, rows, or why there is none) and `GET /api/files/files?data=1` (the Data files list), with the same two rights checks as `file_sql`. `file_list` takes `data: true`.
- **Changed:** an http tool may no longer send an AI provider's vault key. Models are called through the brain with the new built-in `model_call` (box model policy, cost recorded), which also takes chat messages with pictures. A spending tool call outside a chat turn gets a `tool_call` trace, so the cost screen counts it.
- **Security:** the sandbox image moves to `24.04-v5` (excelize 2.11.1, 15 alerts) and firecrawl 4.52.0 (2 alerts). Boxes with sandboxes pull the new image after the roll.
- **Migration:** 0369 (`trace_kind` adds `tool_call`).
- The client pair is v0.9.21.

## v0.600.0: DGN drawings, OpenCV in the parser, PDF drawing groundwork

- **Added:** MicroStation DGN (V8) drawings are read through the same CAD path as DWG: texts, layers from levels, circuits from circuit level names, renders and the file's database (ezdgn in the parser image). Not yet decoded: shared cells, dimensions, tag elements and item-type data; 3D text is drawn unturned.
- **Note:** DGN files already on a box are not read again by themselves. A person can run the model-free reindex per box (`scripts/box-maintain.sh <box> dwg-reindex --limit=1000`, a dry run first). An old DGN that a person renames or edits is read in full.
- **Added:** OpenCV 5 (`opencv-python-headless`) in the parser image, for later model-free work on scanned drawings. Nothing calls it yet. The parser image grows by about 224 MB.
- **Added:** PDF drawing phase 0: a page primitives reader and a scorer (measure only; nothing in the product calls them yet).
- No migration. The client pair stays v0.9.20.
- Version jump: 0.500.x to 0.600.0 (owner's choice for this roll).

## v0.500.43: the Control Center, files on tasks, submit to IT or Admin

- **Added:** the Control Center (CC), a generic MantleOS feature. One box runs it (`MANTLE_IS_CONTROL_CENTER=on`, compose profile `control`); a box links to it with two `.env` lines. The CC signs every call; a box takes only fixed cases on `POST /api/control/call`. See `docs/control-center.md`.
- **Added:** fleet user ban: a ban on the CC disables that person on every linked box at once and every 5 minutes; a lift enables only logins the CC disabled. Archive (permanent disable, `auth.users.archived_at`) is a person's act; only a box Admin undoes it.
- **Added:** fleet provider keys (sealed on the CC for at most an hour, never shown), the SCIM (Entra) trigger, the fleet matrix (read only), and fleet writes: an agent's model, a pool entry, the update notice and worker groups. Each box checks each write with its own rules.
- **Changed:** SCIM runs only on a CC. On any other box every SCIM route answers 404. CC-only code never loads off a CC.
- **Added:** files on tasks (up to 5 files of 10 MB), through the API and MCP (`task_file_add`, `task_file_get`, `task_file_remove`).
- **Added:** submit a bug, feature or request (`task_submit`): to the box's Admins, or to IT on a box linked to a CC (`MANTLE_CONTROL_CENTER_LABEL`). The CC collects them every 5 minutes; the reply goes back when done.
- **Migrations:** 0364 to 0368 (Control Center), each with a revert. On a CC, run `0368_control_writes.revert.sql` before pinning an older image.
- The client pair is v0.9.20.

## v0.500.42: CI database room

- **Fixed:** the self-hosted CI runner's test Postgres takes 300 connections (was 100) and 256 MB of shared memory, so a full build-check no longer fails on "remaining connection slots". CI only; no product change.

## v0.500.41: apps work like pages

- **Changed:** a mini app runs with the rights of the person who runs it, as by hand, and may be shared with any number of workspaces. Before, an app shared with two workspaces beyond Admin read nothing.
- **Fixed:** the stdio MCP server stops when its client goes (stdin end, SIGTERM, SIGHUP); it no longer stays in mantle_web.
- **Added:** `scripts/sso-env.sh` sets a box's company sign-in lines from an operator machine (mode, issuer, client id, label, SCIM off or on).
- **Docs:** Microsoft Entra needs two apps, one for sign-in and one for SCIM; Provision on demand does not cut off a person blocked in Entra.
- No migration. The client pair is v0.9.19.

## v0.500.40: Node leaves the run images

- **Changed:** the server and parser images run nothing on Node. The node, npm, npx and corepack programs are deleted from both images; Bun runs every service.
- **Changed:** `pnpm` stays the operator command and runs on Bun.
- **Changed:** the parser healthcheck runs on Bun. A box needs the release copy of docker-compose.yml: an edited compose keeps the old Node healthchecks.
- **Changed:** the storage client uses Bun's own S3 client, with no Node fallback.
- No migration. The client pair stays v0.9.18.

## v0.500.39: the batch of v0.500.38, released

- v0.500.38 was never released: its CI ran provision before the tests. This release holds all of it.
- **Fixed:** CI runs provision after the tests, so the route sweeps meet a brain with no runner database.
- The client pair stays v0.9.18.

## v0.500.38: no server service runs on Node

- **Changed:** the migrate one-shot runs on Bun (migrate, pgboss:init, provision, objectstore:ensure). An older compose still works with this image.
- **Changed:** the parser and its jobs run on Bun. Same answers, less memory per job.
- **Changed:** sandboxd runs on Bun. No server service runs on Node now; the image keeps Node for pnpm and the tools.
- **Changed:** a longer assistant reply opens with one sentence that says what was done and names the thing.
- No migration. The client pair is v0.9.18.

## v0.500.37: the client pair moves to v0.9.17

- **New:** chat bubbles in the window (client v0.9.17). No server change.

## v0.500.36: Bun only, and one rule for what an agent may loosen

- **Changed:** web, api, the gateway and the workers run on Bun only. The parser, sandboxd and the migrate chain stay on Node. A `MANTLE_RUNTIME` line left in `.env` does nothing.
- **Changed:** an agent may tighten a gate and never loosen one. A person approves a held call, confirms a Recall prompt, publishes a Recall map and restores a revision, in the app. An MCP client no longer has tools for these acts.
- **Changed:** a change to a group another workspace holds waits for a person when an in-brain agent asks, and acts at once for a person or an MCP client. A rollback point delete needs a Moderator.
- **New:** `ui_look`: the in-app agent gets a picture of the window for that turn only. A mini app draws its own frame.
- **New:** a login's favorites may hold workspace items; the shell answers them with title, icon and colour.
- **Fixed:** Save to file works for a screenshot with no picked item.
- No migration. The client pair is v0.9.16.

## v0.500.35: the in-app agent, area screenshots and an update notice

- **New:** an in-app agent can read and use the window a person is in. It is off by default, each person turns it on, and the window asks on each turn. Stop ends it. Lessons can drive the window too.
- **New:** a person can capture an area of the screen. A screenshot is a plain upload to the workspace, by the same rule as a file. The MCP tool `screenshots` lists or returns them.
- **New:** an admin can show a notice before an update, with the version.
- **Changed:** Runners and `/api/runs` show a login only its own runs.
- **Fixed:** selected rows have readable contrast in every theme. A tool group takes only http and recipe tools through `group_slug`.
- Migrations 0362 and 0363 add the agent's call rows. The client pair is v0.9.14.

## v0.500.34: full-text search in an app's own database

- **New:** an app can declare an FTS5 table in its own database and search it in a query, an exec, a batch or a guard. The guide's "Full-text search" has the schema and the search code.
- **Fixed:** an app's SQL refuses `fts3_tokenizer`. A caller who could run a query could read a raw memory address with it.
- **Hardened:** the SQL rules stay on through COMMIT, and a package import refuses a trigger on a search index's own tables.

## v0.500.33: a company sign-in setup screen

- **New:** `MANTLE_OIDC_MODE=setup` opens a setup screen's API. A company admin enters the client secret, sealed and never shown again, runs a Test, and makes the SCIM token, shown once. Mode, issuer and client id stay in `.env`, and `.env` wins over the screen.
- `optional` or `required` closes the lock: the screen reads only, and writes answer 403 `setup-closed`.
- Migration 0361 adds the one-row table `sso_setup`. A box with no new setting behaves as before.

## v0.500.32: an app writes all or nothing, and shows when it loads its own data

- **New:** `host.db.batch`: an app's writes all or nothing, with an optional guard read under the write lock. Rows only, for everyone.
- **New:** the kit's `Loading`, for when the app itself loads its data.
- **Fixed:** `host.db.exec('BEGIN')` answered yes and held nothing. It is now refused, and the guide points to the batch. An Admin-run app that used this pattern now stops at that step.
- **Fixed:** a write that read a restored app's old row could land in a file nothing names.
- **Fixed:** `table_sql` and `file_sql` could read a pragma past the text check.
- **Fixed:** a failed export sync now shows in the app's errors, and the guide no longer says a sync costs no LLM.
- Pairs later with a client that pins the new share-ui. An old client answers 400 to a batch and writes nothing.

## v0.500.31: a canvas link serves only the media its editor could publish

- **Fixed:** a canvas save lists the declared files in its own workspace that the saver may edit. An open link serves only that list. A person who may only read a file cannot publish it, and a later move does not wake a declared file.
- **Fixed:** the link checks a file's first bytes against its type, so a document named as an image is not served.
- A canvas saved before this release plays no media on its open link until it is saved again.
- Pairs the brain with client v0.9.11: a canvas plays its media in the app.

## v0.500.30: a canvas can play sound and show pictures from Files

- **New:** the `mantle.media` bridge. A canvas declares its files, and the parent hands the bytes to the frame with the viewer's own rights.
- An open link always serves the media a canvas declares, as a page's images, within a media type list and a 10 MB cap. A file must have the canvas's home workspace.
- **New:** the tool `speech_file_create` writes speech clips to Files as mp3.
- `present_get` lists a canvas's declared files. `canvas_library` has a media guide.

## v0.500.29: the brain pairs with client v0.9.10

- Pairs the brain with client v0.9.10: the Tables screen import, and new items land in the switcher's workspace.

## v0.500.28: a duplicated or imported app lands where you asked

- **Fixed:** `POST /api/apps/:id/duplicate`, `/api/apps/import` and `/api/apps/import-package` now read `?ws=`. Before, the new app took the fallback home, which is Admin for an Admin user.

## v0.500.27: a first company sign-in can link the login SCIM made

- **New:** with `MANTLE_SCIM_AUTO_LINK=on`, and with SCIM and company sign-in both on, a first Entra sign-in links the login that SCIM made for the same person. The match uses the Entra object id and the tenant, never an email or a user name.
- It works only for a login that SCIM made, that never signed in, has no password, is enabled, and is not an Admin user or the original account.
- It is off by default. Migration 0360. Not tested yet on a real Entra tenant.

## v0.500.26: a table-type file makes one read-only database

- **New:** a dwg, dxf, dwf, xlsx, xls, csv or Microsoft Project XML file uploaded in Files makes one read-only database that stays with the file. The new tool `file_sql` reads it. The tracer, `circuit_verify` and the overview read the database and fall back to an old Table, file by file.
- **New:** `POST /api/tables/import` makes a Table from an upload on the Tables screen.
- **New:** the box line `MANTLE_NO_AUTO_TABLES=1` stops auto Tables and refuses the Table tools to apps. No existing box gets the line in this release. `scripts/install.sh` writes it on a new box.
- **Fixed on every box:** a private file gets no database, no Table, no child image and no vision call.
- `app_tools_set` refuses a new Table tool. `dwg-reindex` gets a database mode. There is no migration.

## v0.500.25: a company directory can add and disable logins (SCIM)

- **New:** SCIM 2.0 at `/scim/v2`: Users, ServiceProviderConfig, ResourceTypes and Schemas. It reads what Entra and Okta send.
- It is off by default. With no `MANTLE_SCIM_TOKEN_HASH` in the box's `.env`, every SCIM route answers 404. `pnpm -C server/web scim-token` makes a token.
- A disable or a DELETE ends the login's sessions, device bearers, API keys, MCP grants, peers and pairing codes. DELETE removes no data.
- A login that SCIM makes is a member with no workspace, never an admin. The original account is never seen.
- New: `GET /api/users/scim` shows the status. `GET /api/users/:id/left-behind` lists what a disabled login left.
- Migration 0359. A box that turns SCIM on needs the release Caddyfile refresh that a roll does. Not tested yet on a real Entra tenant.

## v0.500.24: the gateway does not send its token to a look-alike

- **Fixed:** a service on the services network could take the brain's name and catch the gateway's token. The gateway now resolves the brain's name and refuses an address inside the services subnet.
- **Fixed:** on Bun, a connection from a service still delivered its request. The gateway now also drops it in the request handler.
- **Fixed:** a wrong services range made the gateway listen on every address. It now listens on `127.0.0.1` only, and its start-up line says it is not serving.
- The method-override headers are dropped. The docs say not to name a service after a stack service.

## v0.500.23: the Status screen, company sign-in and the service gateway reach the boxes

- Pairs the brain with client v0.9.8: the Status screen and company sign-in screens.
- Gateway: its docs name a neutral example service. The Status screen shows the gateway container. A failed `.env` write refuses a roll, and the docs say how the first roll and a rollback behave.

## v0.500.22: an import table takes its file's home and grants, once

- **Fixed:** an import table and the images the extract worker makes from a
  file now take the file's home and grants, Write switch included. Before, they
  landed in Admin: a member who uploaded a file, or an app that did, could not
  read its table, and a file Admin could not read still put a copy of its
  content in Admin. This happens once, when the part is made. After that a part
  is an ordinary item: unsharing, sharing or moving the file does not change it.
  A file whose home is gone gets no part.
- **Fixed:** a second file with the upload name of an earlier one got no
  extracted images, and each retry logged an error. A new revision always has
  the old file's name, so every revision hit this. Each file now has its own
  image folder. Old images keep their names.
- **Added:** the `part-repair` maintenance task gives old import tables and
  images their file's home and grants. It changes only an item with the
  untouched Admin default. Dry run by default.

## v0.500.21: the service gateway (Data sources 1a)

- A new always-on `gateway` container is the one internal door from the brain to box services. It proxies `/svc/<slug>/<path>` only to an enabled service, over a new internal network `mantle_services`. It holds no database access: it reads the registry from the brain and posts its call rows there. See `docs/gateway.md`.
- First roll: the updater writes `GATEWAY_TOKEN` and picks a free subnet if the default range clashes. A box whose updater predates this runs the gateway with no token (every call answers 503) until its next roll.
- Migration 0358 adds `gateway_services` and `gateway_calls`.

## v0.500.20: the box status route for the Status screen

- New `GET /api/box-status`, for settings-area Admins only: the box's numbers, its containers and the core state, for the new Status screen in the client.
- The updater adds a `containers` map to `services.json` (state, health, restart count, start time). A box shows it only after its updater image rolls.

## v0.500.19: an app timer reads the box's own status

- **Fixed:** an app timer that called `peer_status` recorded this box's
  own line as `unavailable` on every run, so a fleet monitor app had no
  history for the box it runs on (the watched boxes recorded fine). The
  maintenance worker, which runs the timers, now collects the box's status
  itself, as the web process does, and a timer's `box_status` works too.
  The worker joins the parser's network so its parser check is real. A box
  that gives the web container the host's `/proc` (`MANTLE_HOST_PROC`)
  should give `worker_maintenance` the same mount.

## v0.500.18: a folder's home move takes its contents

This release pairs the brain with mantle-client **v0.9.6**: the move dialog offers to move a folder's contents.

- **Added:** a folder's move to another home can take what is inside it
  along. Before, only the folder moved: the sub-folders and files below it
  kept their old home and were read in the new workspace only through the
  folder. Now the move dialog offers "Also move the N items inside",
  ticked. Every item below the folder, at any depth, with the folder's old
  home moves too, by the same rules and the same "Keep it readable". An
  item stays where it is when it has another home, is of a kind the new
  home cannot hold, was "Removed here" for the new home (on it or on a
  folder it is in), or is in a folder you cannot open. The dialog says how
  many.
  A big folder moves 200 items per call, the folder itself last
  (`withContents` on `POST /api/grants/move` and its preview).
- **Fixed:** with the edit check on, a grant change on a folder (a home
  move, a share) by a Moderator who cannot open every item inside it
  failed with "subtree kept growing". The folder change now takes the
  locks of every item below the folder, read or not, as a folder rename
  already does (migration 0357).

## v0.500.17: team apps write wherever their user may write

### Team apps write files and Table rows where their user may

- **Changed:** a team app now writes files and Table rows wherever the
  user who runs it may write them by hand. This is the same rule as for
  any other share. Before, the file or Table had to be homed in the one
  workspace that holds the app, and no other workspace could read the
  folder.
- `file_upload`, `file_move`, `file_rename` and the Table row writes run
  as the user, in all of the user's workspaces. The item's and the
  folder's rights decide: the **Write** switch, or a Moderator of the
  home. A move still needs a Moderator of the file's home.
- A folder or Table that other workspaces also read is no longer refused.
  A new file is read by the workspaces that read its folder, client
  workspaces included, with no confirm step.
- A file write hands the app the file's place and kind only (id, folder,
  name, type, size), never its summary, title or hash.
- An app that several workspaces hold can now write too.
- A move of an existing file is still refused when it would make any
  workspace start or stop reading that file, also one the user is not in.
  Do that move by hand in Files.
- An Admin user who runs a team app writes with their own rights too, so
  the app can write in Admin's folders and Tables during their run.
- **Kept:** 16 MB of file per call, one Activity row per write, DWG import
  as a Files upload, no delete and no folder changes. A team app still
  never sends `confirm: true`. Shared links and read-only logins write
  nothing. The `app-files` group switch still turns `file_upload` on and
  off.
- **Note:** what the app writes can end up in the app's shared data, which
  every user of the app reads.

## v0.500.16: every Admin user sees the brain's activity, and only its own work

The Activity column, the journey feed and /traces showed the system's work
(extraction, ingest, workers, heartbeats) to the first owner only. Every
other Admin user saw an empty column, or only their own chat turns for a
while after they chatted.

- **Fixed:** every Admin user with the settings area now sees the system's
  work and their own activity. An Admin user without the settings area
  sees their own activity in the Activity column. Moderators and members
  are refused, as before.
- **Changed:** activity is the activity of the user it was for. No one,
  the first owner included, sees another user's activity: their chats,
  their runs, their heartbeats, or the work done on an item in their
  private workspace. Before, the first owner saw all of it.
- **Fixed:** every trace now names the user whose work it is, also when a
  background worker writes it (an extraction over a private note, an
  archived chat's summary, a run's step).
- **Changed:** work over an item of a shared workspace (not Admin) is the
  work of the user who made the item, while they are still in that
  workspace, so Admin users outside it do not see it. When the maker is
  not known, or the item is gone, the work is listed to no one, the first
  owner included: it is never shown as the system's or handed to the first
  owner.
- **Migration:** 0356 names the user on the traces stored before this
  release, from what each already records (a heartbeat fire, a run, a chat,
  a message, a pending call, an item's workspace, a parent trace). An older
  trace whose user it cannot tell (over an item that is gone, over a shared
  item whose maker is not known, or any other older activity it cannot
  place) is listed to no one, the first owner included: before this
  release the first owner saw it. The traces stay in the database; only
  the activity lists stop showing them. It changes only traces that name
  no user.
- **Upgrade note:** 0356 runs in one transaction at boot and reads every
  trace that names no user. On a box with millions of traces it may take
  minutes. Each statement waits at most 30 seconds for a lock; on a timeout
  the migration rolls back and the roll can be run again.

## v0.500.15: app timers (the fleet monitor, part 3)

- **Added:** app timers. A mini app can call one of its declared
  tools on a clock (every 1 to 1440 minutes), with no model and no one
  there: `app_timer_set`, `app_timer_list`, `app_timer_delete` and
  `app_timer_run` (MCP and the `apps` tool group). A timer runs as the
  login that set it, read only, through the same plan and checks as that
  login's `host.tools.call`, and only a tool that reads and spends nothing,
  with arguments its schema takes. A risky tool such as `peer_status`, or
  an HTTP tool that sends a vault secret, needs an Admin user. Each run adds
  a row to the app's own `_timer_runs` table, which the app reads and
  cannot change; old rows go after `keep_days`. At most 5 timers per app,
  20 per login and 100 per box (20 of them kept for Admin users); every 5
  minutes at least for a login that is no Admin user, 15 for an HTTP tool.
  The maintenance worker runs them every minute, each claimed right before
  it runs; after 5 failures in a row a timer runs at most every 30
  minutes, and `app_timer_run` and `app_timer_set` keep the same floors.
  Rows read at admin rules leave the log once the app runs below them, or
  when their timer is switched off or deleted. `MANTLE_APP_TIMERS=0`
  switches them off (a kill switch: any value but an on word is off).
  Migration 0355 (`app_timers`); docs/app-timers.md.
- **Rollback:** `packages/db/rollback/0355_app_timers.revert.sql` takes
  0355 off the ledger; the table stays and the older image runs no timer.

## v0.500.14: the brain pairs with client v0.9.5

This release pairs the brain with mantle-client **v0.9.5**. A box that
rolls to it also gets the new web app.

- **Added:** the help from the `?` button now shows the 6 new topics and the
  42 updated ones from v0.500.5. Before, the web app still used the old
  help.
- **Added:** the decider worker screen shows the last failure, and the Test
  button sends one real request (the web side of v0.500.7).

## v0.500.13: the parser image builds again

- **Fixed:** the release could not build the parser image. It downloads the
  DWG converter's source (libredwg 0.14) while it builds, and the GNU
  mirror it used stopped answering the build machines. It now downloads the
  same file from the project's own GitHub release. A checksum pins the
  exact bytes, so nothing in the image changes.

## v0.500.12: team apps upload, move and rename files in their own workspace

A team app is an app that a workspace other than Admin holds. Its users
could already add and change rows of their workspace's Tables. Now the app
can also work with files there, with the rights of the user who runs it.
This lets a document control app check a drawing out and back in.

- **Added:** a team app may call `file_upload` (a new file, or a replace
  with `overwrite: true`), `file_move` and `file_rename`. The file and the
  folder must be homed in the one workspace beside Admin that holds the app.
  An app that two or more workspaces hold writes no files.
- **Added:** the write runs as the user who runs the app. It lands only
  where that user may do it by hand: the folder's Write switch for their
  workspace, or a Moderator of its home. A move needs a Moderator of the
  file's home.
- **Added:** at most 16 MB of file a call. Any file type. An upload is read
  into the brain as a Files upload is, so a DWG imports as usual.
- **Added:** each call writes an Activity row with the folder and the file,
  never the bytes.
- **Added:** `file_upload` is now a tool row, so an app can declare it. The
  new system-wide group **File upload for mini apps** (`app-files`) holds
  it. No agent holds that group, and no recipe step may call it. Switch it
  off and no team app uploads; its moves and renames go through Files. An
  app that only Admin holds may now declare `file_upload` too, and runs it
  as an admin, like its other tools.
- **Added:** the file's folder decides how it is indexed. A team app may
  not pass `indexing`.
- **Unchanged:** a team app never changes who can see a file. A folder that
  another workspace also reads is refused, and so is a move of a file that
  another workspace reads, or `confirm: true`. No
  delete, and no folder create, rename or move. Shared links, read-only
  logins, API keys and linked brains write no files.
- **Changed:** a member's app tool call may now carry up to 24 MB, so that
  a 16 MB file fits as base64. Every other call keeps the 8 MB limit.
- **Changed:** the `app_tools_set` and `app_publish` warnings, the app
  authoring guide and skill, and the tools docs say the new rule.

## v0.500.11: a box can switch email sending off

A company can now stop a box from sending email, the same way it can switch
Telegram off. One line in the box `.env` does it, and nobody can turn it
back on from the app.

- **Added:** `MANTLE_POLICY_EMAIL_SEND=off` closes MantleOS's own mail
  transports: the connected mail accounts, over their SMTP server or
  Microsoft Graph. Both refuse first, and every Mantle path to them (the
  send tools, an approved call, a heartbeat, a run, an app, MCP) meets
  that refusal.
- **Added:** while it is off, `email_send` and `email_page` leave every
  agent's tools and the MCP tool list, a tool row under another name that
  runs one of them too. The grants stay, so the tools come back when the
  setting is removed.
- **Added:** an email waiting for approval stays waiting. Approving it is
  refused with `403 { error, code: 'policy_email_send_off' }`; it can be
  approved once sending is on again.
- **Not covered:** mail sent some other way: an MCP connector with a
  send-mail tool, an HTTP tool that calls a mail API with its own key, a
  sandbox that talks SMTP, a linked brain whose own policy allows sending.
  Who may add those is the admins' call, and network egress control at the
  box's edge stops the rest.
- **Unchanged:** reading and syncing mail, the email routes and every
  account, message, contact and pending row. An empty or `on` value is no
  rule. A value the box cannot read stops start-up with its name.
- **Added:** the Policy panel's `GET /api/policy` answers `emailSend.off`
  (`BoxPolicyReport` in `@mantle/client-types`, optional so a newer web app
  reads an older box). The web app shows it once it takes the new client
  types.
- See [docs/policy.md](docs/policy.md#email-sending).

## v0.500.10: the fleet monitor, parts 1 and 2 (box status and status links)

- **Added:** `box_status`, a tool that reports this box's health as numbers
  only: build, uptime, CPU, memory, disk, Postgres, each service up or
  down, model spend over 24 hours, 7 and 30 days, corpus capacity, the
  extractor's queue and dead letters, and logins by role. Never a name or
  anything a user wrote: its output is rebuilt from the status's fixed
  shape, so only known fields, numbers and checked values leave. It spends
  nothing and is cached for 30 seconds. On MCP, and in a tool group of its
  own (`fleet-status`) that no agent holds by default.
- **Added:** `peer_status`, which asks every watched linked brain for its
  `box_status`, eight at a time, 10 seconds each and 45 for the whole call,
  up to 64 boxes, plus this box's own. It calls nothing else, reads a reply
  up to 256 KB, and rebuilds each one from the fixed shape. In the
  `federation` tool group.
- **Added:** a peer's access scope (migration 0354). A `status` peer's token
  reaches `box_status` and `brain_capacity` on MCP and nothing else, on
  every list shape, as the owner; a `none` peer's token works nowhere.
  Only the owner may give a status peer a new token or turn it back on.
  Every existing peer stays as it was.
- **Added:** `scripts/peer-link.sh`, to link boxes from the shell with no
  password and no UI (`create`, `accept`, `list`, `revoke`). Tokens never go
  on the command line, and a plain http URL needs `--allow-http`. Each
  change is in the audit log.
- **Added:** `MANTLE_HOST_PROC`, an optional read-only mount of the host's
  `/proc` load and memory files, so the numbers are the host's.
- **Rollback:** `packages/db/rollback/0354_peer_status_link.revert.sql`
  closes every status and outbound-only peer before the older image runs.

## v0.500.9: canvas pictures lay out at the asked size

- **Fixed:** a Present picture often drew the canvas as if the window were
  800x600. The picture had the right size (1600x900, or the canvas's own
  size), but the canvas filled only its top-left corner. This hit the look
  a save returns, `present_render`, the poster (and so every page that
  embeds the canvas) and the `present_export` PNG.
- **Why:** the browser sidecar (browserless) drives the browser it starts
  with its own copy of puppeteer, and that copy gives every new page a
  default window of 800x600. It did so at a moment of its own, racing the
  render's own window size. On a busy box it often came last. On the dev
  box it lost between one render in six and four in ten.
- **Now:** the render names its window size as the browser's default when
  it starts the browser, so both set the same size, in whichever order.
  On the dev box: 0 wrong in 24 renders, against 4 in 24 before.
- A new browser test renders a canvas that reports its own window size, for
  a `fill` canvas and a fixed one, on the first render with no `slide`
  (`packages/tools/src/canvas-render/viewport.test.ts`). Set
  `MANTLE_TEST_BROWSERLESS` to a browserless endpoint to run it there too.
- **Fixed:** the picture of a drawing in a Word export had the same race.
  When it lost, the PNG came out at half its sharpness (1x, not 2x). It now
  names its window and scale the same way.
- One helper (`@mantle/tools/browserless`) now writes the launch options
  for both renders, so the next render that uses the sidecar gets it right
  too.

## v0.500.7: you can see when the decider fails

The decider is the small, fast model that picks which passages and
memories a turn needs. When it failed before, nobody saw it: the brain
just quietly lost that help.

- **Added:** a failing decider now raises a provider alert, the same kind
  the embedder and the extractor raise. A permanent failure (a refused key,
  no credits, a model that is not offered under zero data retention) shows
  at once. A short one (a timeout, an answer it cannot use) shows after 10
  minutes. A decision that works again closes the alert.
- **Added:** the decider worker screen shows the last failure: when, which
  model, and why, and whether it is still failing.
- **Changed:** the Test button sends one small real request, the same way a
  turn does, with the real privacy level and limits. It never retries and
  never lowers privacy. It only runs when you click it.
- **Fixed:** an older web app no longer breaks on an alert it does not
  know. New alert kinds go in a separate `otherAlerts` list.
- **Database:** migration 0353 adds `decision` to the alert subjects. It
  adds no table and no trigger.

## v0.500.6: the Changelog screen shows the newest release

- **Fixed:** the Changelog screen in the app showed v0.232.35 as the
  latest release on every box. It read only the old per-release files in
  `docs/_changelog/`, and nobody wrote those after v0.232.35.
- The screen now reads this file, `CHANGELOG.md`. "Latest" is the top
  release here, and "Previous versions" lists every release, newest first.
  The old files still fill in the early releases this file does not hold.
- The docs site and the app now split this file with one shared reader
  (`@mantle/files/changelog-parts`), so both show the same releases.
- **Unchanged:** the brain's Changelog doc collection still indexes only
  the old files. That is a change of its own.

## v0.500.5: every help box checked against today's screens

- **Docs:** the help that opens from the `?` button was checked page by
  page against what each screen does today. 42 help topics changed, and 16
  were already right.
- **Added:** 6 new help topics: Chats, Workspaces, Shared links, Telegram,
  Sessions and Changelog. New screens, such as `/chats` and `/changelog`,
  now open the right topic.
- **Docs:** 27 pages of the user guide were brought up to date: first
  steps, using the app, and admin.
- The web app picks up the new topics once it moves to the new
  `@crossworks/share-ui` release.

## v0.500.4: the changelog and docs catch up

- **Docs:** about 30 releases from v0.400.14 to v0.500.3 had no entry here.
  Each one has an entry now.
- Every entry names the release it shipped in. Before, 106 entries said
  "Unreleased".
- 20 doc pages were brought up to date with the same releases.

## v0.500.3: the MCP list shows the risky tools first

- **Changed:** an MCP client's tool list now starts with the tools that
  change things. An MCP client is an outside AI app, such as Claude or
  ChatGPT, that uses the brain's tools. Many clients show their permission
  screen in list order, and the risky tools used to sit at the bottom,
  under a long run of reads.
- On the tool map the order is `tool_write`, `tool_delete`, `tool_send`,
  then `tool_read` and `tool_help`, then the direct reads by name.
- On the full list every write comes first, then every delete, then every
  send, then the reads. Inside each group the tools go by name. A
  connector counts as a send.
- **Unchanged:** only the order moves. The tools, their rules, their
  descriptions and their replies are the same.

## v0.500.2: Bun first, in the repo guide

- **Docs:** the repo guide (`CLAUDE.md`) now says new server code must run
  on Bun. Bun is a newer JavaScript runtime: the program that runs the
  server's code. Node stays as the fallback, and new code must keep
  working on Node too, until the review on 2026-11-10 decides whether
  Node goes. No code changed in this release.

## v0.500.1: old tool names keep working on the tool map

- **Fixed:** a client that remembered the full tool list can still call a
  tool by its old name on a tool map connection. Before, a claude.ai
  connector or a Claude Code session that had cached the list got "Tool X
  not found" once the box turned the map on, until it reconnected.
- The map now registers every tool the gate allows under its own name, as
  the full list does. Only the list itself (`tools/list`) shows the map. A
  call by an old name is that tool's own call: the same checks, the same
  reply and the same call log row.
- **Unchanged:** a name the gate does not allow is still "not found". The
  four call tools and their class check work as before.

## v0.500.0: a major core update

This release pairs with mantle-client **v0.9.0**. Together they bring, since
v0.400.56: the MCP tool map (four call tools by risk class; only `tool_read`
runs unasked), web, api and the workers able to run on Bun
(`MANTLE_RUNTIME=bun`), every Node service started as `node` under tini,
the app sandbox upgrades (app history and the code tools' undo cap,
WebAssembly in the app frame, the bundler follow-ups), the Present public
link with its Moderator rule, the stricter password rule, the desktop
origin for the Tauri app, and the DWG picture follow-ups. The entries below
give the changes first shipped in v0.500.0; the releases v0.400.61 to
v0.400.75 further down give the rest.

### the MCP tool map (four call tools by risk class)

- **Added:** an MCP connection can ask for a short tool list, the tool
  map. Add `?tools=map` to the connector URL, or set
  `MANTLE_MCP_TOOL_MAP=1` for the whole box (stdio too). The default stays
  the full list. A linked brain's connection never uses the map.
- The map lists the core reads in full, `tool_help`, and four call tools:
  `tool_read`, `tool_write`, `tool_delete` and `tool_send`. Each call tool
  covers one risk class, which says how much a call can change. That is 25
  tools and about 35k characters, where the full list is 324 tools and
  about 396k. A shorter list costs the client fewer tokens on every turn.
- A tool's class comes from its policy: read, write, delete, or send (a
  write that sends, publishes or reaches outside the box). A call through
  the wrong call tool is refused, and the answer names the right one.
- **Security:** only `tool_read` is safe to let run unasked. It changes
  nothing, and nothing leaves the box but a linked brain read's query. Let
  the other three ask each time. The class of every tool is pinned by a
  test (`risk-class-snapshot.test.ts`).
- Each tool keeps its own gate, checks, reply and call log row, as on the
  full list.

### the desktop app is always let in (CORS)

- **Added:** the desktop app (MantleOS Desktop, built on Tauri) signs in to
  any box with no setting. The app loads its screens from its own address,
  `mantle-ui://localhost`, so every call it makes looks like it comes from
  another site. CORS is the browser rule that decides which other sites
  may call the brain. The brain now trusts the app's address by name, in
  one list: the box's `MANTLE_API_CORS_ORIGINS` plus the desktop app.
- Sign-in, sign-up with the setup code and the token login all answer the
  app. No web page can claim a `mantle-ui://` address, so this lets nobody
  else in. A `*` in the env is still refused on `/api/auth`. The desktop
  address is never a target for a company sign-in hand-off.
- **Added:** the desktop app may show a Present canvas in a frame, by the
  same name. A wildcard is still never carried over.
- **Changed:** CORS allows the `Last-Event-ID` header and shows the `Date`
  header by name. A live stream sends `Last-Event-ID` after a reconnect,
  to pick up where it stopped. The assistant dock reads `Date` to time its
  safety check by the server's clock.

### a CI runner on the workstation, and a quicker release check

- **Added:** `infra/ci-runner/` lets build-check run on our own
  workstation instead of a GitHub machine. CI (continuous integration) is
  the set of checks that runs on every push. The workstation has more
  cores, so the test suites finish sooner. Each job gets a fresh runner
  container with no Docker and no extra rights; it starts its own
  Postgres. Pull requests always stay on GitHub's machines.
- The repo variable `CI_SELF_HOSTED` turns it on or off. While it is on,
  every push to `main` or `feat/**` waits for the workstation, so turn it
  off when the workstation is down. Setup and logs:
  `infra/ci-runner/README.md`.
- **Changed:** the release guard (`release.yml`) reuses a green
  build-check of the tagged commit instead of running the same tests
  again. It retries the GitHub API when a call fails.

### a mini app may run WebAssembly

- **Fixed:** a mini app can load a WebAssembly module. WebAssembly (wasm)
  is compiled code, for example from Rust, that runs fast in the browser.
  The sandbox kit builds Rust to wasm for apps, but the app frame's
  security rules (its CSP) blocked it, so every such app failed.
- The frame now allows `'wasm-unsafe-eval'`. That allows wasm compilation
  and nothing more: `eval` and `new Function` stay blocked, and the app
  still has no network. A wasm module can do only what the app hands it.
- **Docs:** the app authoring guide says how an app ships a module (base64
  in a `.ts` file, no network) and how to keep it small.

### the app bundler follow-ups (the 4 LOWs of the bundler audit)

- **Changed:** an app frame may load only the `/canvas-runtime/` files its
  import map names (echarts, d3, three, konva, katex, the diagram
  templates), not the whole folder. Alpine.js, reveal.js and the vanilla
  motion build stay out of apps.
- **Fixed:** a build message about the app's own code no longer quotes a
  server path (one under `node_modules` or the server's workspace, for
  example a CSS `url()` that names a package file). The path reads
  `<server file>`; the message keeps its place in the app. A message
  located in a lucide-react file no longer names that file.
- **Fixed:** the check of an app's imports from the shared runtime reads
  the parsed source, not a pattern. An escaped name or specifier
  (`import { \u0068ost } from '\u0040host'`) is now checked as what it is.
- **Changed:** a build records the bundler rules it was made under. A
  build older than today's rules no longer goes live without a new build:
  - `app_publish` refuses it ("run a build again, then publish");
  - a full snapshot restore and a restore from Recently deleted put the
    code in the draft and say so (`stale_build`); the data is restored;
  - a copy leaves it out (an old live build puts the copy's code in the
    draft).

  Builds with no record count as current from 2026-10-27 on.

## v0.400.75: DWG pictures, the follow-ups (after v0.400.46)

- **Fixed:** a closed box inside a sheet whose real border is drawn in
  segments (each shorter than the box) is no longer taken for the border,
  so the content around it is no longer cut. Thin strokes outside the box,
  on one line, that together run past both of its edges now count as an
  edge, as one long line already did.
- **Fixed:** a border stroke drawn twice, the copy out by floating-point
  noise, no longer makes the real border lose (a small tolerance on the
  edge).
- **Fixed:** the error text of a DWG picture or crop no longer carries the
  parser container's temp paths: an OSError gives only its reason, and any
  other error's absolute paths read `<file>`.
- **Changed:** a blank `dwg_render` window with no sheet frame says the
  sheet could not be found: model space may be empty, or its entities could
  not be read (the frame is also missing when reading them failed).
- **Tests:** the border-try cap and the inside-line rule each have a test
  that fails without them.

## v0.400.74: the SQL children read their ends right (follow-up of v0.400.55)

- **Fixed:** a statement refused at the memory limit no longer costs a
  healthy child its place. A child being killed held a place in the pool
  count, so the pool could look past its cap and kill a child that had just
  answered.
- **Fixed:** an app can no longer fake the memory limit. A trigger that
  raised the words "out of memory" made every write kill and replace a SQL
  child. The limit is now read from SQLite's own code (SQLITE_NOMEM) or
  Bun's out-of-memory RangeError, never from the text.
- **Changed:** the fork that replaces a child killed at the memory limit is
  paced: 4 at once, then 2 a second for the whole server, for app SQL and
  for `table_sql` alike (a fork blocks the event loop for tens of
  milliseconds). A statement that needs such a fork waits its turn, at most
  its own time limit, then hears "busy". A statement on a free child never
  waits, and a read's one second try forks at once.
- **Changed:** a SQL child says when it runs. An exit before that reads as
  "did not start" (its memory limit may be too small for the runtime), not
  as a statement at the limit. A child SIGKILLed by someone else (most
  likely the kernel, short of memory) says so, in place of a bare "exited".
- **Changed:** the server's own steps on an app file (a schema script, a
  write batch, a copy, an import) that meet the limit say the file or a
  value is too large for the step, not "add a LIMIT".

## v0.400.72

### a wrong MANTLE_RUNTIME is caught before a roll

- **Added:** the updater refuses a roll, with nothing changed, while `.env`
  holds a `MANTLE_RUNTIME` other than empty, `node` or `bun`, holds the line
  twice, or writes it in another form (`export`, blanks around the `=`).
  Before, the roll pulled, migrated and then every app service stopped at
  start, so the site was down until `.env` was fixed. It reads the line as
  compose does (quotes, a trailing comment). A target older than v0.400.62
  runs Node and is never refused for this; for `bun` the log says so. It is
  the first check of a roll: it reads `.env` only.
- **Added:** `scripts/sanity.sh` shows the runtime of web, api and the
  workers, warns about a container still on the old runtime after `.env`
  changed, and fails on a word `run-service.sh` refuses or a doubled line.

### live updates checked on Bun

- **Checked:** live updates (`/api/realtime`) on Bun, in the lab: every one of
  20 streams got each event, filters and owner isolation held, and a stop
  with streams open exited 0, the same as on Node. See docs/update-prod.md,
  Live updates on Bun.

## v0.400.71: every Node service starts as node itself

- **Changed:** on Node (the default `MANTLE_RUNTIME`), web, api and the ten
  workers start as `node --import tsx <entry>` in their package, through
  `scripts/run-service.sh`, with no `pnpm` or `tsx` process above them.
  sandboxd and the parser start the same way (`env -C <package> node ...`).
  Each service gives back about 96 MB at rest: about 1.3 GB on a box with
  all 14 (PSS 4,066 MB to 2,727 MB, measured on the first port of this
  change). The container's own folder stays `/app`, so every
  `docker exec ... pnpm -C ...` command works as before.
- **Fixed:** a stop of `sandboxd` ends at once (tini passes the SIGTERM; it
  has no handler of its own), where `pnpm start` above it exited 1 on its
  own terms.
- **Changed:** every long-running service on the server image has
  `init: true`. tini is PID 1 and the runtime its child, so a stop during
  boot ends at once, where node as PID 1 would ignore it until the SIGKILL.
  It also reaps the processes a `docker exec` leaves behind. Bun runs under
  tini the same way.
- **Known:** a box whose `docker-compose.yml` has local edits keeps its old
  compose at the roll (the updater says "SERVER COMPOSE NOT REFRESHED"). It
  gets the new start with no tini, so a stop during boot waits for the
  SIGKILL. Move the edits to `docker-compose.override.yml` and run
  `scripts/compose-adopt.sh`, or add `init: true` to each service there.

## v0.400.70

### the code tools' undo limit is a setting

- **Changed:** the undo records the code tools keep per app (the newest 20)
  were also held to a fixed 64 MB. That limit is now `APP_CODE_EDIT_MAX_MB`
  (default 64, so nothing changes unless it is set).
- **Fixed:** `docker-compose.yml` now passes `APP_SNAPSHOT_MCP_MAX_MB` to
  the app containers. Before, a value set in `.env` never reached them.

### only a Moderator opens a canvas's link

- **Changed:** only a Moderator of a Present canvas's home workspace can make,
  change or stop its open link, as for an app. Someone who may only edit the
  canvas is refused, in the Access panel and by the assistant's link tools,
  with words that name the rule. A link made before stays live.
- **Database:** migration 0352 makes the edit check ask the same (an app's or
  a canvas's link needs a Moderator of its home). No row changes. Rollback:
  `packages/db/rollback/0352_canvas_link_moderator.revert.sql`.

### a tool to read again the PDF scans that drew blank

- **Added:** maintenance task `blank-scans` (`pnpm -C server/web blank:scans`).
  It finds the PDF scans that page OCR read as blank before v0.400.56 (images
  in JPX, CCITT or JBIG2): SQL, then a search of each file's bytes, with no
  model call. The dry run prints counts and an estimated cost.
  `--apply --before=<the day the box got v0.400.56>` reads the hits again, a
  batch at a time, and never sends a file twice.

### a box can run its services on Bun

- **Added:** the server image holds Bun 1.4.4 beside Node, for amd64 (the
  baseline build) and arm64, each pinned by its checksum.
- **Added:** `MANTLE_RUNTIME=bun` in `.env` starts web, api and the ten
  workers on Bun, then `docker compose up -d`. Empty or `node` keeps the Node
  start of before. migrate and sandboxd stay on Node. See
  docs/update-prod.md, "Running a box on Bun".
- **Changed:** those services start through `scripts/run-service.sh`, which
  hands the process to the runtime, so a stop signal still reaches it.

### on Bun, files go through Bun's own S3 client

- **Changed:** a service that runs on Bun (`MANTLE_RUNTIME=bun`) checks,
  stores, reads and deletes files through Bun.S3Client, which is native. The
  AWS SDK cost each such process about 27 MB, and a check took three times as
  long. The bucket checks and the store tools (ensure, verify, copy-from) stay
  on the SDK, and so does every service on Node.

### the static client host is lighter

- **Changed:** the `client-web` container serves the owner UI as plain
  files. It now runs on Bun and uses about 20 MB, where `next start` took
  about 170 MB. Its memory limit drops from 768m to 256m.
- **Fixed:** `MANTLE_APPEARANCE_ORIGIN` points the host's appearance read
  at `web:3000` on the box's own network, so the box no longer needs to
  reach its own public address.
- Pairs the static client v0.8.11.

### a stronger rule for new passwords

- **Changed:** a new password still has at least 8 characters, and now at
  most 72 bytes (was 1024; bcrypt keeps no more). Below 20 characters it uses 3 of
  small letters, capitals, digits and symbols; a passphrase of 20 or more
  needs no mix. The common-password list is on for every box, not only under
  a box policy. A refused one answers `password_weak` for too few kinds.
- **Changed:** the common check is stricter: it also catches short keyboard
  and word shapes (`Pass1234`, `Q1w2e3r4`, `Qwer123!`), a short piece said
  again (`Ab1!Ab1!`), and a password that is half runs or more.
- **Unchanged:** a password set before keeps working, and only a box policy
  asks for a change at sign-in, on its own minimum and the common list. On a
  box with `MANTLE_POLICY_PASSWORD_MIN`, a login whose password the stricter
  common check now catches is asked to change it at its next sign-in.
- **Added:** `GET /api/auth/bootstrap-state` carries `passwordRule`, so the
  sign-up, invite and change forms can show the rule as the person types.

### app history for audits (compare in place, git bundle and back)

- **Added:** `code_diff` compares two states of a mini app's source as
  unified diffs: `draft`, `live` or a history entry by seq (`v3`); live to
  draft by default; all files or one `path`, cut and said so past the
  answer's limit. An entry's side is the code it made live, never the draft
  a snapshot kept. `app_log` lists the history line for an audit (seq,
  kind, trigger, note, actor and login id, time, file count and size),
  from the rows only, never the code; `before_seq` pages on. Both are reads
  with `app_snapshot_list`'s gate (a read of the app, `ownerOnly` +
  `loginTurns`), on MCP and in the `apps` group.
- **Added:** `app_export` takes `format: "git"`: the app's versions as a
  git bundle (`.bundle`), one commit per publish on `main`, oldest first.
  Each commit holds only what a version row never changes (time, `vN
publish`, the restore it came from, the role as author, never an email),
  so the same versions give the same commit ids on every export; the
  editable note and the login id ride as git notes (`refs/notes/commits`).
  Code only (no data, no draft, no secret), with a package export's read
  right. Written in TypeScript (a pack and the bundle header, streamed to
  disk; no `git` binary on the box). Bounded: 5000 versions, 256 MB of code
  read, a 64 MB bundle, two exports at a time per process. A name git
  refuses on a checked clone (`.git`, `.gitmodules`, `.gitattributes` and
  their NTFS short names) is left out and listed. An outside agent
  downloads it with `GET /api/v1/files/{id}/download` and runs `git clone`,
  then log, blame and bisect (docs/app-authoring-guide.md, "History:
  versions and snapshots").
- **Added:** `app_source_from_bundle` brings an outside agent's work back:
  the newest commit of a git bundle in /files (`git bundle create
back.bundle main`, then an upload) becomes the app's draft, and the draft
  builds. Its history must hold the live version's commit, or nothing
  changes (export again and merge). The live app does not change; publish
  is its own step. Same rights as `app_source_set`, and a read of the file.
- **Security:** the bundle is untrusted input, read by a pack reader in
  TypeScript with limits: 64 MB, 50,000 objects, 1 MB an object, a delta
  chain of 50, 256 MB unpacked in all, and its checksum. Plain files and
  folders only: a symlink, a submodule, an odd file mode, a `..` or `.git`
  name, or a file that is not UTF-8 text fails the import, naming the path.

## v0.400.61

### a slow large upload is no longer cut at 300 seconds

- **Fixed:** a large upload over a slow line now finishes. Node gave a
  request 300 seconds to arrive in full, then answered 408. A 451 MB
  upload at about 1.1 MB/s died at 309 seconds, and the client showed "No
  progress for 60s".
- The server now gives a request the time the streamed upload cap needs at
  128 KiB/s, and never less than an hour. The default cap of 512 MB gets
  about 68 minutes. The limit covers the request's arrival only, so live
  streams and downloads are not cut. Slow headers still stop at 60
  seconds.

### switching calls on works with no restart

- **Fixed:** switching Calls on in Settings > Services started LiveKit, but
  the brain kept an empty calls host until `web` was recreated by hand, so
  every call answered "Calls are off on this brain". A roll now writes
  `MANTLE_CALLS_HOST` ahead, as `install.sh` does, and a switch that writes
  the calls host or key recreates the app containers once, as a new token
  already did.

### a Present canvas has an open link

- **Added:** a Present canvas (a deck, a dashboard, a schematic) can have an
  open link, made in its **Access** panel as for a page. The link shows the
  canvas live, full screen, always the latest save, with a small "Shared
  canvas" label that carries Replay and Full screen. No login is needed.
- **Security:** the canvas runs in the same locked frame as in Present (no
  network, no cookies, no tools). The link page lets the frame load the brain
  only, so a canvas cannot send its frame to another site. The link is checked
  again on every frame load, so stopping the link or deleting the canvas ends
  it at once. Both new routes take a rate limit, and the link page never
  starts a render.
- **Known:** a link reads and writes no saved canvas data (`mantle.data`). A
  canvas has no contact share yet.

### on Bun, a search pattern too hard for the engine fails out loud

- **Fixed:** `code_search` on Bun no longer says "no hits" when hits
  exist. Bun's regex engine (the part that matches search patterns) gives
  up on a very hard pattern and answers "no match" with no error. On Bun a
  line that takes 250 ms now fails the search, and the message says how
  to get round it. Node does not change.

## v0.400.56

### a SQL process has a memory limit

- **Fixed:** one row of many large columns could take a SQL process to several
  GB in a web container of 3 GB, and an open-link visitor could ask for that.
  Each value passed the size limit, and the row was built before the reply
  limit could read it. A SQL process now runs under a kernel limit of 1 GB on
  Linux, and it stops near 500 MB of real memory. Node needs about 575 MB of
  that limit to start, and most of it is address space it does not touch.
- **Changed:** a statement that meets the limit fails with a message that
  names the way out, and its process is replaced. If the engine ends the
  process, the message says the limit is the likely cause. A read that fails on
  a process that served before gets one try on a new one, so its answer does
  not depend on what ran before. A write does not.
- **Changed:** when many SQL processes together fill a container, the kernel
  kills one of them and not the server. A crashed process writes a small core.
- **Known:** some very large legal work now fails: a write batch of about
  220 MB or more, and an IN list of 2 million literals.

### sandbox image 24.04-v4, every language with its kit

- **Changed:** the default sandbox image is `24.04-v4`. A sandbox is a
  closed-off computer where agents build and run code. It now holds Node
  26, Bun, Python 3.12, Go 1.27 and Rust 1.99 (with the wasm32 target,
  wasm-pack, wasm-bindgen and wasm-opt). Each language comes with a kit of
  libraries, ready in the image or in its package cache, so a first build
  works with no network. SQLite works in every language, and the `sqlite3`
  and `duckdb` command lines are there too.
- The image is reproducible: base images by digest, apt from a dated
  snapshot, every binary checked against a pinned sha256, every library
  from a hashed lockfile.
- **Added:** `/etc/mantle/sandbox-kit.json` lists what the image holds.
  Its shape is a contract (schema 2), described in `docs/sandboxes.md`:
  fields are only ever added, and a rename or a removal bumps the schema.
  The code tools read it to say what a target can use. `sandbox-smoke`
  proves the kit works online and offline.
- **Added:** the sandbox network allows `proxy.golang.org`,
  `sum.golang.org` and `index.crates.io`.
- **Changed:** images are kept disk-safe. The updater pulls the base image
  only when there is enough free disk, and prunes old sandbox images (it
  keeps the pin, the one before the roll, the two newest and every image a
  container uses). sandboxd refuses to pull on a nearly full disk.
  `roll.sh` prints the disk and the sandbox images after a roll.

### a team's app keeps the team's rules for an Admin user

- **Fixed:** an app held by a team ran at admin rules when an Admin user
  opened it, so every tool it declared ran with the admin's rights. The
  check read who holds the app in the caller's own view, where the team's
  grant was not visible. It now reads on the admin pool, and only for the
  owner's app.

### map is the default tool loading for assistants

- **Changed:** an assistant with no `tool_loading` set now runs `map`. Tool
  loading decides how an agent sees its tools on each turn. On `map` it
  gets its core tools plus a short map of the rest, and calls those
  through `tool_call`. The 2026-10-31 bench and the dev trial measured
  this mode.
- An assistant on a Haiku model runs `deferred`, which scored better for
  it on the bench (91 of 101, against 86 on the map). Every other agent
  (specialists, workers) stays on `full` until it is measured. An agent's
  own `params.tool_loading` still wins. Docs: docs/tools-and-skills.md,
  "The default mode".

### eleven more libraries for mini apps

- **Added:** a mini app may import `mathjs` (units and engineering maths),
  `date-fns`, `zod` (form checks), `@tanstack/react-table` (v9) and
  `@tanstack/react-virtual` (big grids, long lists), `@dnd-kit/core` and
  `@dnd-kit/sortable` (drag and drop), `fuse.js` (fuzzy search),
  `papaparse` (CSV), `pdf-lib` (make a PDF), `qrcode`, and `markdown-it`
  with `dompurify`. Each is served by the brain as its own file and loads
  only when an app imports it; an app that imports none loads the same
  runtime as before. `canvas_library` with `for: 'app'` has a guide for
  each, and the app authoring guide a table of which library does which
  job. A Present canvas may import the plain ones too (no canvas guide).
- **Security:** none reaches the network, and none compiles code unless an
  app calls `z.compile()` or turns `jitless` off, which the frame refuses.
  Zod runs with `jitless` on, so it never probes for `new Function`
  under the frame's CSP; Papa Parse refuses `download` and `worker` with an error that says
  so; markdown-it output goes through DOMPurify, which the guides require.
  math.js runs a person's own formulas; the guides say never to run formula
  text another person saved (math.js is not a sandbox for it).
- **Changed:** an import the runtime does not export now lists at most 60
  of the module's names, the close ones first (mathjs exports over a
  thousand).

### PDF scans in JPX, CCITT and JBIG2 draw

- **Fixed:** a PDF scan whose images use JPX (JPEG 2000), CCITT or JBIG2
  rendered as white pages, with no error. pdfjs loads those decoders from a
  directory the caller must name (`wasmUrl`), and no open named it, so it
  dropped each such image. OCR then read a blank page: the document was
  skipped as `no_text_layer`, or the model's sentence that the page is blank
  was indexed as the document. Every open now names the directory, through
  `withPdf`, so the render and the pictures pass both draw these images. The
  decoders load from the image's own disk, with no network. A 75 million pixel
  JPX page stays well inside the parser's 2 GB limit.
- **Not repaired:** documents already stored stay as they are. How to find them
  is in `docs/parser.md` ("Scans that drew blank before the decoders"). Reading
  them again spends model money, so it waits for the owner's word.

### the documents engine on by default, and in team apps

- **Changed:** the documents engine (Gotenberg, Settings > Services
  **Documents**) is on by default. A new install starts it. An existing box
  gets it at its next roll (the updater, and `scripts/roll.sh` step 3c, so
  the roll that brings this release already starts it), unless it was
  switched off on purpose: `MANTLE_DOCUMENTS_OFF=1` in `.env`, which an off
  in Settings > Services and `install.sh --no-documents` now write, or an
  accepted Settings off in the audit log from before. The roll log says
  what it adds: about 700 MB to download, 2.4 GB on disk, up to 2 GB
  memory. Too little disk, under 3000 MB of memory, an unreadable audit log
  or a failed image download switches nothing on and says why; the roll
  goes on. Off works as before.
- **Security:** the engine refuses every folder URL (`CHROMIUM_DENY_LIST`),
  so a caller's HTML cannot list `/tmp` or a job's folder to find another
  job's files.
- **Added:** team apps may call `pdf_render`, `screenshot_render`,
  `office_to_pdf` and `pdf_tools` (v1 refused them). The inputs are read in
  the app's scope, a page print (`node_id`) is refused, and the file lands
  at the top of Files in the workspace that holds the app, only for a user
  who moderates it, indexed by its metadata only (no model reads it);
  anyone else gets an error that says to pass `bytes: true`. The app's declared tools, the author ceiling and the run's
  scope are unchanged; a shared link still calls no built-in tool.
- **Added:** the four tools take `bytes: true` from an app's own call:
  nothing is saved, and the PDF or picture comes back as base64 within
  `file_read`'s caps (16 MB a call). An agent or an MCP client is refused.

### a drawing's picture frames the sheet, and dwg_render

- **Fixed:** the picture of a DWG or DXF frames the sheet, not all of model
  space. A note parked far off the sheet no longer holds the sheet in a
  corner. What is left out is said in the digest and in `frame.off_sheet`.
  A drawing with nothing far off draws as before. A stored picture stays as
  it is until its file is extracted again.
- **Added:** `dwg_render` (group `circuits`, and MCP) draws one uploaded DWG
  or DXF on request: the sheet, a window in drawing units, or all of model
  space. Read only: the picture goes back to the caller and nothing is saved.
- **Added:** a mini app can show a picture. `file_read` and `dwg_render` take
  `bytes: true` from an app's own call and answer base64 (at most 16 MB a
  call), which the app turns into a data: or blob: URL. An agent or an MCP
  client gets a refusal that names what to use instead.

### the server runs right on Bun (fixes B0 to B2)

- **Added:** a Bun compare lane. Bun can ignore an option without an
  error, so a green start proves little. `scripts/bun-compare.mjs` runs the
  test suite on Node and on Bun and names every test that fails, skips or
  goes missing on Bun, against a baseline that may only get shorter.
  `.bun-version` pins the version. `bun-lane.yml` runs it in CI; it
  reports and never blocks.
- **Fixed:** the DNS pin and the tailnet proxy work on Bun. Bun ignored the
  setting that carries them, with no error, so the pin was off and a
  proxied call went direct. On Bun the real `undici` package now makes the
  call (`packages/std/src/undici.ts`). Node still uses its own fetch.
- **Fixed:** three calls Bun does not have no longer throw. One of them ran
  each time a mini app started a new SQL child.
- **Fixed:** more Bun gaps closed: one Content-Type on every runtime, Bun's
  parse and abort errors, an unread body, a stalled request, a wrapped
  fetch, child processes, the render limit and the heap target. A PDF scan
  on Bun waits for its images, a legal JPEG scan no longer dies at the
  parser's limit, and the `table_sql` child refuses env files.

### table_sql runs in its own process, with size limits

- **Fixed:** a `table_sql` query that runs too long now really stops. It
  runs in a child process, a separate program the server can kill. Before,
  a query stuck inside SQLite kept one CPU core busy for ever, even after
  the caller got its timeout.
- **Fixed:** `table_sql` has the app pool's limits: 16 MB a value and
  16 MB a reply. Before, one statement (`SELECT zeroblob(943718400)`) took
  the web process to 1.87 GB on Node and 2.73 GB on Bun.
- **Fixed:** each SQL child dies with its server. A child that dies between
  two statements no longer costs the next one: a read runs again on a
  fresh child. The guard also holds when the box has run out of file
  descriptors.
- **Fixed:** a role statement retries every catalog race, deadlocks too, so
  a cleanup no longer fails by chance on a shared database.

### a mini app can show a picture

- **Added:** `file_read` and `dwg_render` take `bytes: true` and answer the
  file as base64 (the picture's bytes written as text), at most 16 MB a
  call. Before, an app could not show a stored image: it has no network,
  and `file_read` gave a picture's text, which is nothing.
- Only an app's own call gets the bytes. An agent or an MCP client is told
  what to use instead, since base64 in a model's answer costs the turn and
  buys nothing. It grants no new read.

### code tools, edit a mini app's source in place

- **Added:** six plain tools that view and edit a mini app's DRAFT source
  without moving whole files, over MCP and in the brain: `code_view` (the
  file tree, or numbered lines of one file), `code_search` (hits as
  `file:line: text`, capped; a regex runs in a worker and is stopped after
  3 s),
  `code_edit` (exact text that must match once, all edits or none, a dry
  run, a unified diff), `code_insert`, `code_write` and `code_undo` (by the
  `edit_id` each write returns). Each
  takes `target: "app:<id>"`; the brain makes no model call. Every read and
  write returns the tree's `rev`, and a write with a stale `base_rev` fails
  with the current one; `build: true` runs `app_build` in the same call and
  returns its errors. Access is the app tools': the reads ask what
  `app_get` asks, the writes what `app_file_write` asks. Granted with the
  `apps` tool group (Appsmith); a `code` line on the tool map. `code_view`
  with no path also returns `kit`: the language, the entry rule and every
  import the app build allows, read live from that build's allowlist.
- **Changed:** `app_file_write`, `app_file_delete` and `app_source_set`
  write through the same draft write. `app_source_set` takes `base_rev`;
  `app_get`, `app_file_write` and `app_source_set` return the `rev`, and
  the three writes their `edit_id`.
- **Migration 0351:** `node_snapshots.trigger` gains `pre_code_edit`: each
  such write records what it changed (the files as they were, code only)
  and returns that entry's id as its `edit_id`; `code_undo` takes one write
  back by it (or the newest write of a path) only while its files are as it
  left them, an undo returns its own `edit_id` (to redo), and an undo to
  code taken at team rules puts the app back at team rules. The newest 20
  per app are kept within 64 MB, left out of the History list and the
  lookups by id. Rollback:
  `packages/db/rollback/0351_code_edit_history.revert.sql` (optional).

### company sign-in in the apps (SSO, milestone 2)

- **Added:** the web app, the desktop app and the phone can
  use company sign-in too. The client sends a PKCE challenge, the brain
  sends back a one-time code, and the client trades the code for a session
  (`POST /api/auth/oidc/exchange`). A code is 256 bits, lasts 2 minutes and
  works once; only its hash is kept. The code goes only to `mantle://oidc`,
  pages on the brain, `MANTLE_CLIENT_ORIGIN` and the named CORS origins.
- **Added:** for a linked login, a fresh company sign-in takes the place
  of the password when it makes a key or approves an MCP client
  (`POST /api/auth/oidc/fresh`).
- **Unchanged:** with the mode off, none of this runs. Migration 0350.

### the tailscale sidecar sends no logs home

- **Changed:** the tailscale sidecar no longer uploads its logs. It is
  always up, so a box that never joined a tailnet (a private network)
  sent about 11 KB of startup lines to `log.tailscale.com` on every start.
  `TS_NO_LOGS_NO_SUPPORT` now defaults to true. A box on a tailnet that
  demands flow logs can set it to false in `.env`.

## v0.400.45: map tool loading, a third mode beside full and deferred

- **Added:** `params.tool_loading: 'map'`. The agent gets the same core
  tools as on deferred, plus `tool_call` and `tool_help`. Every other tool
  it holds is named in a tool map at the top of its prompt: one line per
  area, such as `area (gloss): object(verb verb) verb`. The map is the
  same bytes every turn for the same grant, so the prompt cache keeps it.
- A call through `tool_call` runs the same checks as a direct call.
  `use_tool` and `tool_search` still work as other names for it. A wrong
  name gets the three closest names back, and bad arguments get the tool's
  schema back once per turn.
- The MCP surface did not change here (see the MCP tool map above). Docs:
  docs/tools-and-skills.md, "Map tool loading".

## v0.400.44: company sign-in (SSO), milestone 1

- **Added:** a person can sign in with their company account. SSO (single
  sign-on) means one company login works for many apps. The brain speaks
  generic OIDC, the open sign-in standard (authorization code with PKCE,
  state and nonce). Nothing in the code names one provider; the docs give
  a Microsoft Entra guide.
- The box `.env` sets the mode: `off` (the default), `optional` or
  `required`.
- A person links their company account while signed in, by issuer and
  subject only, never by email. The offer can be put off for 7 days, and
  profile settings have it too. In optional mode a person can unlink (a
  login with no password sets one first).
- Required mode locks nobody out. An unlinked login signs in once with its
  password and is held at the link step. The original account and outside
  logins keep their passwords. SSO never creates a login or an admin. An
  SSO session lasts `MANTLE_OIDC_SESSION_HOURS` (12 by default).
- **Unchanged:** with the mode off, none of this runs, and every answer is
  the same as before. Migration 0349.

## v0.400.43

### the box policy block (corporate Phase 1)

- **Added:** four settings in the box `.env` let an operator set rules for
  the whole box. Empty means no rule, so a box with none set works exactly
  as before.
  - `MANTLE_POLICY_TELEGRAM=off`: Telegram stops. The poll worker idles,
    the `telegram_*` tools leave the lists, and the Telegram routes
    refuse with a 403. Rows are kept.
  - `MANTLE_POLICY_MODEL_DENY` and `MANTLE_POLICY_PROVIDER_ALLOW`: block
    models, or allow only some providers. One check covers every model
    call (chat, failover, sub-agents, embeddings, vision, speech, images,
    the decider) and web search. Auto routers are blocked while a deny
    list is set. Pick lists hide blocked models and saves refuse them. A
    refusal opens a `model_policy` provider alert.
  - `MANTLE_POLICY_PASSWORD_MIN`: a minimum password length plus a list of
    common passwords. A sign-in whose password fails the rule must change
    it first.
- **Added:** `GET /api/policy` feeds the read-only Policy panel (404 when
  no policy is set). Migration 0347. Docs: docs/policy.md.

### over MCP, replacing or deleting a key waits for a person

- **Changed:** when an MCP client replaces or deletes a vault key, nothing
  changes at once. The change is sealed on the key's row, and a pending
  call names the key, its kind, its target and a masked preview, never the
  value. A person approves it on the Pending screen or a Telegram card.
  `pending_approve` over MCP refuses it.
- The approval makes the change through the vault's one write door and its
  checks again. Any other write to the key makes the hold stale, and a
  rejection drops it.
- **Unchanged:** adding a new key is still instant. An import adds at once
  and holds its replace rows for one approval. The Keys screen is the
  same.
- **Added:** the Assistant's tables-rows group gains `table_rows_add` and
  `table_rows_upsert`, so it writes many rows in one call.

## v0.400.41

### many row edits in one call, by row id

- **Added:** `table_rows_upsert` takes the key `["@row_id"]`. Each row
  carries its row id and is updated, never added. An unknown, missing or
  repeated id, or a row with no cells, rejects the whole call before
  anything is written. This helps MCP clients that ask the user to allow
  every write (ChatGPT does): ten row edits become one approval, not ten.
- **Changed:** the one-item write tools name their batch twin.
  `table_row_update` and `table_cell_set` point to `table_rows_upsert`,
  the page block tools to `page_blocks_apply`, and `app_file_write` and
  `app_file_delete` to `app_source_set`.
- **Docs:** a "Using ChatGPT well" box on the MCP connector help page.

### connect ChatGPT over MCP

- **Docs:** a guide page, docs/guide/07-api/09-connect-chatgpt.md, shows
  how to connect ChatGPT to the brain over MCP: who may add and publish
  it, the sign-in, the frozen tool list and Refresh, and how to
  disconnect. docs/mcp-as-a-login.md says what a company must know.
- **Changed:** the MCP sign-in (OAuth) reads the `resource` value ChatGPT
  sends (RFC 8707). The brain's tokens work only at this box's `/api/mcp`,
  so a token is already bound to one place. A value that names another
  server is shown as a warning on the consent page and logged, and the
  sign-in goes on. A Claude connector with no value works as before.

## v0.400.39

### credential vault v2, Part 1 (secret kinds, one write door)

- **Added:** a vault key can now be a token, a password, an SSH key or a
  login. It can carry a name, a target, sealed extra fields, tags, an
  approval switch and a tailnet flag (migration 0346). Old keys are tokens
  and work as before.
- **Changed:** every write to the vault goes through one gateway (set,
  test, delete and a CSV import), behind one gate that fails closed, with
  one audit row per write. No value appears in any reply, error or log.
  Only a token is ever opened; the other kinds stay sealed until the next
  parts of the plan.
- **Added:** `POST /api/keys/import`, and the MCP tools `api_key_set`,
  `api_key_test`, `api_key_delete` and `api_key_import` beside
  `api_key_refs`. Their value inputs are redacted. Widening a key over MCP
  (its target, tags, approval or tailnet flag) needs the value again.

### the decider sizes its requests to the model

The decider is the model that makes the brain's small choices, such as
which passages fit a question or which context to drop.

- **Changed:** each decision request is sized for the chosen model, not a
  fixed 32k window. A tested model takes the lowest of its profile limits
  and the live catalog's context size. An untested model gets careful
  limits (16 questions, 16,384 tokens). One planner spreads a long list
  evenly over as many requests as the limits need. A request above the
  model's limits is refused and the step is skipped. A reply that stops
  exactly at the token limit counts as a failure, since it was most likely
  cut. Jev's requests are unchanged.

### open dependency alerts closed

- **Security:** the open Dependabot alerts are closed: dompurify 3.4.17,
  ip-address 10.7.5 and @hono/node-server 2.1.5, and in docs-site astro
  7.4.4 and starlight 0.42.8. Minor and patch updates to the latest
  everywhere else. zod 3 and katex 0.16 stay, because firecrawl and
  mermaid still need them.

## v0.400.35: the decider's privacy value and model profiles

The decider is the model that makes the brain's small choices, such as
which passages fit a question or which context to drop.

- **Changed:** privacy is one value: `zdr` (zero data retention, the
  provider keeps nothing) or `no_training`. The old `params.zdr` still
  reads (true is zdr, false is no_training), and the stricter one wins on
  a mismatch. Every call now carries a privacy block. Nothing retries with
  less privacy.
- **Added:** decision profiles for the 28 models of the 2026-10-30 probe.
  The decider pool refuses the 4 models that cannot take its request, at
  save and in `model_pool_set`. `perplexity/pplx-decider-v1.2` joins the
  decider template as the second choice; Jev stays the default. New
  fallback price rows.

## v0.400.34

### Microsoft Foundry as a chat provider

- **Added:** provider `foundry` for Azure AI Foundry and Azure OpenAI
  deployments, on the v1 chat completions API. The model id is the
  deployment name.
- The endpoint is the route's Base URL, else `MANTLE_FOUNDRY_ENDPOINT`
  (https only). `MANTLE_FOUNDRY_API_VERSION` picks v1, preview or the
  dated route. The key lives in the vault (service `foundry`).
  `MANTLE_FOUNDRY_API_KEY` is a box fallback, sent only to the box
  endpoint.
- Errors work as for the other providers: a 429 is tried again after the
  wait the provider asks for, a missing deployment fails over and opens a
  provider alert, and a content filter reads as a refused input. Docs:
  docs/foundry.md.

### the UI sounds save names its login

- **Fixed:** `PUT /api/profile/sounds` now takes `loginId`, the login the
  choice was made as, and refuses a save for any other login (403, code
  `login-mismatch`), as the Desk and the description saves do. A tab left
  on one login no longer writes its sounds to another login after the
  browser switched logins. The client sends it from its next release; an
  older client gets the 403 and keeps its choice in the browser only.

## v0.400.31

### a person's description, for the team and its agents

- **Added:** every login has a description on its person card: who it is
  to the team, a job title, a role or a relationship ("Developer",
  "Project manager", "Jason's wife"), at most 500 characters. A login
  sets its own (`PUT /api/profile/description`); the users area sets
  anyone's (`PATCH /api/users/:id`, listed on `GET /api/users`). It is
  open to every login and agent that may see the card: on `GET
/api/people`, in the messenger directory (whose search now matches it)
  and on one conversation's people. `messenger_directory` and
  `messenger_open` carry it to agents, so one asked to message "the
  developer" can find who that is. Stored as the profile key
  `description`; no migration (`docs/messenger.md`, "People").

### a tool that names a vault key updates again

- **Fixed:** `api_tool_update` reads the key vault through the connectors
  area, as its writes do, so a tool that names a vault key updates again.

## v0.400.28

### the MCP call log (Journal v3 J8, part 1)

- **Added:** the brain keeps one row per MCP tool call: who called, how,
  the workspace, the tool, the arguments with secrets removed (about
  4 KB), ok or the error, the time taken, the item ids and the reply size.
  Never the reply itself. Every call is logged once, over HTTP and stdio,
  for every kind of login.
- Calls by one login less than 30 minutes apart count as one work session.
- The log hides secrets: names run together, passwords in URLs and
  connection strings, header pairs, tokens inside strings and the newer key
  shapes.
- **Added:** `GET /api/mcp-calls` reads a login's own rows only. An Admin
  user reads only their own too: being Admin is managing, not reading.
- A nightly sweep removes rows older than 90 days. No model runs anywhere
  in this. Migration 0345.

### the member checks ask Admin membership (plan v3.2 S8e)

- **Changed:** the last five checks that read the login's role column now
  ask Admin membership, as the session does: a member is a login that is
  not an Admin user. They are the member asset token and the member
  re-check of a stream or frame (`server/web/lib/auth/session.ts`), the
  MCP member caller and the OAuth consent's member target
  (`server/web/lib/mcp-auth.ts`), and who is told login notices
  (`packages/content/src/login-notices.ts`). No decision reads the role
  column any more; it is display only. Every fleet box counts role drift
  0, so no answer changes there. Where a superuser's hand write left the
  role and membership apart, these five now answer as that login's session
  already does: a role=member login inside Admin is no member here, and a
  role=admin login outside Admin is one. No migration.

### the narrow route is always on (plan v3.2 S7c)

- **The switch `MANTLE_NARROW_SYSTEM` is gone.** The system work of an
  Admin area exit runs as the narrow system role on every box, always. A
  `MANTLE_NARROW_SYSTEM` line in a box's `.env` is inert; an operator may
  delete it. **A box that set it to `0` (or `off`, `false`) is on after
  this roll.** The fallback for a narrow refusal is a pin to the image one
  back, with `MANTLE_NARROW_SYSTEM=0` in the same `.env` edit: that image
  still reads it ([docs/update-prod.md](docs/update-prod.md), "The narrow
  system route: on by default (S7b), always on (S7c)").
- **The report-only counts go (migration 0344):** the would-refuse,
  content-write and cascade counts, which only told a write made off the
  narrow route, with their triggers and functions. migrate drops the
  would-refuse triggers table by table before the migration. What the
  narrow role is held to (the one-way rules, the message guard, the login
  and grant holds) refuses it as before. `narrow-denied` and its epoch
  stay; `scripts/arch-scoreboard-box.sh` prints those and the epoch lines
  only. The revert is optional for a pin one back.
- **Unchanged:** the narrow role still reads the content tables. Closing
  those reads is its own step (S7d).

## v0.400.24: a box without calls can roll again

- **Fixed:** a box without calls can roll again. The `livekit` service
  demanded its host and key with a compose guard, and compose checks those
  guards on every command, so any compose command stopped on a box without
  calls. The values now default to empty. The container still refuses an
  empty host or key when it starts.

## v0.400.23

### summaries at publish (Journal v3 J9)

- **Added:** `app_publish`, the publish route, `present_create` and
  `present_update` take an optional `summary`. The brain indexes that
  summary, so a search finds the app or canvas by what it is for.
- Without one, an app publish or a canvas's save after a quiet spell makes
  one summarizer call (for an app: its manifest, schema and the start of
  its source; for a canvas: its text and its picture). It is skipped when
  nothing changed, when the author wrote a summary, outside an assistant's
  workspace, and on a direct MCP call outside Admin. The summary is made in
  the extract job, never during the publish itself.

### MCP tool hints

- **Feature:** every tool on the MCP surface carries the MCP tool
  annotations (`title`, `readOnlyHint`, `destructiveHint`,
  `idempotentHint`, `openWorldHint`), derived from its policy at
  registration (`packages/mcp-core/src/tool-annotations.ts`, one pure
  function over facts each tool's policy declares: `effect`, the new
  `destructive` and `idempotent`, `outside`). `readOnlyHint` is true exactly when the declared policy says
  `read`; `destructiveHint` marks a write that destroys stored data nothing
  keeps (the hard deletes, the shells, a whole-body or file replace with no
  revision); `idempotentHint` a read or a documented upsert, set or mark;
  `openWorldHint` the web tools, the mail and Telegram sends, the peer
  tools, the OpenRouter and Mapbox fetches and every connector tool. A connector tool carries
  hints only once an admin confirmed it reads only. Advisory: the gate
  decides what runs, exactly as before. Why: Claude Desktop offers "Always
  allow" only on a read-only tool, so a Teams user had to approve every
  search (2026-10-28). Docs: [docs/connecting-claude.md](docs/connecting-claude.md),
  "Tool hints: approve the reads once".
- **Upgrade notes:** after the roll, open the connector's tool permissions
  in Claude Desktop (or claude.ai) and set the read tools to Always allow,
  once per connector. The tools/list snapshots moved
  (`packages/mcp-core/src/__snapshots__`): the hints, no tool added or
  removed.

### the documents engine (Gotenberg) beside the browser sidecar

- **Feature:** a second render sidecar, the documents engine
  (`gotenberg/gotenberg:8.39.0`, the `gotenberg` compose service behind the
  new optional service **Documents**, profile `documents`, Settings >
  Services or `scripts/install.sh --documents`). Off by default on every
  shape. The `browser` service stays exactly as it is. The plan: dev-brain
  page f7c67c92 (2026-10-23).
- **Upgrade notes:** nothing to do. The roll writes `GOTENBERG_PASSWORD`
  into `.env` (64 hex, never rotated) and the app containers carry it
  inert until the profile is on; an updater from before this release does
  not know the service, so the Settings row appears one roll after the
  brain that knows it. Memory on the smallest box: about 300 MB resident
  after the first LibreOffice job, up to 0.8 GB during a large page print
  (cap 2 GB); the Services screen warns a box under 6 GB.
- **Config:** `GOTENBERG_URL` and `GOTENBERG_PASSWORD` in the app-env
  anchor (`.env.example`); the probe on the dashboard vitals (`documents`)
  and in Settings > Services (`/health`, `/version`).
- **The documents package** (`packages/documents`, [docs/documents.md](docs/documents.md)):
  every Gotenberg conversion route behind one route table and one client,
  inputs as refs only (file ids, a page or drawing id printed with a render
  cookie, inline html or markdown), outputs landed by the export rules.
  The Mantle-owned fields (`url`, `cookies`, `extraHttpHeaders`,
  `userAgent`, `downloadFrom`, the webhook and raw file fields) are refused
  on every surface. A render cookie the print surface refuses now answers
  403 instead of the login redirect.
- **HTTP API:** `POST /api/v1/documents/<family>/<route>` with
  `{ inputs, options, filename }` and `?return=bytes`, an Admin user's
  session or API key (area `files`), the `documents` rate limit.
- **Agents, MCP and apps:** the tools `pdf_render`, `screenshot_render`,
  `office_to_pdf` and `pdf_tools` in the new `documents` tool group (the
  persona, the pages writer and the ledger get it on upgrade),
  on the MCP server, and callable from an admin-held mini app through
  `host.tools.call` (the authoring guide's "Reports" example). Team apps
  refuse them in v1. `export_node` embeds real drawings in Word exports
  through the engine when the service is on.
- **Pages export:** with the service on, the page and drawing PDF export
  and the Word drawing raster print through the engine (the browser sidecar
  stays the fallback and keeps the SVG re-render). The export takes print
  options as query parameters: `paper`, `landscape`, `margin` (or per
  side), `header`, `footer` and `page_numbers` ([docs/pages.md](docs/pages.md));
  the print surface renders its images eager, so a long page's pictures
  are in before the print.

### faces in Messenger, and one people gate

- **Added:** Messenger chats and the directory show other people's and
  agents' faces: their avatar, and for a person their photo.
  `GET /api/messenger/photo/:loginId` serves a photo only to a login that
  may see that person. The MCP tools leave faces out, since a face tells a
  model nothing. Docs: docs/messenger.md, "Faces".
- **Added:** what a person shares with the team reaches a caller through
  one gate (`packages/content/src/people.ts`). New routes:
  `GET /api/people`, `/api/people/:id`, `/api/people/presence?ids=` and
  `/api/people/:id/photo`. A person card holds the name, the face,
  presence (online or offline for now) and a status.
- **Added:** a group chat can have an icon (one emoji) and a colour.

### a group's info (server)

- **New:** a group in Messages carries `info`: plain text (at most 2000
  characters) that says what the group is for and its rules, written by
  its admins (`POST /api/messenger/conversations` takes it for a group;
  `PATCH /api/messenger/c/:id` sets or clears it, null clears; a member
  who is no admin 403; a direct chat 400 on create and 403 on PATCH), read
  by everyone in the group (`MessengerConversation.info`; not on the list
  row) and by an agent (`messenger_open` answers it inside
  `conversation`; `messenger_create` takes it). A change raises the room's
  `participants` event and writes a system line, as a rename does. The
  brain stores and shows the text and never runs it. Migration 0343 with
  its rollback. `docs/messenger.md` "Group info", "The via chip" (the
  exact words the client shows for a line sent through a credential) and
  "Engineering requests" (the owner's agent reads a group on its rounds).
  Plan page d8954876 section 24, B1; the client half (the chip and the
  info form) follows in mantle-client.

### calls between people (server)

- **New:** voice calls between the people of a brain, from a chat or a group
  in Messages (calls plan P1, brain side; the client ships in mantle-client).
  A call is a LiveKit room named after the conversation. Routes under
  `/api/messenger`: `GET /capabilities`, `POST /c/:id/call` (start or join:
  a one-hour token for the one room plus the ICE override, `{callId, room,
url, token, expiresAt, ice}`), `/call/token`, `/call/leave`, `/call/end`,
  `DELETE /call/participants/:loginId`, `GET /c/:id/calls`, the assistant
  twins `POST /api/assistant/:agentId/call` and `/call/token`, and the
  signed LiveKit webhook `POST /api/livekit/webhook` (401 and no side effect
  on any failure, replay-safe). A call's start, end and cap are system lines
  with `event` (`MessengerMessage.event`), so the live stream carries them.
  The reconciler in the events worker closes a call whose room is gone,
  one past `MANTLE_CALLS_MAX_MINUTES`, and every call when the service is
  off; nothing starts a call but a person's tap. Migration 0342
  (`messenger_calls`, `messenger_call_participants`,
  `messenger_call_webhooks`, `messenger_messages.event`,
  `messenger_conversations.voice_replies`) with its rollback. DTOs in
  `@crossworks/client-types` `dto/calls.ts`. `docs/messenger.md` "Calls".
- **New:** Settings > Services > Calls: the `calls` compose profile runs
  `livekit/livekit-server:v1.13.11` (media on UDP 7882, ICE/TCP 7881,
  TURN/TLS 5349 and TURN/UDP 3478, published; signalling internal, Caddy
  proxies `/livekit/*` in both shapes). Off by default. The config
  `infra/livekit/livekit.yaml` is release-owned (embedded in the image,
  refreshed by the updater like the Caddyfile, filled at container start;
  no credential in the file). `install.sh` writes the key pair and
  `MANTLE_CALLS_HOST`; the updater provisions them on a switch or a roll.
  Env: `MANTLE_LIVEKIT_*`, `MANTLE_CALLS_*`, `MANTLE_VOICE_NOTE_MAX_SECONDS`
  (all in `.env.example`). `infra/livekit/README.md` has the ops notes and
  the per-box port ask.
- **Security:** the Caddy access log redacts `access_token=` on the
  signalling URL like a sign-in `code=` (found by the P0 spike: the release
  logger printed the full JWT). Pinned by `caddy-layout.test.ts`.

### HSTS at the front door

- **Fix:** the release Caddyfile sends `Strict-Transport-Security:
max-age=31536000` on TLS responses from both site blocks (the main site
  and the split owner-UI vhost). On a box whose port 80 is closed at the
  cloud edge a bare hostname tried plain http first and hung there, because
  the request never reached Caddy's http->https redirect; after one HTTPS
  visit the browser now goes straight to HTTPS. Plain-HTTP responses carry
  no header; this host only, no `includeSubDomains`, no `preload`. Pinned by
  `server/web/lib/caddy-layout.test.ts`; `infra/caddy/README.md` says why.

## v0.400.16: the fail-open branches refuse (plan v3.2 S4b)

- **Security:** the six branches that still answered yes, or sent a write
  to the system pool, for code with no system actor bound now refuse
  ([docs/fail-open.md](docs/fail-open.md)). Outside every scope,
  `scopeHoldsAdmin` and `scopeHasArea` answer yes to system work only and
  throw otherwise. A scoped typed write to a table the write role does not
  hold is refused unless its access matrix row names a `scopedSystemWrite`
  reason (a login's write only). An unlisted `asSystem` exit from a turn
  scope and a `systemDb` use there from a file off `SYSTEM_DB_MODULES`
  throw in production, as they did in tests and development. Every fleet
  box counted 0 hits on all six for a full release before this.
- **Migration 0340:** `mantle_login_area` is the area rule alone: on a
  brain with no Admin workspace no login holds an area (it said yes).
  `mantle_tg_moderated_chats` loses its "no Admin workspace: the anchor's
  chats" branch. Every fleet box has an Admin workspace, so no answer
  changes there. Rollback: `packages/db/rollback/0340_s4b_fail_closed.revert.sql`.
- **Removed:** the fail-open counter (its miss rows, the in-process dedupe,
  the test guard and dump, the `failOpenSites` pin). The box script prints
  `fail_open_branches gone` in place of the per-site counts.
- **Tests:** one cell per refusal (`packages/db/src/fail-closed.test.ts`,
  the turn fences with `NODE_ENV=production`), the same on a migrated
  database with 0340 and its rollback (`fail-closed.db.test.ts`), and a
  pin of the files that call the approval queue's and the conversation
  store's system pool helpers (`system-pool-helpers.test.ts`).

## v0.400.14

### a custom order in the tree, the same for everyone

- **Added:** people can drag a folder's items and subfolders into the order
  they work in, such as stages or steps. Everyone sees the same order. An
  item's place in the tree is a key of its own (`data.tree_rank`), apart
  from a task's board order, so a board drag never moves an item in the
  tree.
- `custom` is now every kind's first tree sort. A folder with ranked items
  lists by rank, then by name. A folder with none lists as before.
- **Added:** `POST /api/tree/:kind/place` and the agents' `tree_item_place`
  put an item after another one (null puts it first). `tree_folder_update`
  takes `after` for a folder. Write on a folder lets a person order what it
  holds.

### a canvas can save its own data (DWG phase 7a)

- **Added:** a Present canvas can save and read data with `mantle.data` in
  its frame. Data sits in two buckets: `shared`, one value for everyone
  (writing it needs Write on the canvas), and `mine`, each login's own. A
  person with Write on the canvas can read everyone's `mine` entries. A
  read-only copy is never written.
- Routes: `GET`, `PUT` and `DELETE /api/presents/:id/data`, with the login
  taken from the session only. `present_get` returns the store with the
  user's rights (over MCP too). The size caps count every row of the
  canvas.
- **Docs:** the `canvas_library` topic `data` and the canvas_authoring
  skill's "Saving data" section. Migration 0336.

### the parser service (Tika and the media sidecar go)

- **Feature:** one core container, the parser (`mantle-parser`,
  `server/parser`, [docs/parser.md](docs/parser.md)), reads every
  untrusted file the brain receives: documents, spreadsheets and plans, CAD
  drawings, images for thumbnails and vision, the audio of an uploaded
  video. The web, api and worker processes never open such a file; they ask
  through one client (`packages/files/src/parser-client.ts`) and get typed
  errors. The guarantee is the container: one job at a time with the whole
  memory (`PARSER_MEM_LIMIT` 2g, no swap past it), 1 CPU (`PARSER_CPUS`), a
  read-only root filesystem with a 1g tmpfs scratch space
  (`PARSER_TMP_SIZE`), an internal network with no route out and no DNS
  past the stack. Between jobs the container is the boundary: a job that
  leaves anything behind (a process, a file, an IPC object) gets its
  answer, then the parser exits and Docker restarts it fresh.
- **Removed:** Apache Tika (`mantle_tika`) and the media sidecar
  (`mantle_media`, yt-dlp, ffmpeg), with their settings. anydoc in the
  parser reads what Tika read (.doc, .ppt, .odt, .ods, .odp, .rtf, .epub,
  the legacy sheets).
- **`video_ingest` takes uploads only:** no links. Upload the file, then
  `video_ingest` with its file id.
- **A file the parser fails twice is terminal, across restarts and rolls:**
  the count is kept on the node (`data.parser_failures`, migration 0339),
  and the extractor records `document_unreadable`. Nothing re-drives it.
- **Gaps:** legacy Visio `.vsd` text is no longer read (the extractor asks
  for a `.vsdx` export); pictures inside `.xlsb` workbooks are no longer
  extracted (`.xls` pictures never were).
- **Rolling to it:** see [docs/update-prod.md](docs/update-prod.md),
  "Rolling to the parser service": `PARSER_TOKEN` is written on the second
  roll, and `data/media/` (an operator's `cookies.txt`) is to be removed by
  hand.
- **A hand-edited compose without the parser does not roll to it.** The
  first roll to this release is run by the box's current updater, which
  does not know the parser and would roll such a box on with no parser:
  `scripts/roll.sh` (the operator's checkout, so this release's copy)
  refuses it at step 2f, before the backup and the request, unless the box's
  compose already defines `mantle_parser`; and after any roll to a release
  that ships the parser, a missing `mantle_parser` is a failure (exit 1).
  An update requested any other way on that first roll is not guarded: use
  `roll.sh`. Later rolls are run by this release's updater, which refuses
  such a roll itself (`parser_compose_refusal`) before it refreshes any
  release-owned file or changes any container.
- **`:latest` moves for both images at once:** the release workflow probes
  the server and parser images on both architectures' native runners (the
  parser read-only, as compose runs it; both for pnpm's
  `verify-deps-before-run` being `error`), cuts the release, and only then
  points `:latest` of both at it, in one job, the parser first.
- **`roll.sh` refuses what would fail mid-roll:** for a release with the
  parser, less than 8 GB free on the box's Docker filesystem
  (`ROLL_MIN_FREE_GB`; the parser image is 2.70 GB, the server image
  1.84 GB, and the first roll pulls the server image whole), or a box
  override or `.env` the release's compose does not load (`docker compose
config -q` on the box: an override still naming `tika:` or `media:`);
  and any roll whose server or parser image is not in the registry yet.
  After the roll it asks the parser's `/healthz` from inside `mantle_web`
  (`PARSER UNREACHABLE`, exit 1).
- **`--remove-orphans`** on every documented and scripted `compose up`
  (`install.sh`, `scripts/install.sh`, `scripts/up.sh`, the update
  command in docs/update-prod.md), so a removed service (Tika, the media
  sidecar) does not keep running after a hand update.
- **A person waiting goes first:** a chat attachment or a thumbnail asks
  the parser for the head of its queue (`X-Parser-Priority: interactive`)
  and is answered `busy` after at most 10 s ("try again in a moment"),
  never waited out behind background extracts. No second slot. Only a chat
  attachment also skips its process's client cap: a gallery of thumbnails
  takes its turn under it. The client never gives up before the parser's
  worst legitimate time for the job (one rule, `parser-wire.ts`).
- **A job leaves nothing behind for the next one:** a reader's child
  program (Python, ffprobe, ffmpeg) runs in its job's process group, so the
  job's kill takes it; a job's temp files, home and caches live in its own
  directory and neither tsx nor Node keeps a cache. After every job the
  parser checks the container is as clean as a fresh one (no process of
  the job, nothing in `/tmp` but the empty job root, nothing in `/dev/shm`
  or `/dev/mqueue`, no System V IPC object); if not, it answers, then
  exits and Docker restarts it (docs/parser.md, "Between jobs"). A slow
  body or an unread answer gives the slot back after 60 s, and a slot held
  past every deadline turns `/healthz` to 503 so autoheal restarts it.
- **A fixed cap is terminal at once:** a `too_large` from the body, a zip
  part, the cells, the pixels or the answer is final the first time; a full
  scratch space still gets its one retry.
- **The native PDF read that found nothing is kept on the node**
  (`data.native_pdf.empty_sha256`), so a retry or a redrive after a restart
  does not pay for it again.
- **Images refuse to start on stale dependencies:**
  `pnpm_config_verify_deps_before_run=error` in the image, so pnpm never
  installs at container start; `pnpm arch:check` fails when the
  Dockerfile's manifest list and the workspace differ.

### the Desk follows the login

- **Feature:** the login's Desk (where each widget and desk icon sits, the
  kind widgets' counts, desk icons on or off, the clock face) is kept on its
  own profile row and has its own route. `GET /api/profile/home-desk`
  answers `{ homeDesk, version }` (null and 0 until a save; 0 too for a desk
  saved before the version). It used to live in one browser's storage; like
  nav favourites, the Desk now follows the login to another browser, machine
  or the desktop app. The brain checks the shape and the size only (a v1
  desk, at most 400 items and 32 KB counted in UTF-8 bytes); the client owns
  what a widget is, so a new widget needs no brain release.
- **A save is compare-and-set:**
  `PUT /api/profile/home-desk { homeDesk, version }` lands (200,
  `{ homeDesk, version: version + 1 }`) only while
  the stored version equals the one sent, else it is a 409 with the stored
  `{ homeDesk, version }` (another device saved since). One conditional
  update of the login's row (`saveHomeDeskIfVersion`, the version stored
  beside the desk as `homeDeskVersion`), so of two saves sent with the same
  version exactly one lands. `savePreferenceIfRev` (no caller since the
  apps moved to the tree) is gone, so this is the one compare-and-set write
  of the preferences column. `homeDesk` and `homeDeskVersion` are written
  through it only: a preference patch naming either is refused. The save reads the stored
  version as GET projects it: one that is unset or not a whole number from
  0 counts as 0, so a desk saved before the version takes a save sent with
  version 0.
- **A save names its login:** the PUT body carries `loginId` (the shell's
  `loginId`, `HomeDeskPutBody`); a save naming any other login, or none, is
  a 403 `{ error, code: "login-mismatch" }` and nothing is written. A
  browser holding several logins can switch the one in use from another
  tab; the desk on screen still belongs to the first and is never saved
  over the second's. A 403, not a 401: the client stops saving, and
  nobody is signed out.
- **The shell does not carry the desk:** `homeDesk` is gone from
  `GET /api/shell` and the `Shell` DTO, so the shell's periodic reads no longer
  race the Desk's saves. `HomeDesk`, `HomeDeskItem`, `HomeDeskState` and
  `HomeDeskPutBody` are in `@mantle/client-types` (dto/home-desk).
- **A save is kept as sent or refused whole:** the write check
  (`validateHomeDeskWrite`) is a 400 when the projection would change the
  desk (an item or a count dropped, the list cut at the cap, an id or a key
  that is not printable ASCII, a setting of the wrong type), so garbage
  never saves as an empty desk and a NUL or a lone surrogate is a 400, not
  a 500. A missing or bad `version` is a 400 too. The read side
  (`projectHomeDesk`) stays loose: a stored desk is never lost to the
  stricter rule. The body is read up to 64 KB (413 past it).
- **Every login keeps its own desk:** both methods are any-login rows
  (`open: 'any'`, `anyLoginCaller`), so a member reads and saves its desk
  as an Admin user does. Both run in the login's scope, where the profile
  rules (`mantle_profile_writable` on write) hold it to the login's own row;
  an API key, a peer and a share link never reach it.
- **Internal:** the route joins the route rows (GET and HEAD with a caller:
  785 of 845), the A4 guard sweep (its HEAD cells, and the connector
  options route's, sit under "rows added since main" in the head-logins
  file: main never had them, so each names, `like=`, the main answer of a
  sibling row that takes the same gate path), the A10 body sweep (its 400
  names the version: `desk-version`; the member's valid body names another
  login: `desk-login`) and the any-login rows with no limit
  (`UNLIMITED_NON_OWNER_ROWS`, docs/request-plumbing.md); the A6b exit
  sweep drops the shell's named `homeDesk` change. The route database test
  (`home-desk-route.db.test.ts`) covers the version conflict, two saves at
  once with the same version (exactly one lands), a desk saved before the
  version or with a bad one, a save naming another login, the own row
  only, API keys 401, and the 400 and 413 paths.

### Messenger V1 Phase 1

- **Feature (plan decision 2026-10-27):** the messenger's core store, API
  and MCP tools (docs/messenger.md). Direct chats and groups between the
  logins of one brain (migration 0335), each message a seq taken under the
  conversation's row lock, row security keyed by the participant row (no
  Admin exception; a left participant reads up to its leave), the routes
  under `/api/messenger` with per-login limits, the SSE stream
  `/api/messenger/stream` on the member stream's guards, the unread badge
  with the assistant threads, and the MCP tools `messenger_list`,
  `messenger_open`, `messenger_send`, `messenger_create`, `messenger_wait`,
  `messenger_mark_read` and `messenger_directory`. A message records the
  credential it came through, and `messenger_wait` skips the caller's own,
  so two Claude clients on one login can wait for each other. No agent in a
  group, no attachment bytes and no phone push yet: those are Phases 3 to 5. An Admin user's OAuth MCP connection now carries its client id.
- **Fix round 2 (two outside reviews):** one per-login budget in the store
  (60 sends, 120 other writes a minute), so an MCP client and the routes
  share it; migration 0336: the workspace role reads no conversation tail
  and no participant cursor or mute (its own rows through
  `mantle_messenger_mine`, the tail capped at its leave), a leaver sees only
  the people who were there when it left; a history delete moves every
  cursor up and raises a `history` event; a clear raises `self` and `read`;
  the fan-out map is right after an add or a remove with no stream open;
  `after_seq` and `messenger_wait` page without loss (`hasMore`); the
  messenger stream takes slots apart from the member stream's.

### the Desk label

- **Change:** the menu's landing entry is **Desk**, not **Home**
  (`packages/share-ui` nav-items), and the docs, the help page and the
  contract comments call the built-in landing page the Desk.

## v0.400.13

### workspace delegation

- **Feature (owner decision 2026-10-26):** the assistant of a workspace
  other than Admin, the shipped Team responder included, delegates to
  Draftsman (`diagrammer`), Presenter (`presenter`) and Appsmith
  (`appsmith`), and to no other agent. One list, `WORKSPACE_DELEGATE_SLUGS`
  (packages/tools invoke-agent-guards.ts, re-exported and pinned by the
  system manifest), enforced in one gateway: `checkDelegationAllowed`
  reads the turn from its own scope and surface (`delegationTurnOf`: a
  scope without Admin, or a surface that is not the owner's, is a
  workspace turn) and refuses a slug off the list, whatever the
  assistant's `delegate_to` names (an assistant copied from the persona
  names every specialist), and a workspace turn that answers no user. The
  runtime invoker asks the same check again before the child starts, the
  turn assembly (`turnDelegates`) shows the model the same list (the
  `invoke_agent` enum, the roster, the decider's hint), and a child's own
  delegates are cut to it too, so Appsmith's hand-off to the Toolsmith is
  refused in a workspace turn. The child runs in the turn's scope and on
  its team surface: the user's rights in that one workspace, its creates
  landing by the home rule, no owner identity, Journal or persona notes,
  the owner's mail and Journal tools dropped unless the private-reads
  switch is on, its Admin-only groups dropped. Its trace says
  `workspace_delegation`, `surface: team` and the user's login. Only the
  web workspace chat delegates; a workspace run and a workspace's
  Telegram chat do not yet (their turns settle no member ledger slot).
- **Security (fix round 1):** a workspace turn's child gets no tool that
  spends on the owner's keys (the spending narrower's own predicate,
  `policySpendsOwnerKey`), none that reaches outside the brain
  (`outside.egress`) and no item delete (`workspaceChildDrop`); a call to
  one is refused as off its allowlist. Three bounds, pinned:
  `WORKSPACE_TURN_MAX_DELEGATIONS` 2 per turn,
  `WORKSPACE_CHILD_MAX_ITERATIONS` 20 for the child's loop, and
  `WORKSPACE_DELEGATION_TOKEN_FLOOR` 200,000 tokens of the daily budget
  left (the ledger read at the turn's start, `memberTokensLeft`, carried on
  the team surface's `tokensLeft`). `checkDelegationAllowed` takes the turn
  as a required argument and the assembly reads `delegationTurnOf(surface)`,
  the one definition of a workspace turn. A specialist's reset or adopt
  (`wireDelegation`) no longer reaches a workspace assistant, so an owner's
  removal of a delegate sticks there too. The app tools run on a workspace
  Telegram turn as on its web chat when the owner grants `apps` (they spend
  nothing on the owner's keys).
- **Feature:** the app tools (`app_*`, the 23 owner-only ones) run on a
  user's workspace turn too (`loginTurns`: a team surface naming the
  login its turn scope answers, `facts.loginTurn` in the gate), with that
  user's rights, as on its MCP connection; an app made there is at team
  rules with the user as its author (`actingLoginId`). No other
  owner-only tool changes.
- **Cost:** a delegated child's model tokens now count on the turn that
  started it (`startTrace`'s `onClose` hands `delegated` tokens; never
  written to the turn's own row), so a member's delegation spends from its
  daily token budget. The child keeps its own iteration and tool caps and
  the depth cap; nothing new runs on its own.
- **Grants:** the boot reconcile gives the `delegation` group and the
  three delegates to every enabled workspace assistant and the Team
  responder held by a workspace, ONCE per agent
  (`reconcileWorkspaceDelegation`, the anchor's
  `workspaceDelegationGranted`), so an owner's later removal sticks; the
  delegate_to merge is one jsonb union that keeps every entry. A fresh
  install's Team responder ships with both; its prompt names the hand-off
  (an unedited earlier default is upgraded) and its own tools stay
  read-only.
- **Tests:** `ws-delegation.db.test.ts` (the real member turn through the
  child's loop, actor and edit checks on), `workspace-delegation.db.test.ts`
  (the grant), unit tests of the gateway. Re-recorded: the dispatch parity
  hashes of the 23 app tools, and the A8 surface cells' team-turn
  `app_delete` narrowing (now the oracle's answer).

### untouched specialist prompts follow the product

- **Change:** a specialist whose prompt is still, byte for byte, an
  earlier shipped default moves to the current default on upgrade
  (Draftsman, Appsmith, Pages, Ledger, Remy, Researcher, Curator,
  Toolsmith, Coder and the team responder; every earlier default from
  git history, the pre-manifest seed scripts included, is listed in the
  agent's `retiredPromptSha256`). Disabled agents move too. An edited
  prompt and the persona's are never touched. The write goes through
  the Studio's prose versioning, so the old text stays a version and one
  revert in Studio brings it back. A revert in Studio sticks: once a
  prompt's history holds any Studio save (an edit or a revert, even back
  to an old default's exact text), later upgrades leave that prompt
  alone. From now on this also holds for the team responder, whose
  reverted prompt was moved forward again on every release (a brain where
  that already happened stays on the current default). Only a Studio
  save counts as an owner edit. One agent that fails to move is
  logged and skipped; the others still move. The team responder also
  gains its missing Phase 6 member-chat default (v0.232.295 to v0.239.94).
  `server/web/scripts/retired-prompt-hashes.ts` prints every specialist's
  earlier defaults from git history, to check or extend the lists.

## v0.400.11

### Present is a workspace content kind

- **Feature:** every enabled workspace assistant (the team responder
  aside) reads and writes Present canvases where its user may, as it does
  pages and tables: the persona holds `present` beside `present-read`
  (the whole group, where pages and tables give it a lighter slice), and
  the boot reconcile grants both groups to the assistant of every
  workspace (also one copied before Present) ONCE per agent: the anchor's
  `contentKindGroupsGranted` records what each agent id was granted, so
  an owner who removes a group later keeps it removed, an assistant made
  later gets them at the next upgrade, and a group added to the list
  later reaches each assistant once. Never an Admin-only group, never a
  manifest agent with its own entry (`reconcileAssistantContentKinds`,
  `ASSISTANT_CONTENT_KIND_GROUPS`); the persona union leaves these two to
  that step. Every reconcile group grant is now one SQL array union
  (`addAgentGroups`), so a Studio edit between the read and the write is
  never lost. Deleting a canvas stays the deliberate `present-admin`
  group, on no assistant, as `page-admin` is; `circuits` (it spends)
  stays with the specialists. The routing skill lets the assistant make a
  small change to a canvas itself; a new one still goes to Presenter when
  it is there. No migration: the grants and the record are data.
- **Fix:** `present_export` with no `parent_path` saves where every
  export goes (`saveExport`, export-home.ts: Auto-filed / Exports when
  the caller may change it, else the top of Files and the create home)
  and the reply names the file and `landedIn`. It made a fixed
  `files.diagrams` of its own before, which a member's first export put in
  that member's private workspace, failing every later default export. A
  taken name takes the next free one; `overwrite: true` writes over this
  canvas's earlier export of that name wherever it is (the file id and
  every embed stay). The tool's schema and description changed, so the
  MCP tool-list snapshots moved.
- **Security (tests):** a Moderator of a workspace makes a canvas in it
  and edits one it holds, a Write grant edits (`edits` and `source`), a
  read grant does not, nobody makes one in a workspace they do not
  moderate (named: refused, nothing made; unnamed: their own private
  workspace, and MCP says where), a Moderator of another workspace edits
  and restores nothing outside the turn's workspace, `present_list` shows
  no canvas the turn may not read, a turn with no user makes nothing, and
  a user's own canvas is theirs to edit and answers another member as a
  random uuid does: through the assistant turn, the routes and MCP
  (`present-ws-rights.db.test.ts`); `present_create` joins the turn home
  cases.
- **Fix:** the chat trail names a canvas save like a page save.

### a member's Apps and Present screens are trees

- **Fix:** apps and Present canvases join the reader tree kinds
  (`READER_TREE_KINDS`, named explicitly, not by the registry's `library`
  flag), so a member's `GET /api/shell` names `apps` and `present` in
  `treeKinds` and the client shows their folder trees instead of a flat
  list. The trees read the rows the login's row rule reads (the same as
  `GET /api/apps` and `GET /api/presents`), drafts included, and the
  folders on the way to them; an item of a workspace the member is not in,
  or one homed in Admin, stays absent. No route opens anything new: every
  `/api/tree/:kind` route already answered a member on these kinds.
- **Internal:** a member's Apps read no longer runs the pre-tree layout
  move (`backfill:app-nav`), the brain's own housekeeping: it waits for an
  Admin user's read. The w6a sweep reads `GET /api/tree/apps` as a member
  and pins its writes (the kind root and its own app marks).

### the A8 matrix covers the routes

- **Security (tests):** every write route that names its item now runs A8
  route cells (`server/web/server/a8-route-cells.matrix.test.ts`, in
  `pnpm test:matrix`): the outsider, a read grant's member, a Write grant's
  member, the home's Moderator and an Admin user (and, on a route open to
  Admin users only, one with Write and no Moderator seat), on each placement
  of the item, through the full HTTP pipeline, with the checks in warn and
  in on. A hidden item answers as a random uuid does (status, body, content
  type, cache control). Each route's declared need is checked against the
  guide action its cells ask; the grant add, remove and Write switch run
  cells by theirs. In warn the 13 routes whose edit is the database's check
  alone make the edit and log it (`docs/edit-check.md`). A route that
  takes a higher right too (a move, an app's description or code restore)
  runs that request as its own cells. The grants panel's "Change here" and
  restore run cells on a grant the item takes from its folder. Eight routes
  run their refused cells only or declare none with an item in their path,
  each with why (`a8Exempt` 104 to 112, reviewed by the final audit).
- **Internal:** the app snapshot writes declare edit, the right their
  handlers ask. A route declares the lowest right its handler accepts. The
  item pre-check's no-op path (`itemWriteGate`, `routeItemTarget`,
  `RouteRow.item`) is gone; no answer changes.
- **Internal:** the 113 route declarations that said "not decided yet" each
  name their item (`{ param, need }`, the right the handler asks) or say
  why none (`itemNonePlaceholders` 113 to 0); the declaration states intent
  only, so no item pre-check comes back and no answer changes. The
  validator refuses the placeholder, and a none declaration on a workspace
  kind's item route must name its param.

### the scoped writes that stay on the system pool, named

- **Security:** the access matrix names the tables whose scoped typed
  write (a login's insert, update or delete in a write scope; never an
  assistant's, a link's or a contact's) may stay on the system pool though the write
  role holds no right on it, each with its reason (`scopedSystemWrite`).
  It is the list the later fail-closed step reads before it refuses every
  other such write. One table: `item_marks` (a login's own pins and opens;
  the node is read in the caller's scope first). A named table's write is
  no longer counted as a fail-open hit; no answer changes.
- **Fix:** an assistant's and an AI worker's use counters (last used, use
  count) are written as infrastructure on the system handle (the narrow
  route in a scope) instead of as the caller's own scoped write, so
  `invoke_agent` and the decider no longer count fail-open hits. The narrow
  role may now write an AI worker's two counters, so the bump does not fail
  silently there. No migration: the grants are applied at every migrate.
- **Fix:** `api_tool_update` (connectors area) writes the tool row, its
  group and its External access through the area's own system door, after
  the area is asked again. Nothing widens: a login without the connectors
  area is still refused, and nothing is written.
- **Fix:** the approval queue (`pending_tool_calls`) and the conversation
  store (`assistant_messages`) are written as infrastructure on the system
  handle (the narrow route in a scope) instead of as the caller's own
  scoped write: every park of a call is one helper, and a call is claimed,
  put back and settled with who may decide it in the statement, as before.
  A turn row names its login whenever a login is bound, so a member's turn
  can never land in the owner's thread, and a row naming another login is
  refused. A cancelled turn's stamp keeps the full system route (its
  settled row is one the narrow role never rewrites). No answer changes.
- **Fix:** a named table covers a login's own write only: an assistant's,
  a link's or a contact's scoped write to it is still counted.
- **Ops:** a fail-open hit on a write names its table in the check
  (`fail-open:typed-write:public.x`), and a busy table no longer hides a
  new one; the box counts read the site from the check, so an older
  image's rows still count.
- **Tests:** the test setup now fails a test whose scoped typed write goes
  to the system pool on a table that names no reason; none is left to
  decide, so a new one shows before the fail-closed step. New pin
  `scopedSystemWriteTables` (1).

- **Narrower, pinned:** a turn row written with a login actor bound and no
  login id now lands in that login's own thread (it used to be stamped into
  the owner's), and a row naming another login is refused
  (`w7c-chat.db.test.ts`). No production caller hits either.

### one login shape, the login bridge dropped (plan v3.2 S8d)

- **Security:** a request's login resolves to one shape: the brain, the
  login and whether it is an Admin user now (membership of the live Admin
  workspace). The `admin`/`member` kind union and its legacy readers are
  gone (`loginCaller`, `chatLoginCaller`, `publicLoginCaller`,
  `ownerCallerWithLogin`, `legacyLogin`, `AnyLogin`); handlers read
  `anyLoginCaller()`, `chatCaller()` and `publicLoginItself()`, and a shown
  role is `sessionRole(login)`. No route or tool answers differently: the
  guard sweep's recorded files are unchanged byte for byte.
- **Migration 0334:** drops `mantle_bridge_login`, unused since 0330's
  image (it deleted nothing on a box whose Admin seats all have role
  admin). Its revert puts 0330's body back (`docs/update-prod.md`, "Going
  up to 0334"). `mantle_role_drift()` stays as the box count.

## v0.400.5

### the trace's guesses checked by an image model

- **Feature:** `circuit_verify(circuit, register?, kinds?, max_questions?,
dry_run?, recheck?)` checks the guesses `circuit_trace` marks: each
  inferred join, end only near equipment, guessed sheet link and valve type
  read from a block name becomes a yes/no question on a close-up crop of
  the drawing, keyed by DWG handles and coordinates (never pixels; a link
  also by the sheet it was guessed to continue on). Answers are yes, no or
  unsure with a reason and the model that gave them; an answer that does
  not parse, or a reply cut off at its token cap, is unsure and says why.
  The owner's default vision worker answers (an OpenRouter model: the crops
  go in one request), its model recorded per answer. `dry_run` lists the
  questions without spending. Capped per call at 40 questions, 80 crops,
  16 images per request and 8 requests, each cap said when hit; guesses
  already answered at the drawing's revision are skipped (`recheck` asks
  again), so the next call reaches the rest. Spends the owner's vision key,
  only on an explicit call: never a recipe step or a run item. `dry_run`
  writes nothing (its store check makes no crop folder).
- **Note:** `circuit_verify` joins the existing `circuits` tool group, so
  every agent that holds the group can call it; grants are unchanged. The
  shipped agents that hold `circuits` are the Draftsman (`diagrammer`) and
  the Presenter (`presenter`). Each call that is not a dry run spends the
  owner's vision key (the default vision worker) and writes Checks rows and
  crop files; take `circuits` off an agent in Agent Studio if it should
  trace without that.
- **Feature:** nothing is spent on what cannot be kept. Before the first
  vision request every sheet is asked whether its answers can be filed (the
  caller may edit the drawing's table, the table is writable and has no
  draft open, the caller may create files in Auto-filed > Drawing checks)
  and whether its table still matches the drawing: a DWG/DXF table now
  records the sha256 of the bytes it was built from (at import and on each
  `dwg-reindex`), and a file replaced in place, or a table imported before
  this release, is refused with the `pnpm maintain dwg-reindex --file=<id>
--again --apply` that fixes it; `circuit_trace` says that sheet's geometry
  is the older revision. A call where no sheet can be checked is refused.
- **Feature:** the media sidecar's `POST /dwg/crop` crops one sheet for a
  batch of point and path items in one call: zoomed so the smallest text
  in the window reads at about 14 px (long edge at most 2000 px), a path
  as overlapping crops so no joint sits only on an edge, the trace drawn
  over it (main red, branch blue, deadleg orange), green rings on the
  spots asked about, and a sheet overview. At most 48 crops and 150 s per
  call; what is cut is named. The brain rounds the spec, simplifies join
  paths (joints kept) and caps the overlay to what the sidecar takes,
  saying how much of it was left off.
- **Feature:** every answer is kept with its evidence in a **Checks** tab
  of the drawing's own table (key, question, answer, reason, trust, model,
  date, revision, file, crop ids, seal); the crops are image files under
  Auto-filed > Drawing checks, stored by name only (no vision pass, no
  summary) and linked to the drawing and its table. The write and its
  commit are pinned to the draft revision the call made, so a user's draft
  is never published or thrown away, and the commit never starts a model
  pass. When a user writes into that draft before the commit, the sealed
  rows wait in it and publish with it: the crops are kept and the result
  says the rows are pending. `dwg-reindex` keeps the tab, and an image-check commit is not an
  edit to it.
- **Feature:** a new trust level between guess and certain. `circuit_trace`
  reads the Checks tab: a guess the image confirmed is marked CHECKED BY
  IMAGE on the drawing (a valve type in its line's note) and in the
  result's `checks`, never certain; one it contradicted stays a GUESS and
  says the image said no (a line with several joins counts the noes); a
  guessed link's check shows on both of its ends; unsure stays a GUESS.
  Only rows circuit_verify wrote count: each carries an HMAC seal over the
  table, key, circuit, question, answer, reason, model, revision, time
  and crop ids, under a key derived from the master key, and a row typed
  or changed by hand is kept, never applied, and said. During a master key
  rotation rows are sealed under `MANTLE_MASTER_KEY_NEXT` and either key is
  accepted; rows sealed only under a key since rotated out stop applying
  (circuit_verify asks those again). Known limit: a table editor who
  deletes a newer sealed row brings the older sealed answer of the same
  guess back. Checks of an older revision, or of a question that reads
  differently now, are kept, not applied. A sheet whose source file the
  caller cannot read is said to have an unchecked revision, never current,
  and circuit_verify does not ask about it.
- **Fix:** a several-image vision request has its own 240 s budget
  (`PROVIDER_TIMEOUTS.visionImages`) and caps the model's reasoning tokens
  so the answer has room; a timeout is said, and the spend ledger records
  the attempt with no tokens and no cost, marked `timed_out` on its step
  (the provider may still bill it).
- **Fix:** a `pid` line of no length that carries a line number, and
  several lines between the same two pieces of equipment, no longer throw
  in the layout; only a layout that failed is retried with one ranking
  edge per pair, so every drawing that drew before draws byte for byte as
  it did. At the page cap a marker moved onto an unrelated line reads `CUT
AT PAGE CAP` instead of counting that line's children.

### a traced circuit as a linked drawing set

- **Feature:** the `pid` template takes a drawing set, a `title` and
  `pages` of `{ id, title, data }`, each page ordinary `pid` data, with the set's
  `profile`, `legendNames`, `legend` and `showTitle` as defaults. Inside a
  set an off-page connector takes `link` and `focus` (the page it continues
  on and the element to show there), and a line takes a `more` marker
  (`+7 DEADLEGS`). Every link is checked and printed as a page reference
  (`SEE PAGE 3: <title>`).
- **Feature:** the canvas shows a set one page at a time with page buttons
  (one row that scrolls sideways), Back and Overview; a link jumps to its page and outlines its element; the
  arrow keys step through the pages (`present_render` `slide: n` shows page
  n). A link only switches the canvas's own page: nothing is loaded and the
  window is never navigated.
- **Feature:** the export of a set (`window.diagram.exportSvg()`,
  `present_export`) is every page stacked under a `PAGE n OF m` header, links
  printed as page references; `exportPageSvg()` gives one page. Single
  drawings draw byte for byte as before (the pin is unchanged), and the set
  has its own pin.
- **Feature:** `circuit_trace` returns its `pid` as a set: an overview (the
  main line, branches and equipment within 20 lines; a line's deadlegs all
  or none, a marker counting what it leaves) and a page per sheet, named
  after the sheet. The 20-line cap is a split rule now, not a cut: a sheet
  over budget keeps what fits and moves a line's other deadlegs, or a busy
  branch, to a detail page that draws the line again; separate pieces go to
  parts; a line with more than six valves goes on through a `CONTINUES`
  pair. Sheet connectors link to the neighbour sheet's page. Every chain is
  owned by one page; GUESS marks stay on every page that draws them (each
  page's description names only its own), and a guessed link gets no page
  link. A set holds 40 pages: past that, every page stays within the
  template's limits and the chains on no page are counted per sheet in
  `limits`. A circuit that fits one page is one plain drawing, not a set.
  Save it with `present_create` as one canvas.
- **Fix:** every detail page is reached by a `+N` marker on the page that
  draws its line, and its `SEE` connectors name that page; at the cap a
  line cut from its page goes to its own detail page, or the detail page
  says the line is drawn only there. A description keeps its GUESS note
  whole. `present_render` `slide: n` waits for a set to mount, and its
  report names the page shown.
- **Fix:** traced `pid` data that passes the check draws: a bypass from tee to tee
  on one line no longer puts both tees on one point, and a connector
  reached through a tee is never placed on the tee (both threw before). A
  set page whose layout still fails draws as an error panel naming the page,
  reported in the result's `failed` list and its warnings, and the other
  pages draw; `circuit_trace`'s `pid_check` lays every page out, so such a
  page is a check error with its path. At the page cap a detail page
  already made stays linked from the drawing.
- **Performance:** `circuit_trace` on a sheet of thousands of runs or
  deadlegs is near linear (8000 runs: 13 s to 0.15 s; a branchy sheet of
  23,000 chains: 60 s to 2.5 s); output unchanged.

## v0.400.2

### a DWG down to the bones

- **Feature:** a DWG or DXF keeps its pipe geometry. The media sidecar's one
  `/dwg/render` pass (same upload, same ezdxf parse) now also returns every
  LINE, polyline vertex pair and ARC by its end points, every INSERT with its
  box, a network of nodes snapped from the segment ends, and, on drawings
  with `Circuit <name>` layers, one row per circuit. The registry workbook
  gains four tabs after the existing ones: Segments, Nodes, Inserts and
  Circuits. Layers, Texts, Blocks and Counts are unchanged.
- **Feature:** the network rules. Ends within a tolerance of 2e-4 of the
  drawing's extent diagonal are one node (about 0.2 mm on an A1 sheet drawn
  1:1); an end on another segment's interior splits it into a tee; lines
  that only cross are not joined; a small block (a valve, a reducer) touched
  by two pipe ends joins them. A node is an end, joint, tee or block, and
  connected segments share a run number.
- **Feature:** circuits from the Circuitizer layer convention. `Circuit X`
  is the main path, `-DL`, `-Bnn-DL` and `-Dnn` are its deadlegs, `-IPn` is
  an injection point with its own row. Each row has segment count, length,
  deadleg segments, runs, tees, ends and what each end meets, and the
  line-number blocks that name the circuit or sit near it. A drawing without
  such layers gets no Circuits tab. The digest lists one line per circuit.
- **Docs:** the table description says what each new tab holds and what it
  does not (curves are chords, SPLINE and ELLIPSE are left out, one drawing
  only), and says TRUNCATED for a tab cut by its budget.
- **Fix (round-1 audit, sidecar):** a line drawn twice counts once on its
  circuit; a line-number block that names a circuit is listed on that one
  only; a DONUT tee dot or other small closed polyline is a symbol, not two
  tees; a broken-line crossing is not a join; sheets tiled in one model space
  keep their own tolerances; `-DLn` and `-Bnn` stay on their circuit,
  `-IPn-DL` keeps its Parent, and a layer needs a circuit-name shape
  ("Circuit Breakers" is not one); a work and time budget and a finite-number
  guard turn a heavy or hostile drawing into `geometry_error` with the
  registry and the render kept.
- **Build:** the media image ships `dwg_bones.py` next to `app.py`; CI runs
  the sidecar's Python tests (synthetic DXF files, no client drawings).
- Existing DWG tables gain the new tabs through `pnpm maintain dwg-reindex`
  (below), in place.

### trace a circuit across the drawings; rebuild old DWG tables

- **Feature:** `circuit_trace(circuit, register?)`, a read-only tool in a new
  `circuits` tool group (granted to the Draftsman and the Presenter, and on
  the MCP surface). It finds every DWG/DXF auto-import table the CALLER may
  read whose layers carry `Circuit <name>` (with the phase 1 suffix rules),
  reads that circuit's rows from Segments, Nodes, Inserts, Blocks, Texts and
  Circuits, and returns per sheet the runs as ordered chains, tees, ends and
  what each end meets (a block, another circuit's layer, nothing), deadleg
  runs, valves on the path, line numbers with their DWG handles and
  equipment tags near the ends; links between sheets (a continuation label
  naming the other sheet, else the same line number or the only open ends,
  each marked `guessed`); a ready `pid` template input drawn from the real
  geometry (trunk, tees, branches, deadlegs, off-page connectors; a guessed
  link's connector says GUESS) with the template's own check of it; and,
  given `register` (line numbers, sheets, deadlegs from a site register
  tool), every difference both ways. Honest limits in `limits` (a capped
  tab, a sheet that is not uploaded, a table from before the bones tabs),
  guesses in `guesses`.
- **Rights:** the tool reads through the caller's own scope: the table list
  is a `nodes` query under row level security, each workbook opens through
  `tableSqlSurface` (the table_sql path), and a table the scope does not read
  is never opened.
- **Skills:** the Draftsman's `diagram_design` and the Presenter's
  `canvas_authoring` skills start a circuit drawn from uploaded P&IDs at
  `circuit_trace`, fill `register` from a site register tool when one
  exists, and keep every guessed link labelled; the persona's routing line
  sends such a request to the Draftsman.
- **Maintenance:** `pnpm maintain dwg-reindex --file=<id>[,<id>] |
--folder=<id> [--apply] [--limit=n] [--keep-edits] [--resummarize]`
  rebuilds the auto-import workbook of DWG/DXF files in place: the same
  table node keeps its id, grants, placement, title and tags; only the tabs
  and the description are rebuilt from a fresh sidecar pass (the import's
  own builder, `cadRegistryWorkbook`). Manual only: no cron, no trigger, a
  scope is required, dry run by default, at most 50 tables a run (default
  10). The summary is kept (`commitTable`'s new `keepSummary`: the vector
  and profile again, no model pass) unless `--resummarize`. A table edited
  after its import is refused unless `--keep-edits` (a snapshot of the
  edited version first); a table with an unsaved draft is always refused.
  It never deletes a file or a table.

### P&ID tees and branches

- **Feature:** the `pid` diagram template draws a line that leaves another
  line mid-run. `tees[]` declares a junction on a parent line (`id`, `on`,
  optional `near: 'from' | 'to'`); a line may start or end at a tee. A
  branch ends at equipment, a connector, another tee (a bypass), an
  instrument (the bubble sits at the branch end), or nowhere: `end: 'open'`
  is a stub, `end: 'cap'` a capped end, `deadleg: true` a dead leg (a cap
  and a DL tag; the site profile's `symbols.deadleg: 'dashed'` dashes it
  too). `toward` picks the way a stub leaves. A deadleg and three stubs on a
  real sheet had to be left out before ("template has no tee yet").
- **Layout:** a tee is a grid point on its parent's routed pipe, picked after
  the parent and its valves are placed (clear of valves, corners, crossings
  and other tees), so the junction dot cannot leave the line; a self-check
  warns if it ever did. Branches are routed after their parents on the same
  grid, with equipment, labels and valves blocked, square to the parent. A
  connector reached only through a tee is placed beside it.
- **Errors:** a branch that names a missing tee, a tee on a missing line
  (with a "did you mean"), a tee on its own branch, `end` with `to`,
  `toward` on a routed line, a port on a tee, and an instrument that is both
  `on` something and a branch end each name the fix.
- **Unchanged:** data with no tees takes none of the new path. Every sample
  and the all-parts test sheet draw byte for byte as before, plain and
  themed, and a test pins their hashes. The `diagram_guide` pid contract,
  the package README and the Draftsman and Presenter skills describe the
  new fields.

## v0.400.0

### mini apps import the canvas libraries

- **Feature:** a mini app may import `echarts`, `d3`, `three` (with
  `three/addons/controls/OrbitControls.js`), `konva`, `katex`,
  `motion/react` and `@mantle/diagram-templates/browser` (the `flow` and
  `pid` templates, drawn from data). They are the same pinned files a Present
  canvas loads from `/canvas-runtime/`, named in the app import map and never
  bundled into an app; `motion/react` is built into the app runtime on the
  one shared React. Exact names only; `reveal.js` and `alpinejs` stay out
  (a deck is a canvas; Alpine fights React for the DOM and needs
  `unsafe-eval`). The app import check knows each library's exports, so
  `import echarts from 'echarts'` fails the build with the fix.
- **Feature:** `canvas_library(name, for: 'app')` returns an app guide per
  library: the import, the React pattern (mount in an effect, clean up,
  resize, theme tokens) and a complete App.tsx, which a browser test builds
  and runs in the app frame. Appsmith holds it (in the `apps` group) and the
  `diagram` group; the `app_authoring` skill and the app guide say to call it
  first.
- **Security:** the app frame CSP adds the brain's own `/canvas-runtime/` to
  `script-src` and nothing else: no new origin, no `unsafe-eval`,
  `connect-src` stays `'none'`. A browser test pins that an app with a
  library loaded still cannot fetch, eval or load from another origin.
- **Feature:** the diagram templates draw in a mini app's theme:
  `render(template, data, measurer, { theme: 'tokens' })` adds one scoped
  stylesheet that maps every house colour to the app's tokens (card,
  foreground, muted foreground, primary, the chart ramp), so a flow or a
  P&ID follows light, dark and a live switch. Without the option the output
  is byte for byte what it was, so Present canvases, `diagram_render` and
  `present_export` look as before.
- **Build:** server/web `generate` builds the canvas runtime before the app
  runtime, which reads its manifest.

### the computed-import check reads the app's own source

- **Security hardening:** the check that refuses a computed `import()` or
  `require()` before a mini app is built read esbuild's transform output
  with a regular expression. A string that held a double quote could hide a
  call from it, and the transform also folds constants and drops dead code
  (`if (false) require(…)`) that the bundler still expands. The backstops
  refused those builds and nothing leaked, but the first check missed them.
  It now parses each app file as written (`@babel/parser`, pinned, with
  TypeScript and JSX) and reads every `import()` and `require()` call, also
  behind a cast or in dead code, so quotes, regular expressions, comments
  and templates cannot hide one. A file it cannot parse is refused with the
  parser's message. It also ends a false alarm: an app whose text or regular
  expressions only mention `require(` builds again. A build message is
  trusted as the app's own only when it is located in the app's `app:`
  namespace, and one that names a path outside the app gets a generic text.

### Drift in full colour on public pages, subtle in the app

- **Change:** the saved Drift background now has two looks, picked by one
  `surface` argument to `driftOptionsFromSpec` (`@mantle/share-ui/drift`).
  The /s share reader (and, in the client, the sign-in and invite screens)
  paint the spec's full colour with no legibility floor; inside the app,
  and in every mini-app frame, the floor holds as before (muted text at AA
  on every colour painted). With a background saved, the /s reader puts
  its content on an opaque sheet with the gradient as a frame round it,
  and the footer line on its own pill, so no text sits on full colour.

### a mini app's computed import cannot read the server's disk

- **Security fix:** an `import()` or `require()` with a computed path (a
  template string or a joined string) made esbuild read the matching files
  from the disk itself, past the import gate, so a file outside the app
  could land in the bundle, or be quoted in the build error when it did not
  parse. Such a call is now refused before the build. As a backstop, a build
  that read any file outside the app and `lucide-react` is refused, and a
  build message about a file that is not the app's own carries no text or
  path of it. A quoted `import('./Chart')` and text that only mentions
  `require(` build as before.

### diagram guides become tools; a P&ID type

- **Feature:** two read-only tools in a new `diagram` tool group,
  granted to the Draftsman and on the MCP surface. `diagram_types` lists
  every diagram type with one line on when to use it (plus the semantic
  patterns and import notations); `diagram_guide(type)` returns that type's
  drawing guide with the shared rules it needs (Mantle's medium rules, the
  style guide, the layout budget, the core SVG primitives, the output
  sizes). Both read the guide files baked into the image, so nothing has to
  be enabled or indexed first. Before this, the guides were the opt-in
  `diagram-guides` docs collection, which most brains never enabled, and
  the Draftsman searched for guides that were not there.
- **Feature:** Mantle's own diagram types live in
  `docs/diagram-guides/mantle/`, out of reach of an upstream refresh. The
  first is `pid`: a P&ID and process-schematic guide (ISA-5.1 bubbles and
  tag letters, valve, pump, vessel and exchanger symbols, line types,
  service colours, line numbers, circuits, sheet continuation, its own
  budget). It is a first draft for review by a process engineer.
- **Feature:** site profiles. Every site draws differently, so a brain
  may keep its own conventions for a type in
  `files/diagrams/profiles/<type>.md` (for a P&ID, `pid.md`: symbol
  variants, service colours, line-number format, circuit naming, title
  block). `diagram_guide` appends the profile after the base guide, where
  it wins, and says plainly when the brain has none. The Draftsman adds to
  it when the owner corrects a convention. Profiles are the owner's data
  and never enter the repo.
- **Change:** the vendored guides are refreshed to diagram-design v2.6.119
  (upstream commit 7a12007): 42 guides changed, 7 new types
  (architecture delta, axonometric plan, exploded, heatmap, polar, service
  blueprint, waterfall), plus `layout-budget.md`, `primitives-core.md` and
  `import-excalidraw.md`. The `diagram_design` skill is rewritten around the
  two tools.
- **Change:** a fresh brain no longer gets the `diagram-guides` docs
  collection row. An existing row stays as it is (harmless; switch it off
  at /docs if it was on).

## v0.300.139: a DWG keeps each block's attribute tags together

- **Fix:** the DWG/DXF indexer stored each block attribute as its own text
  row and dropped the tag name, so a line-number block's `LINENO` and
  `CIRCUIT` became two unrelated labels and the line-to-circuit link was
  lost. The registry workbook now has a **Blocks** tab: one row per block
  that carries attributes, one column per tag, with its layer, handle and
  X/Y. The text digest lists the same blocks as one line each
  (`LineNumber: LINENO=…, CIRCUIT=…`), so search finds the pair. Texts is
  unchanged. Needs the new `mantle-media` image. An indexed drawing keeps
  its old table on a re-index (the import never replaces a table it made),
  so to get the Blocks tab, delete the drawing's auto-imported table, then
  index the file again. The digest gains the block lines on any re-index.

## v0.300.120: the Files tree rail opens in milliseconds on a large brain

- **Fix:** the Files tree rail (and the `folder_list` tool's whole tree)
  counted each folder's subfolders and files with two queries per folder,
  so an owner with about 2,000 folders waited many seconds. Every folder is
  now counted in one grouped query, for the rail and for one folder's list
  alike, whatever the number of folders. The answers do not change: the same
  folders, counts and order, and nothing a reader cannot read is counted.

## v0.300.118: folders above what a login reads show as structure

- A login that reads an item now sees its folder and every folder above it
  in the trees (notes, pages, files and the other kinds), in the crumbs and
  in the Files folder list, by name only: no look, no description, no
  other item in it, and no write of any kind on it without the right on the
  folder (every write still answers 404). Migration 0311 adds one read
  function (`mantle_folder_trail`) for a login's own session; an API key, a
  linked brain, a public link and an assistant see the folders they read,
  as before. The Files folder list now carries each folder's caps
  (`mayEdit`, `mayManage`).
- **Fix:** a content edit of a file a login may change, in a folder it
  cannot read, answered 400 "parent folder not found". It saves now; a new
  file in such a folder is still refused.

## v0.300.83: the tools' item pre-checks go (A5 step 6b, part 1)

- **Deploy note:** roll this release only on a box whose actor check and
  edit check are both `on` (`scripts/arch-scoreboard-box.sh <alias>`). Its
  migrate raises a box below on with no recorded lowering to on.
- **The checks' floor (migration 0301):** lowering a check needs a reason
  (`select mantle_set_edit_check('warn', 50, 'why');`); without one the
  setter refuses and changes nothing. A lowering is logged (the Postgres
  log, `mantle_check_lowered()`, a `[db] SECURITY:` line in every process,
  the integrity row `check_floor`). After a restore the stack's migrate
  sets both checks on. docs/update-prod.md, "The checks' floor".
- 72 of the 101 tool item pre-checks go: the database refuses the same
  writes itself with both checks on (docs/actors.md, "Pre-check
  deletion"). A tool refused for an item it reads and may not change now
  says "You cannot change this item in your workspaces." (the id and the
  hint go). A call that needs approval and names an item the asking scope
  may not change queues now, and its approval fails where it was asked,
  writing nothing. 29 tool entries and the 27 HTTP ones stay, each named
  with its reason.

## v0.300.81: A7, the switch-over code goes

- **Deploy note:** a brain that is not on workspaces does not start: the
  web process logs the reason ("clients present", or a failed switch) and
  exits. Every box of the fleet is on workspaces since W9. A box that is
  not is switched by hand (docs/workspaces.md, "Operator notes"), then
  started again.
- **Deploy note:** `MANTLE_ADMIN_READS=system` (the W6a and W7a rollback
  switch) is gone; a value left in `.env` is not read. Remove it.
- Migration 0295 drops `mantle_workspace_kind`; the rules that called it
  keep their answers (the old kind list written in). The three `nodes`
  level CHECKs are made again NOT VALID, with no scan of `nodes` under its
  lock.
- A fresh install whose first owner's workspaces switch fails is not
  served: the signup answers 503 (`reason: 'not-switched'`, the account is
  made) and the web process stops, so its restart switches the brain again
  at boot (and refuses to serve while that fails). The terminal wizard
  stops with the reason.
- A pending call queued under the rollback switch runs, when approved, in
  the scope it was asked in, never on the system pool.
- **Fix:** an API key limited to some areas (no Search) listed pages, notes
  and tables with a 500 on a brain on workspaces: the email attachment rule
  read `email_accounts` in the key's scope. Migration 0296 reads the mail
  account branches through a definer (`mantle_mail_branch_holds`); the
  Files key guard's folder check uses it too. In a scope it answers only
  for a path at or under an item the scope reads (NULL, refused, for any
  other).
- **Fix:** over MCP an API key or a linked brain could change the content
  of an item others read when the workspace holding it was not one of the
  key's login's workspaces (the check read only the key's own workspaces).
  Migration 0297 answers "do others read this item" through a definer
  (`mantle_item_others_read`); such a change is refused again. In a scope
  it answers only for an item the scope reads (NULL, refused, for any
  other).
- **The 410 stubs are gone** (132 retired route files and the PUT of
  `/api/app-nav`): their paths answer a signed-in caller 404 (`PUT
/api/app-nav` 405), and no credential the gate's 401 as before.
  `GET /api/apps/:id` with an id that is not a uuid is a 404, where it was
  a 500. Count a box's stub hits first: `scripts/arch-scoreboard-box.sh`.

## v0.300.77: provider errors say what to fix, and only for a provider (A10 lows)

- A member, the model and an MCP client hear a provider's sentence only on
  evidence of a provider failure; our own errors in work that called a
  provider no longer read as the provider's (a `TypeError` was "The brain
  cannot reach the provider."). A status that is no model provider's says
  `A service the brain called answered with an error. (HTTP n)`; a body
  that did not parse, `An answer could not be read: it is not valid JSON.`
- A request the provider refused says why, never the body: too long, refused
  under a content policy, or invalid arguments (only when the body points at
  an argument and not at the request's own shape, in dot or bracket
  notation (`tools.0`, `tools[0].function.parameters`, `messages.[1]`,
  `function_declarations[0]`); any other 400 or 422 says
  `The model provider refused the request.`, and so does a member's thread
  for a failed team turn); a 2xx with no usable result says so without
  "HTTP 200". Every changed answer:
  `packages/std/src/provider-answers.changes.json`;
  [docs/provider-http.md](docs/provider-http.md#behaviour-changes).
- AssemblyAI's transcript error (`video_ingest`), the decision endpoint's
  error and a Hugging Face 2xx that is no image no longer pass the
  provider's words to a member or the model.
- Catch helpers `publicErrorText` / `errorDetail` in `@mantle/std`; a tool
  that catches a provider failure and replies its `errorMessage` now hands
  on the sentence on every masked surface. The owner's trace keeps the
  detail (`error_detail`, a masked owner turn's too), never a refused key's
  body: a 401 or 403 names provider and status only, a copied adapter
  message included, and any other detail has its key looking literals
  masked (the providers' prefixes including ElevenLabs `sk_` and GitHub
  `gh?_`, `Bearer` and Deepgram's `Token`, a value named `authorization`,
  a bare key of 32 or more hex or mixed letters and digits, and the
  URL-encoded `Bearer%20...`).
- A model provider key's credential change (`POST /api/keys`, `PATCH
/api/keys/:id`, `POST /api/keys/:id/rotate`) asks the open provider
  alerts to probe now, so a fixed key clears its alert and resumes the
  extract queue without waiting. Narrower than the Admin **Try again**:
  nothing is sent when no shown or paused alert is open (a blip is not
  counted, so a key save never re-drives a dead-letter backlog), and a key
  that is no model provider's (a Telegram token, a connector's secret)
  sends nothing. No model call here; bounded
  by the agent's circuit.

## v0.300.74: approvals, second lows round

- **Deploy note:** a call queued before the first approvals lows round
  (v0.300.65) carries no MCP connection on its stamp, so its approval runs
  without it, as before that round (no Write switch, no keys rule, no
  connection ids in the app data log). Nothing to migrate: approve or reject
  what waits, or let it expire.
- An approved call asked on a peer's connection that named no login names
  none either, so it opens no link as the asker its row got from its session.
- A stamped call asked on an MCP connection by a way in the server does not
  know is refused at approval instead of run without its connection.
- An approved call that runs on the approval's surface (an elevated call)
  keeps its asking connection's rule of spending nothing on the owner's
  provider keys.
- The app data log of an approved call names its key, peer or OAuth client;
  an approved `app_data_write` says the approval ran with Write off.

## v0.300.70: boot smoke; every package is an ES module

- **A10 lows (HTTP answers).** An [id] that is not a uuid on the event,
  journal, contact, heartbeat, table and formula routes (and their
  `/api/v1` aliases) is a 404 `{ "error": "not found" }` from the route
  loader's params schema (`routeParams`), where it was the opaque 500. A
  heartbeat's `earliestAt` must be an ISO date-time (Z or an offset); a
  Files move, copy or new file into a path that is no folder path, and an
  agent or AI worker naming a key id or TTS worker that is not there, are
  the caller's 400; a losing OpenAPI connector create is a 409. The 429 of
  the OAuth server, the remote MCP and the API key gate keeps
  `error: "rate_limited"` (the text moves to `message`). A ceiling under
  1 MB is said in KB in the 413. Every change is named in
  `docs/request-plumbing.md` ("The lows of part 2 and #8").

- **`pnpm boot:smoke`** starts every server process the way the image does
  (each compose service's own command, web through the image CMD, plus the
  stdio MCP server) up to the point where its imports link, then exits; no
  database, no network, measured 22 to 27 s on a Mac (expect 40 to 60 s on
  CI). It runs in `pnpm verify`, build-check and the release guard
  before images are built. v0.300.64 crash-looped every server process at
  start on an import error with every other gate green; on that tree the
  smoke fails 7 of 13 services with the same error. It loads entries, every
  web route and the entries' own lazy imports, not the `await import()`
  sites a request or job reaches later (parsers, native modules); the
  `"type": "module"` test below is the guard for workspace packages. Entries
  honour the internal `MANTLE_BOOT_SMOKE=import-only` switch, that exact
  value only, so a stray `=1` on a box is ignored.
- `@mantle/content-core` and `@mantle/share-ui` declare `"type": "module"`
  (published as `@crossworks/content-core` and `@crossworks/share-ui`): tsx
  now loads them as ES modules, like every other package. No source change;
  the share runtime bundle differs only in esbuild's interop flag on the
  React imports, which changes nothing at run time (React is not marked
  `__esModule`). A test now requires the field in every `packages/*` and
  `server/*` package.
- `scripts/roll.sh`: a web that never becomes healthy ends the roll with a
  loud banner and the last 20 lines of the `mantle_web` log, every line, with
  secret values masked (URL credentials, Authorization and Cookie values,
  bearer tokens, the value after a key, token, secret or password name).
  Still no automatic rollback.

## v0.300.66: kind and role list lints read the code (A10 lows)

- **Re-mark `search` on a linked Mantle brain, maybe.** A10 #12 put the
  Mantle MCP `search` tool's `type` enum in registry order (the same 17
  values). A brain that has another Mantle brain as a connector read the
  new order as a schema change on its next Sync and voided a read-only mark
  on that brain's `search`. From this version a Sync compares an enum as a
  set, so a brain running it keeps its mark; a brain on an older version
  that already synced against a newer one needs `search` marked read-only
  again.
- The kind list and role list lints read the syntax tree: a union, an
  object keyed by kinds, a comparison chain on any subject, a switch's
  shared cases and a SQL `in` list count now, each reported where it is
  written, and the rules find the registry wherever ESLint runs from (a
  missing one is an error, not a pass). The rate limit lint reads every
  `server/web` file, not only route files.
- `kindsWhere` lists are frozen. No behaviour change otherwise: the refold
  report's per-kind counters list their kinds in registry order.

## v0.300.64: Anthropic workspace id on a key; direct models show their context window

- An Anthropic API key can carry an optional **Anthropic workspace id**
  (migration 0292, `api_keys.anthropic_workspace_id`). When set, every
  Anthropic call made with that key sends `anthropic-workspace-id`: chat,
  streaming, vision, the model lists. One place builds the headers
  (`anthropicHeaders`, [docs/provider-http.md](docs/provider-http.md#anthropic-workspace-id)).
  Without it nothing changes. The id is ASCII letters, digits, `_` and `-`
  (app check and table check alike; anything else is a 400).
- Key lookups (`getApiKeyById`, `getApiKey`, `resolveProviderKey`) return a
  credential, `ProviderCredential` `{ apiKey, anthropicWorkspaceId? }`, not
  the bare plaintext; chat and vision options extend it and every
  `discoverModels` takes it. Two rows holding the same key value with
  different workspace ids each send their own.
- Anthropic's 400 for a key not scoped to a workspace is classified
  `workspace` and reads "This Anthropic key is not tied to a workspace. Add
  or check the workspace id on the key, or use a key made inside an
  Anthropic workspace."
- `GET /api/keys` lists `anthropicWorkspaceId` per key and
  `features.anthropicWorkspaceId: true`; `POST /api/keys` takes an optional
  `anthropicWorkspaceId`; `PATCH /api/keys/:id` sets or clears it. Additive.
- A direct provider's model list (`/api/models?provider=`) fills each
  model's `contextTokens`: Anthropic's own `max_input_tokens`, else the
  OpenRouter catalog's window for the model's OpenRouter id (vendor prefix
  plus id normalization, no table of models). The dashboard's context bars
  use the same helper (`contextWindowFor`) over the same cached model list,
  so the agent form and the dashboard show one number.

## v0.300.55: direct providers list their models in the picker

- A model provider's key is looked up through one helper
  (`resolveProviderKey` in `@mantle/api-keys`): the pinned key, else the key
  labelled default, else the oldest key of that service. A key added on
  /settings/keys under its own label now lists its models in the agent
  form, and chat backup routes, embedding routes, the decider and the speech
  fallback find it.
- A pinned key that is deleted or no longer opens now falls back to the
  oldest key of that service, not only to the key labelled default.
- Onboarding, the manifest seeder, the model combos and the embedding backup
  suggestion pin the same key an unpinned lookup would use.

## v0.300.48: provider HTTP deadlines, retries and errors (A10 #10)

- One timeout table (`PROVIDER_TIMEOUTS`, `NET_TIMEOUTS` in `@mantle/std`),
  one retry helper, one Retry-After reader, one provider error and one local
  model probe; the behaviour changes are listed in
  [docs/provider-http.md](docs/provider-http.md#behaviour-changes).
- **Contract break (minor), `@crossworks/voice-client`:** the
  `adapters/retry` subpath is gone (`withChatRetry`, `ChatHttpError`,
  `classifyChatError`, `parseRetryAfterMs`, `isEmptyJsonBodyError`,
  `DEFAULT_MAX_RETRIES`), and `adapters/registry` no longer exports
  `getChatAdapter` (it is `registeredChatAdapter` now, without the retry
  wrapper). The retry moved onto `@mantle/std`, which this zero-dependency
  package cannot import, so no shim is kept. Jackdaw imports none of them;
  a server-side caller takes `getChatAdapter` from `@mantle/voice` and the
  retry names from its `adapters/retry` (or `@mantle/std`). The
  `contractVersion` of `/api/version` does not move: it versions the HTTP
  wire, not a package's exports; the package version carries this break.

## v0.300.23: Team is a normal workspace; only Admin users tick Moderator

- Owner decision 2026-10-13 (reverses plan Q1): the only built-in workspace
  with rules of its own is Admin. Migration 0286 clears the Team
  workspace's built-in mark on every brain (its name, items, homes, grants,
  users and Moderator ticks stay; it keeps the icon it showed). Team now
  renames, archives (refused while an item has its home there) and takes a
  look like any workspace; only "Admin" stays a reserved name.
- A new login (an invite, **Add login**) joins no Team: a member login gets
  its private workspace when it needs one, an admin login joins Admin as a
  Moderator. A new brain has no Team workspace.
- Only an Admin user (the users area) ticks or clears Moderator, and adds a
  user with the tick: anyone else gets 403 `admin_only` (one check,
  `mayPromote`). The maker of a workspace is still its Moderator. Jackdaw
  shows the tick off, with the reason, to everyone else.
- Nothing looks Team up any more: a member's chat with no assistant named,
  and the key-made notice, go to the assistant of the login's oldest
  workspace beyond Admin that has one; the old member home route answers
  the login's oldest shared workspace; an app run with no holder beyond
  Admin reads nothing; a connector call with no login needs a workspace
  beyond Admin to hold it; the author warnings ask the app's own holders.
- Removing a Moderator from a workspace is Admin only too, through the same
  check (owner answer Q2): no remove-and-re-add bypass of the tick. A plain
  user is removed by a Moderator as before, and anyone may still leave.
  Jackdaw dims another Moderator's Remove for a Moderator who is not an
  Admin user.
- "Shared" has one meaning: a workspace that is neither Admin, nor private,
  nor a Former user one (`mantle_ws_any_shared`), and a holder is any live
  workspace beyond Admin, a private one included (`mantle_ws_any_holder`),
  both on one class of a workspace (`mantle_ws_class`). The app list's MCP
  reach asks the holder rule: right for an Admin user again, also for an
  app held by a workspace they are not in or by a member's private one.
- `pnpm -C server/web ws:team-check` (read only, numbers only) and
  `ws:clear-member-ticks --workspace <id|former-team> [--apply]` for the
  roll: count first, then an Admin user clears the member ticks.
- Roll notes and what to tell users: [update-prod.md](docs/update-prod.md),
  "Team is a normal workspace".

## v0.300.14: a reserved connection that dies no longer crashes the process

- A reserved Postgres connection that the server ended (killed, a restart,
  a dropped network) was handed back to the pool, and the next statement on
  it threw "Cannot read properties of null (reading 'write')" from
  postgres.js outside every promise: an uncaught exception, in a server a
  crash (it failed the v0.300.13 release guard). Every reserve in
  packages/db now goes through one lease (`packages/db/src/reserved.ts`):
  a connection that died is never handed back and takes no more
  statements, and one ended on purpose (the actor's failed RESET) is never
  handed back either. Callers: the actor's write outside a transaction,
  the turn-scoped query, the concurrent index build.
- postgres.js 3.4.9 is patched (`patches/postgres@3.4.9.patch`): a
  reservation the connection's close ended is not handed back, takes no
  statement, and its queued statements are rejected on close; a
  transaction (`begin`, so drizzle's `db.transaction`) whose connection
  closed sends nothing more. Before, a transaction killed mid-statement
  wrote its ROLLBACK to the null socket (the same crash, and that pool
  slot then timed out on every connect), and a write or a turn-scoped
  query whose connection died while a statement waited behind a described
  one never settled (closeDb, or the request, waited forever).
- The same patch clears a closed connection's leftovers: the statement
  that died and its FATAL (the reconnect's first statement on that slot
  failed with a stale "terminating connection due to administrator
  command", which a Postgres restart, as v0.300.14's does, puts on every
  pooled connection that was busy), and a write buffered when the socket
  closed (every later reconnect of that slot timed out until the process
  restarted).

## v0.300.13: Postgres max_connections 450

- The canonical compose raises Postgres `max_connections` from 200 to 450.
  The worst case of the code (every pool of every process at its max) is
  339 on the full shape, 299 with MANTLE_RUNS off and 175 on a core; the
  write role of A2b2 adds 20. The roll recreates `mantle_pg` once (a few
  seconds of errors, no data change). See docs/update-prod.md and
  docs/deploy.md §0a. `docker-compose.dev.yml` gets the same value: the dev
  Postgres takes it when the dev stack is recreated (`pnpm infra:up`).
- `packages/db/src/connection-ceiling.test.ts` sums every pool per box shape
  from the code and the compose files and fails above 90% of
  `max_connections`, or when a pool call appears that it does not count.

## v0.300.0: workspaces W8 (levels, client logins and frozen tables out)

- A helper agent (a specialist such as the replay agent) asked for by a
  login that is not an Admin user now refuses, on a brain on workspaces:
  it fails closed with `AgentWorkspaceError` instead of reading at the
  agent's old level. A responder or assistant in no workspace refuses a
  call that names no login (a heartbeat, a run); specialists and workers
  keep doing system work. See docs/workspaces.md, "Assistants and chats".
- The retired `client-responder` agent is disabled by migration 0273 (kept,
  not deleted). The boot reconcile gives the persona's tool groups only to
  the Admin workspace's assistants on a brain on workspaces.

## v0.239.53: team apps hardening (access matrix Part 2)

- An admin sees and stops members' apps: Team admin > Member apps lists the
  team-shared and submitted ones (never a private draft), with their
  activity, Unshare, and Delete (confirmed: the app moves to the brain and
  waits in the brain's trash, with its code and data, so an admin restores
  it for 30 days). A member's app runs only while its author is an
  active member: disabling, demoting or deleting the author stops it.
- Accept moves the app's activity rows to the brain app, so its Activity
  tab shows what members did with it.
- A member login connects an MCP client with OAuth: the bearer to cookie
  upgrade (`POST /api/auth/sso`) serves a member too, so the consent page,
  a top-level navigation that carries cookies only, sees the member instead
  of bouncing to sign-in. A client is still refused there.
- The MCP consent page names the host the code goes back to, not only the
  client's self-chosen name. A member's bearer to cookie upgrade is audited
  (`auth.sso`). A password change keeps a web client's 7-day cookie at 7
  days instead of re-minting a year.
- A client's MCP never reaches a public app, even in a client-shared folder
  (the browser's rule).
- Sharing a member's app with the team is the member's own click in the app:
  `my_app_share` is gone from MCP; `my_app_unshare` makes an app private.
- An in-brain agent that turns a connector tool on, or clears its
  confirmation, below admin waits for the owner in Pending; so does an agent
  lowering a whole connector's level (`access_set`).
- A connector tool's read-only mark covers its description and input schema
  (`v2:` signature); a sync voids it when the remote tool changes or returns,
  a returning tool stays off below admin, and a change of sign-in (header,
  scheme, OAuth app or scope, another account) voids the connector's marks.
  An OAuth reconnect as the same account keeps them (the account is a hash
  of the token's issuer and subject); one that names no account keeps them
  and asks the admin to re-check.
- Smaller: an audit row for member app changes over OAuth, token and peer
  connections; the sidebar says whether MCP access reaches anyone
  (`mcpReach`); the connector docs no longer say a public connector reaches
  clients; tests for the effective app level and the embed rule.

## v0.239.49

### team apps Phase 3, members build apps

A team member builds mini apps like Pages (plan page b6dd688e, section A).

- `my_app_*` tools on a member's own MCP: create, write files, build,
  publish, schema, tools, snapshots, errors, share, submit, recall. Reads
  always; changes with the Write switch. Never a client's.
- The app lives in the member's personal space: private, then shared with
  the team (every member runs and writes it), then submitted (frozen) for
  an admin to accept into the brain at admin or team level, or return.
- The author ceiling (migration 0235, `apps.author_level`): a member's app
  runs its tools at team rules at most, an admin's run included, unless an
  admin accepts it with its tools reviewed.
- Member routes: `GET /api/member/my-apps`, `POST .../:id/share`,
  `.../submit`, `.../recall`, `GET .../:id/history`. The member run routes
  (frame, db and tool brokers) run a member's own or team-shared app, keyed
  to the author's space.
- Admin routes: `GET /api/team-admin/app-submissions`, `GET .../:id` (the
  published source), `POST .../:id/accept { level, trustTools }`,
  `POST .../:id/return { note }`.
- The space purge never deletes a member's app.
- M3 audit: Accept is pinned to the reviewed version and a hash of its
  source, manifest and build (409 `changed` otherwise, or with a draft
  pending). A copy keeps the source's author ceiling, an import starts at
  team, a member-era undelete or code restore comes back at team; only
  `PATCH /api/apps/:id { trustTools }` lifts it. A member's change holds
  the app's state row, so it never races a Submit or an Accept. The list
  pill and the run lookup share one read-only rule. The roll's connector
  check runs only on the roll that crosses into connectors by level.
- Rows only below admin (access matrix M1): a member's, client's or
  contact's write through an app changes rows, never the schema. CREATE
  TABLE / CREATE INDEX IF NOT EXISTS on an object that already exists is a
  no-op success; anything else (a new table, ALTER, DROP, PRAGMA,
  transactions) is refused with an error the app can catch. **Apps must
  declare their schema (`app_db_schema_set`); remove run-time CREATE TABLE
  IF NOT EXISTS.** `scripts/roll.sh` counts the live apps that would still
  break (numbers only) and stops unless `--ack-app-ddl`; `--app-ddl-ids`
  lists those below admin.
- A member's app change runs on its lock's own database connection, one at
  a time per login (a burst waits, then answers busy). A restore of member
  code lowers the ceiling before the code goes live. Migration 0236:
  `apps.author_ceiling_seen` keeps the trust switch on a trusted app.
- Every app list carries `dataAccess` ('read' or 'read_write') for the R
  and R/W pill, and the sidebar carries `mcpAccess`.

### team apps Phase 2, connectors by level

An MCP connector's level now decides who may use its tools, as the level on
an item does (plan page b6dd688e, section C).

- Apps below admin: a member's run reaches a connector at team, client or
  public level, a client app one at client level, a contact link one at
  public level. This replaces External access for connector tools; single
  http tools keep External access.
- The admin's confirm on a connector tool is its read-only mark: marked =
  read, unmarked = write. Apps may write through an unmarked tool (Jason's
  decision); the member, client and contact brokers log every write call
  with its input (2 KB).
- Members' and clients' own MCP lists the connector tools at their level;
  write tools only with the Write switch. Every call is in the audit log.
  The member Settings > MCP lists the connectors open to them.
- The connector list carries its level.
- `pnpm -C server/web connector-levels`: a read-only count, before a roll,
  of the apps that lose or gain a connector tool and the connectors below
  admin (ids and numbers only). Nothing raises a level by itself.
- An undo snapshot whose row fails to commit no longer leaves its file.
- Contacts read only (Jason): a public run (contact link, public agent)
  only calls connector tools marked read-only.
- `dispatchMcp` holds the connector level and the public read-only rule on
  every non-owner call, whatever group listed the tool.
- A changed or moved connector voids the mark (refused below the owner
  until marked again); a connector moved while below admin disables its
  unmarked tools, and new remote tools arrive disabled there.
- `scripts/roll.sh` stops a roll that would open connector write tools
  (numbers only) unless `--ack-connector-writes`.
- Admin texts (api_tool_update, app_tools_set, app warnings) say that
  unmarking makes a connector tool a write, never closes it.

## v0.239.47: team apps Phase 1, MCP on app data

Members and clients reach the data of mini apps from their own MCP client
(plan page b6dd688e). Migration 0234.

- New per-app switch **MCP access** (`apps.mcp_access`, off by default),
  set only by an admin with `PATCH /api/apps/:id { mcpAccess }`.
- New login MCP tools `app_data_list`, `app_data_schema`, `app_data_query`
  and `app_data_write`. They replace `app_db_list` / `app_db_query` on a
  member's or client's MCP. Reach and the read or write rule are the
  browser's; the login's Write switch adds `app_data_write`.
- Rows only: a data-only engine authorizer in the SQL child refuses every
  schema change on an MCP write.
- The first MCP write to an app in an hour takes a `pre_mcp_write` snapshot
  first; no snapshot, no write. Every MCP call lands an access log row;
  a write keeps its SQL and the rows it changed.
- `pre_mcp_write` snapshots are pruned on their own line: the newest 24 per
  app within `APP_SNAPSHOT_MCP_MAX_MB` (default 512), so they never push out
  the other automatic snapshots.
- A peer bound to a member or client now acts under that login's switches:
  the login's MCP switch off refuses the peer, and it writes only while the
  login's Write is on too.
- New API key area `app_data`.
- Members get their own view of Settings > MCP: `GET /api/member/mcp` and
  `DELETE /api/member/mcp/clients/:id` (their own grants only).

## v0.239.45: Apache Tika 4

The document helper moves from `apache/tika:3.3.1.0` to `apache/tika:4.1.0-1`
(Java 17+, process-isolated parsing). The roll needs nothing by hand: the
compose file carries the new image and an inline JSON config.

- Text comes from `PUT /tika/text` (and `/tika/html` for the legacy `.xls`
  conversion). Tika 4 ignores `Accept`, and its bare `/tika` returns
  Markdown. Against a Tika 3 server the client asks again the 3.x way, so a
  box whose Tika container has not rolled keeps parsing.
- Tika 4 parses in a fixed pool of forked JVMs. The config sets one fork with
  a 1 GB heap, a 60 s parse timeout (the 4.x default is one hour) and only the
  endpoints Mantle calls. A document that arrives while the fork is busy gets
  a 429, which the client now waits out instead of indexing nothing.
- `/unpack/all` has a new ZIP layout (numbered entries with metadata
  sidecars, plus the container itself). Embedded images from legacy formats
  read both layouts.
- The container cap rises from 1.5 GB to 2 GB. Measured: idle about 250 MB
  (3.x about 230 MB), peak about 1.2 GB on a 43 MB HTML file (3.x about
  0.5 GB). The image is 190 MB compressed (3.x 178 MB).
- PowerPoint text is now read in-process (`parsePptx`, parse route `pptx`).
  Tika 4 orders slides by relationship id as a string, so any deck past nine
  slides came back shuffled (4.0.0, 4.1.0 and the 4.2.0 snapshot alike).
  Tika stays the fallback for a deck the reader cannot open.

## v0.239.36: the fresh-install look

A FRESH install now wears the Jackdaw colour theme, Lorelei avatars and the
Neat background (switched on, seed 55361, tone auto, speed 2). One source,
`FRESH_APPEARANCE` in client-types (zero dependencies, so the brain and the
clients read the same object): a new profile row stores it, the brain's
read fills it in for a row that never set a value, `/api/appearance` serves
it before the first account exists, and share-ui's client fallbacks
(`resolveAppearanceAttrs`, `DEFAULT_AVATAR_STYLE`) use it.

An EXISTING brain keeps the look it shows today. Migration
`keep_existing_look` writes the old effective values into every existing
profile row that has none of its own: `colorTheme` `clean-slate`,
`avatarStyle` `thumbs`, `neatBackground` `''` (off). Absent, JSON null and
(theme and style only) blank values are filled; a present value is never
touched. A fresh install has no profile rows when migrations run, so it is
untouched. A stored theme the registry no longer knows still paints the
baseline, as before.

share-ui now names the CSS baseline `BASE_COLOR_THEME` (still `clean-slate`,
the theme painted with no `data-color-theme` attribute);
`DEFAULT_COLOR_THEME` is a deprecated alias of it with the same value, and
`FRESH_COLOR_THEME` is the new default.

## v0.239.34: needle scrollbars everywhere

Every scrollbar in the share surfaces, the mini-app frame and the Jackdaw
client is now one global needle (share-ui `app.css`): a 4px thumb in the
theme's primary colour, 6px under the pointer, on a transparent track. No
class is needed; `scrollbar-hidden` (or Tailwind's `scrollbar-none`) still
hides a bar. The fat grey bar came from Tailwind 4's own `scrollbar-thin`
utility: it sets `scrollbar-width: thin`, which in Chromium switches the
styled bar off, so Chrome drew its 11px platform bar on every
`.scrollbar-thin` pane. Measured: 11px and 15px before, 6px after, in Chrome
and Safari. Firefox draws its own thin bar in the theme colour.

## v0.239.31: API keys and the public HTTP API v1

Scripts and MCP clients get real API keys (migration 0232, plan page
1e62e204). Each login makes its own keys in **Settings > API access**
(members from their menu, clients under **API keys** in the portal). A key
acts as the login that made it and can only narrow it: read only or read
and write, all areas or some. Nobody can make a key for another login.

- **Where a key works:** `Authorization: Bearer mtlk_...` on `/api/mcp` and
  on the new versioned `/api/v1` (31 routes: whoami, search, pages, notes,
  tasks, tables, files, events, contacts, journal). Every other route
  refuses a key. Breaking changes go to `/api/v2`; v1 stays six months
  after.
- **Safety:** only a SHA-256 of the key is stored, compared in constant
  time; the key is shown once. Admins and members re-type their password
  to make one; member keys last at most 90 days, client keys 30. A password
  change, Sign out everywhere, or an admin's End sessions, disable or role
  change revokes the login's keys. A key never confirms a visibility change,
  cannot make a page public, and cannot change the content of an item others
  can read. Every write a key makes is audited with
  the key id and its maker (`key.created`, `key.revoked`, `key.refused`,
  `api.write`).
- **Told when a key is made:** the login gets a notice (members and
  clients in their own thread, pushed to their phone; admins a push to
  their own devices). It names the key, its access and expiry, never the
  secret.
- **OAuth connectors now end with the login's security actions:** a password
  change, Sign out everywhere, an admin's End sessions, disable or role
  change, and a reused device token revoke the login's OAuth grants, an
  admin's included (they used to survive). Reconnect the connector after a
  password change. Admins and members now type their password at the
  connector's consent page.
- **Client keys** end when the client signs out (a client has no password to
  re-type).
- **Limits:** 120 requests a minute per key on v1 and 300 on MCP, 600 and
  1200 per login across its keys, search 30 a minute per key, 50 live keys
  per login, 20 failed tries a minute per address and key prefix and 100
  per address.
- **MCP tokens retired:** an admin no longer makes `mtlmcpk_` tokens for a
  member or client (`POST /api/mcp-logins/:id/tokens` answers 410). Tokens
  made before keep working until revoked, and Settings > MCP still lists
  and revokes them. Members and clients make their own key instead.
- Docs: docs/guide/07-api/08-api-keys.md (new), 03-http-api.md
  (rewritten), 02-mcp-login.md.

## 0.239.13: the Mantle logo files are back in brand/

The Mantle marks left this repo with the jackdaw split and were later
deleted from jackdaw too, so no repo held a canonical copy. `brand/` holds
them again, restored unchanged from git history, with the Affinity design
source (`brand/mantle-logo-design.af`) they were exported from.
`brand/README.md` names the source and records where the files went.

## 0.239.10: the service switches live at Settings > Services

The sandbox and media switches moved off the dashboard to their own screen,
`/settings/services` (shared nav, Power icon, a help topic). The sandbox and
media refusals and the docs point there. docs/services.md.

## 0.239.9: app builds accept type-only imports

`lintRuntimeImports` read `import type { ReactNode } from 'react'` as a value
import (and `{ type X }` as a name `type X`), so an app with type-only
imports failed to build. Type-only clauses and specifiers are skipped now; a
mixed import still checks its value names.

## 0.239.4: a service switch's .env backups belong to the stack owner

`backups/env` was made by the root sidecar with umask 077, so the box owner
could not read their own `.env` backups without sudo. The directories now
go to the stack directory's owner, as the pre-roll backup's do.

## 0.239.3: switch sandboxes or media on and off through the updater

- **The updater** takes one new request kind, in its own file
  (`/signal/service-request.json`, so an older updater never takes it for a
  roll): a service (`sandboxes` or `media`) and on or off.
- **On:** a free-disk check, `.env` backed up to `backups/env` (newest 5),
  the token and sandboxes directory written when missing, the profile
  added, only that service pulled and started (`--no-deps`), then a health
  wait. Any failure restores `.env` and stops the container again.
- **Off:** running sandbox containers are stopped (never removed), the
  service container is stopped and removed, the profile dropped. Tokens,
  the sandboxes directory, every sandbox's files, app data and images stay.
- **Routes** (admin logins): `GET /api/services` (state, plain descriptions
  with download size and memory, the small-box warning, the current run),
  `GET /api/services/status` (progress), `POST /api/services/:name
{ enable }`, audited as `service.toggle`. A switch is refused while a roll
  runs, and a roll while a switch runs. The brain offers the switch only
  when the updater advertises the verb.
- docs/services.md (new); sandboxes.md, video-ingest.md and self-hosting.md
  point at it.

## 0.239.2: outside Claude learns how a mini app knows who runs it

An MCP client building an app had no way to learn about `host.me()`; only
the in-brain `app_authoring` skill taught it.

- **`app_create`** carries a short runtime hint: `host.me()`, the
  `:host_me_*` parameters with a SQL example, `host.db`, `host.tools.call`
  with `app_tools_set`, and the level rules. `app_file_write` and
  `app_source_set` point at it; `app_tools_set`, `app_db_schema_set` and
  `app_db_query` say the rules that touch them.
- **`app_authoring_guide`** (new, MCP only, read only) serves
  docs/app-authoring-guide.md whole or one section. The admin server
  instructions point at it.
- **Docs drift fixed:** the guide said a team app cannot learn the member,
  and that share links and members never call outside tools (External
  access says otherwise). The Appsmith skill states the current levels.

## 0.239.1: the boot reconcile keeps the owner's param switches

`syncSpecialistDefs` wrote the manifest `params` whole onto every enabled
specialist, so a `tool_loading`, `suggest_follow_up` or `top_p` the owner
set went back to the manifest on the next boot. Those three keys
(`OWNER_PARAM_KEYS`) now keep their stored value; the manifest still owns
`temperature` and `max_tokens`. Adopt from template follows the same rule.
The compare ignores jsonb key order, so a row is no longer rewritten on
order alone. The propagation table in
`server/web/lib/system-manifest/CLAUDE.md` names the kept keys.

## 0.239.0: one live source for whether sandboxes and media are on

- **`serviceEnabled()`** (@mantle/config) answers for the dashboard pills,
  `/api/sandboxes`, the sandbox tools, `video_ingest`, the CAD render path
  and the agent tool list, instead of a check for a bearer token. On means
  the compose profile is active (the updater's live
  `/signal/services.json`, else the container's `COMPOSE_PROFILES`) and the
  URL and token are set.
- **A service that is off shows a grey pill**, not red.
- **An agent is not offered** `sandbox_*` or `video_ingest` where the
  service is off (`effectiveToolSlugs` drops them; the grant stays).
- **The updater** writes `/signal/services.json` (profiles, token presence,
  container state, host memory, disk, core shape, verbs) with `stack.json`.
  Every app service mounts `/signal` read only.
- **Both service tokens** are made on a roll and on install, so a later
  switch starts one container instead of restarting the brain. Never
  rotated.

## 0.238.18: memory_config saves, and the oauth2 binding survives the editor

- **One `memory_config` schema.** The agent POST and PATCH routes held two
  copies that had drifted (a create with `chunk_limit`, `corpus_map_*` or
  the Journal keys was a 400). Both use
  `lib/agent-memory-config-schema.ts`. A key sent as `null` is now removed,
  so a field cleared in the form goes back to its default.
  `AgentMemoryConfigDTO` gains `corpus_map_limit`, `corpus_map_chars`,
  `max_tool_calls` and `max_calls_per_tool`.
- **The tool-group editor** has no `oauth2` field, and a save from it
  dropped the stored client-credentials binding. An absent `oauth2` now
  keeps the stored one; `oauth2: null` still clears it.

## 0.238.17: the corpus map in about 2k tokens, every branch shown

The "what exists" block rendered up to 24k characters (about 7.6k tokens a
turn) and filled its budget alphabetically, so on a big brain `tables` and
`tasks` never appeared. The prompt-block audit of 2026-10-05 found no
answer-quality gain from the block at that size.

- Budget 6,500 characters by default (`memory_config.corpus_map_chars` per
  agent), shared round robin across branches, newest items first.
- Branch headers carry the corpus-wide count. Three or more file titles
  that differ only in digits fold into one line; other types fold only on
  an exact duplicate, so dated titles keep their own line.
- Page summaries are left out; tables keep their schema digest. The block
  claims to be complete only when it is. docs/memory.md.

## 0.238.16: the deferred tool catalog lists groups no flow holds

Under `params.tool_loading = 'deferred'`, a group no flow holds (an owner's
API integration, an MCP or OpenAPI connector) gets its own catalog line,
and `tool_search` takes that group slug as its flow. A tool's first
description sentence reaches the catalog only when the brain wrote it
(builtins and owner-written http tools); MCP tools, OpenAPI-compiled tools
and recipes stay names only. The search rule wording is unchanged (a
stricter one lost on the bench). docs/tools-and-skills.md.

## 0.238.15: the delegate roster shrinks lines instead of dropping delegates

Over its 1,200-character budget the roster dropped delegates from the end of
`delegate_to`, so a parent with many specialists never delegated to the
hidden ones. Every delegate now stays: lines shrink lowest rank first, to one
group chunk and then to the bare name. The tail is cut (and the cut said)
only when even the bare names overflow.

## 0.238.14: http tools fill omitted inputs from their schema defaults

An optional `{param}` the caller left out dropped its query pair, so a
paging field with `default: 50` sent an unpaged request. The dispatcher now
fills absent top-level fields from the tool's `input_schema` defaults before
templating. A field that is present (even `null`) is left alone.

## 0.238.13: OAuth2 client credentials for integration groups

- An integration group can carry `oauth2`: a token URL and vault refs for
  the client id and secret. Tool templates place the token with
  `{{oauth:<group-slug>}}`; `tool_group_ensure` defaults the placement to a
  Bearer `Authorization` header.
- At call time the dispatcher trades the credentials for a token through
  `safeFetch` (the same egress rules as every api-tool call), keeps it in
  process memory until shortly before it expires, fetches one at a time per
  group, and on a 401 replaces the token once and retries once. The token
  goes only to the group's `base_url` origin; the token, client id and
  secret are scrubbed from every result and error.
- **Fix:** `tool_group_ensure` no longer drops a re-declared `base_url`,
  `secret_ref` or `auth_template` on an existing group.

## 0.238.12: client code caps end at now

The client code send caps counted codes created after "now minus the
window" with no upper end, so codes stamped in the future (a test fixture)
counted against every real request. The caps and
`clientCodesSentLast24h` count only the window before now. No change on a
live box.

## 0.238.9: New chat, Previous chats

"New chat" (web) and `/new` (Telegram) close the agent's open chat and start
a fresh one. The old chat stays saved and searchable under Previous chats.
docs/conversation.md section 6c.

- **Migration 0231** (`0231_chat_threads`): `chat_threads`, one row per
  thread, a time range over the agent's `assistant_messages`. Messages never
  move. No row means the old single thread.
- **What a turn reads:** the history window, digests, history recall and the
  follow-up enrichment read only the open thread.
- **The archive summary:** one summarizer call per archive writes one note
  (`data.kind: chat_archive`, embedded, never extracted). It comes back by
  relevance and in `find_window` (kind `thread`). No trigger or timer runs
  it; a failed call leaves a plain title and a retry route. A closed range
  is digested alone, so no digest spans the cut.
- **Continue from this** seeds the new chat with the archived thread's
  summary, writing the summary first when it is missing.
- **Routes:** `GET/POST /api/assistant/threads`, `GET
/api/assistant/threads/:id`, `POST …/:id/continue` and `…/:id/summarize`.
  `/thread` and `/messages` answer the open thread only
  (`messages?thread=<id>` pages an archived one).
- Deleting an agent removes its archive notes with the digests.

## 0.238.8: the reflector skips MCP-answered turns

A turn an MCP client answered as the agent (`responder_turn_record`, channel
`mcp`) neither wakes the reflector nor reaches what it reads, so persona
notes never learn from a test model. The summarizer still reads these turns
into digests. docs/connecting-claude.md.

## 0.238.7: deferred tool loading (opt in per agent)

An agent with `params.tool_loading = 'deferred'` is sent a fixed core of its
granted tools plus `tool_search` and `use_tool`. Every other granted tool is
listed by name in a catalog in the first (cached) system block.
`tool_search` ranks the deferred tools in code (BM25 over tool cards,
synonyms, a usage prior) and returns their full schemas; the model calls a
loaded tool by name or through `use_tool`, and both dispatch, validate,
guard and trace as the real tool. An ungranted name is still refused. The
tools sent depend only on the grant, so the cached prefix does not move.
Absent or `'full'` keeps the old behaviour.

- The core goes out in a fixed list order (search and read first).
  `update_persona` is in the core.
- A deferred tool called by name with bad arguments gets its real input
  schema back, once per turn.
- Bench (101 cases, right first tool): about 11k instead of 58.5k tool
  tokens per call; Claude scored 88 to 90 against 91 with the full list.
- docs/tools-and-skills.md, "Deferred tool loading".

## 0.238.6: responder_turn_record

Opt-in write after `responder_turn_input`: the user's message and the MCP
client's reply land in the agent's conversation (channel `mcp`), so the
Assistant window, the history window, digests and replay see them. The
reply's model is the client's; `data.authored_by` names the client and
model, and a trace (`mcp_turn_record`) names who answered. Owner connector
only; team and client responders are refused. A channel `mcp` reply sends no
push. `replay_window`'s app arm now reads web, mobile and mcp turns (it read
web only, so mobile turns were missing too). No new trigger or cron.
docs/connecting-claude.md, docs/conversation.md.

## 0.238.5: box-maintain containers see the file bytes

`box-maintain.sh` containers now mount the `mantle_web` volumes read only.
Without `/data/files`, `ocr-rescan` counted every PDF as unreadable.

## 0.238.4: responder_turn_input

`responder_turn_input` (MCP, owner surface) returns one responder turn's
exact input up to the model call, with no model call: the composed prompt,
the retrieval for the message, the history and the tool list. An MCP client
can answer as the agent with its own model and see what the agent saw. It
shares the sim's read path. Tools default to name and first sentence;
`schemas_for` fetches full schemas. A peer needs it named; team and client
responders are refused. The sim's caller history is now cut to the agent's
history window and drives the follow-up enrichment. docs/connecting-claude.md.

## 0.238.3: ocr-rescan for scans indexed wrong

Before 0.238.2 a scanned PDF of two or more pages was indexed as its own
page markers, and a one-page scan stuck at `body_too_short`. `pnpm maintain
ocr-rescan` (dry run by default) prints counts, pages, the models that will
run and an estimated cost from the live catalog. `--apply` clears the bad
text, summary, embedding and chunks and re-queues each file through the
normal extract queue in batches; `--limit=N` to start small. Ids and counts
only.

## 0.238.2: extract skips are stamped, and scans OCR again

- **A node the extractor reads and finds nothing in** (no parser, body too
  short, media, encrypted PDF, missing bytes, a digest, an empty Telegram
  turn) kept no embedding, so the boot drain and every provider recovery
  queued it again. Such skips now stamp `data.extract_skipped = { reason, at
}`, and the drain leaves the node alone while the stamp is newer than its
  `updated_at`. An edit makes the stamp stale; a successful pass removes
  it. `pnpm maintain extract-skip-stamp` (dry run; `--apply`) stamps the old
  loops in plain SQL.
- **`parsePdf`** returned pdf-parse's `-- N of M --` page markers for a PDF
  with no text layer. Markers alone now parse to an empty string, and the
  scan takes the OCR path.

## 0.238.0: provider outages are visible and recover without a restart

An embedding account with no credits answered 429, every extract job
dead-lettered for days, chat turns lost their context, and nobody was told.
Fixing the account did not move the backlog until a restart.

- **Error classes** (`provider-error.ts`): account errors (no credits,
  refused key, no key, unknown model) apart from transient ones. A
  no-credits 429 no longer waits through the rate-limit backoff. Embedding
  and chat failover also fail over on an account error.
- **Migration 0230** (`0230_provider_alerts`): `provider_alerts`, one row per
  brain and subject, fixed reasons only. Every embed and extractor chat call
  reports its outcome; a call that works closes the alert. Admins see it in
  Needs you, the live stream and one phone push.
- **The circuit** (`provider-circuit.ts`): a confirmed account error pauses
  the extract queue and probes at 5, 10, 20, 40 minutes, then hourly. When a
  probe works the queue resumes, dead letters are re-driven and unextracted
  nodes swept, with no restart. A settings save or **Try again** (`POST
/api/embedding/recover`) probes at once. The boot line says PAUSED while
  the circuit holds the queue.
- **Same-model backup:** Settings suggests OpenRouter for OpenAI direct and
  the reverse; onboarding sets it when the key is saved. The OpenAI adapter
  drops an `openai/` prefix, so one slug serves both routes.

## 0.237.13: box-maintain.sh, and a bounded chunk-windows backfill

- **`scripts/box-maintain.sh <box> <task> [args]`** runs a long `pnpm
maintain` task in a throwaway sibling of `mantle_web` (same image and
  network, the web env through a pipe, its own memory limit, `--rm`, a
  mode-600 log file). It refuses a second run on the box. `--status`,
  `--logs`, `--follow`, `--stop`. `pnpm maintain` now always ends with one
  line: finished, FAILED with the exit code, or killed by a signal.
  docs/maintenance-runner.md, update-prod.md.
- **The chunk-windows backfill** held a page of 500 chunks as JS arrays and
  one big JSON parameter, and was killed at `--parallel=16`. It now reads
  chunks as text, copies a one-window chunk in SQL, and writes the others in
  batches of about 100 windows. Measured peak memory at `--parallel=16`:
  1,047 MB down to 486 MB.

## 0.237.11: one shared connection pool for every provider call

Node 26.5's built-in fetch sends POSTs one at a time on a warm HTTP/2
session, so N parallel provider calls took N request times. `providerFetch`
(`packages/voice/src/adapters/provider-fetch.ts`) is the built-in fetch with
one shared undici Agent (HTTP/1.1 keep-alive, 32 connections per origin).
Every voice adapter, the OpenRouter client and the decisions judge use it;
32 parallel POSTs went from 9.9 s to 0.24 s. The tailnet proxy loads undici
the same way (its bare `require` threw under ESM). Embed calls back off on a
429 (2, 4, 8, 16 s). The windows backfill takes `--parallel=N`.
docs/provider-http.md (new).

## 0.237.10: passage windows, a deeper judge pool, a parallel judge

- **Passage windows** (opt in): each chunk also gets about 800-character
  sentence windows with their own vectors, and passage search adds a window
  arm that returns the window's chunk, so the prompt budget does not change.
  **Migration 0229** (`0229_chunk_windows`): `embedding_config.chunk_windows`
  (default false) and `content_chunk_windows` (no text, HNSW halfvec, RLS
  follows the node). `pnpm maintain chunk-windows` (dry run, `--apply`,
  `--off`, `--clear`) and `eval:route --windows`. On the library test
  corpus, paraphrased questions R@10 rose from 40% to 63%.
  docs/embeddings.md.
- **`passage_scoring.pool`** goes up to 200 (was 100); with windows on the
  pool doubles.
- **The judge fan-out runs side by side** (it ran one request after another
  under the built-in fetch). Pool 50: p50 1.39 s to 0.91 s.
- docs/recall-eval.md, docs/decisions.md.

## 0.237.7: a keyword-found passage skips the cosine cutoff

The 0.65 cosine cutoff threw away literal matches that embed poorly (a code,
a reference, a coined word) even when the keyword arm ranked them first.
Under `KEYWORD_PASSAGE_RULE = 'exempt'` a passage with a keyword-arm rank is
not held to the cutoff; its place and the `chunk_limit` cut are unchanged.
The trace says `exempt:keyword`. Gated with `eval:route`.
docs/recall-eval.md.

## 0.237.6: the context decision trace, and eval:route

- **Decision trace v1:** every turn's `load_context` snapshot carries
  `trace` (`ContextTrace` in @mantle/client-types): per stage the candidates
  in, kept, dropped and milliseconds; per candidate the block, key, the
  stage and reason code, which arm found it with its ranks, the distances
  and the judge score. The `search_chunks` step output carries the same
  trace. Observation only: the prompt is unchanged. Ids and codes, no text,
  150 rows at most. docs/observability.md.
- **`pnpm -C server/web eval:route`** runs a typed case set through named
  rulesets and reports R@1, R@10, MRR, latency and cost per question type,
  with a paired gate against the reference. Manual only; prints its cost.
- **Fix:** `recall_eval`'s `chunks` line measured the vector arm alone; it
  is now the hybrid path agents use (`chunksVector` keeps the old number).
  docs/recall-eval.md.

## 0.237.4: an optional deeper pool for passage_scoring

`uses.passage_scoring.pool` (per brain; unset keeps the old pool) sets how
many passages to fetch and score, up to 100, fanned out in requests of 25.
With a pool set, auto-context scores before its budget cut even when
`context_pruning` is on. `eval:recall` gains `passage-scored`. On the
library test set, a pool of 50 lifted `search_chunks` R@10 from 43% to 53%
at about three times the judge cost. docs/decisions.md.

## 0.237.3: the keyword arm speaks only on rare literals

On a large single-topic corpus the hybrid passage search scored below
vector only: a question's frame words outvoted its one rare word. The k-th
rarest term now weighs `idf * 0.5^k`, question-frame words are dropped like
chat filler, and the passage keyword arm returns rows only when they hold a
rare term (`gateRareTerms`). Passage search p50 went from 150 ms to 14 ms.
Node search is unchanged.

## 0.237.1: per-agent thinking effort

- **Migration 0228** (`0228_agent_thinking_effort`): `agents.thinking_effort`,
  nullable. NULL inherits the person's profile setting, as before; `off`
  never reasons; a tier is that effort whatever the profile says.
- One rule (`resolveAgentThinking` in content-core) for every turn path:
  web, Telegram, sim and resumed runs, team and client turns, delegated
  agents, heartbeats and run workers.
- Read and set through `GET/POST/PATCH /api/agents`, Agent Studio, and
  `agent_set_thinking_effort` (new; no self-change, an agent asking waits
  at /pending). Shipped agents stay on inherit. docs/thinking.md.

## 0.237.0: passage-level recall eval, and the measured capacity policy

- **`eval:recall`** gains passage retrievers scored on the exact chunk and
  on the document (`passage`, `passage-vector`, `passage-keyword`). Cases may
  name `expectChunks` and a group; `--retrievers` picks a subset.
- **`corpusCapacity`** (the dashboard dial and `brain_capacity`) also
  returns `retrieval`: the passage recall@10 and MRR of the newest
  `recall_eval` run, or null. Optional on `BrainCapacity`.
- **Passage-vector policy:** watch at 100k and split at 250k (was 50k and
  100k), from a measured scale curve: recall@10 falls about 6 points per
  doubling, with no cliff. docs/recall-eval.md, "Scale curve".

## 0.236.1: foldable headings in pages

A heading can fold: `## Title {fold}` (open) or `{fold=closed}`. Fold state
is the reader's own, kept in localStorage per heading block; print shows
every section. The share reader, the page renderer and `page_blocks_list`
(`meta.fold`) know it. Docs without the marker are unchanged.
docs/pages.md, docs/rich-writing.md.

## 0.236.0: MCP as a login

`/api/mcp` now serves any login. docs/mcp-as-a-login.md.

- An admin's OAuth grant keeps the full owner surface. A member's or
  client's grant (or a static login token) gets that role's responder tools
  at the login's level, read only unless an admin turns write on, and then
  only the draft tools of the login's own space. A login with no tools gets
  a plain 403.
- A peer token can act as one login (owner, member or client) with its own
  write switch. Bound to the owner it gets the owner surface without the
  risky tools (runs, mail, the contacts allowlist, confirm-gated tools, live
  app code, model routing, third-brain egress) unless they are named.
  Rebinding a peer starts closed. Each peer has its own rate budget.
- **Migration 0227** (`0227_mcp_login`): `mcp_login_access`,
  `mcp_login_tokens`, `session_epoch` on OAuth codes and tokens, acts-as and
  write columns on `mantle_peers`.
- **Tools:** `my_note_create`, `my_page_create`, `my_file_upload`,
  `my_item_submit`, `peer_tools`, `peer_call`, `peer_file_copy`. **Admin
  API:** `/api/mcp-logins`. Switching a login's MCP off revokes its grants
  and tokens.

## 0.235.3: new brains start with the house style and Medium thinking

`DEFAULT_PREFERENCES` seeds the no-dash house style and a Medium (4096)
thinking budget when a profile row is first made. Existing rows keep their
values.

## 0.235.2: no document titles as entities; initials join full names

- A project or event mention on a file node is dropped when it is the
  node's own title, or a bare numbered-work label. The prompt says the same.
- `reconcileEntity` matches a person's initials to a full given name on the
  same surname (unique match only); the dedup review gains initials groups.
  `entities-title-cleanup` is a dry-run-first SQL cleanup with a JSON
  backup.
- **Fix:** entity dedup always saw 0 edges per entity (a drizzle column
  binding), so `pickCanonical` never used real counts.

## 0.235.0: up to 16 extractors, and the count is live

The extractor cap is 16 (was 8). The extractor re-reads the saved count
every 30 s and grows or shrinks its pool (a removed worker finishes its job
first); the time budget is live too. No restart after a change. `GET/PATCH
/api/embedding/extraction` shows the queue (working, waiting, retrying, done
in 10 minutes, dead-lettered) and sets the count.

## 0.234.13: new file bytes leave no old version to find

- A file whose bytes change (editor save, upload replace, the disk watcher)
  drops everything made from the old bytes at write time: summary,
  entities, text, schema digest, extract markers, embedding and chunks.
  The "migrated" supersede mark goes too, so search no longer sends agents
  to a page made from the old bytes.
- **Fix:** `upsertFile` rebuilt the node's data, so every editor save
  dropped the per-file `indexing: 'metadata'` flag and an excluded file went
  to full indexing. It merges now.
- A re-extract that finds no facts retires the node's live facts.
- The upload route takes `replace=true` to write new bytes over a taken name
  in place: same node, so links and history hold.

## 0.234.12: Mammouth as a chat provider

`mammouth-chat` is an OpenAI-compatible adapter for the Mammouth aggregator
(one key, many model families), chat only. A static catalog carries the
published models and per-1M rates, and the adapter reports cost from it;
uncatalogued ids stay unpriced. Live discovery appends new chat ids and
feeds `models:drift`. docs/ai-workers.md.

## 0.234.7: headless onboarding, the setup code and the terminal wizard

While no account existed, signup made its caller the owner, so a box on a
public address belonged to whoever reached it first.

- **The setup code.** `scripts/install.sh` makes `MANTLE_SETUP_CODE` (four
  groups of five, about 99 bits, never rotated), prints it while the brain
  is unclaimed, and `--setup-code` prints it again. Signup needs it while no
  account exists and a code is set (403 `reason: 'setup-code'`, audited).
  Unset changes nothing. `bootstrap-state` answers `{ firstRun,
setupCodeRequired }`. Contract: `BootstrapStateDTO`, `SignupBody`,
  `SignupRefusedReason`.
- **The terminal wizard.** `scripts/onboard.sh` (box wrapper) and `pnpm -C
server/web onboard` walk the wizard's own steps (`lib/onboarding-steps.ts`,
  now shared with the onboarding route) with a default for every prompt,
  resumable either way with a GUI client. Secrets come hidden or on stdin,
  never in argv. `onboard.sh` ships with the release scripts, and the
  updater installs a script the box lacks at start.
- **Core shape** is derived on every start from the box's compose files and
  profiles (`lib/compose-shape.ts`); Tika is optional only on a core box
  without helpers.
- **Fix:** a short follow-up on the member chat failed with "That did not
  go through": the query enrichment read the owner's messages, which a team
  turn may not. The team turn now passes the member's own thread.
- **Fix:** `publish-contract` fails unless every published version is
  visible on npm (it polls for up to 40 minutes).
- Client pair: jackdaw v0.6.214 (the Setup code field).
- docs/onboarding.md section 8, self-hosting.md, security.md, scripts.md,
  configuration.md.

## 0.234.6: the app inspect-to-focus overlay is gone

The Select element mode reacted only to `[data-app-region]` elements, which
apps never reliably carried. share-ui drops the inspect and select bridge
messages, the `AppSandbox` inspect props and the overlay script. Appsmith is
no longer told to mark regions.

## 0.234.5: a stable brain id

- **Migration 0226** (`0226_brain_identity`): one row, a random uuid made by
  the migration and never changed. Not a secret.
- `GET /api/auth/whoami` answers it as `brainId`, and so do device-login,
  the client code verify (device mode), token refresh and pair claim (the
  last two also gain `loginId`).
- **Every push payload** carries `brainId` and the `loginId` the device was
  enrolled for, so a phone with several logins opens the right one. `v`
  stays 1.
- **`db-restore.sh --new-brain`** gives a brain made from another brain's
  dump its own id. A plain restore keeps the dump's id and says so.
- docs/mobile-companion-backend.md (contract v1.1), deploy.md, scripts.md,
  backups.md.

## 0.234.3: "Team apps may use" becomes External access

The switch on one outside tool (mcp or http) now follows the app's sharing:
a member running a team or public app, anyone running a client-level app,
and a contact on a contact-share link past the code gate. An open link
still runs no tool, and no built-in ever runs on a link. The app must still
declare the tool; the confirmation and clearing rules are unchanged. A
contact's call lands in the share's trail as `tool`. **Migration 0225**
(`0225_tool_external_access`) renames `tools.team_apps` to
`external_access`; `PUT /api/tools/:id/external-access`,
`ToolDTO.externalAccess`, `api_tool_update external_access`. No alias.

## 0.234.1: reopen puts a task back where it was

When a task moves into done, its old status is kept in
`data.status_before_done`. `reopen: true` on `PATCH /api/tasks/:id` and
`task_update` takes it back there (or to open). Contract, additive:
`TaskRow.statusBeforeDone`, `TreeItemMeta.reopensTo`.

## 0.234.0: the apps audit fixes

The rest of the apps audit of 2026-10-02, on top of Phases 0 to 4.

- **An imported package gets no tools.** A `.mantleapp` is a file from
  anywhere, and its declared tools used to be granted at once. Import now
  installs with an empty allowlist and answers `requestedToolSlugs` (this
  brain has them) and `droppedToolSlugs` (it does not), for the owner to
  grant with `app_tools_set`. `app_import` always waits for the owner in a
  client turn.
- **History pruning** runs in one statement under the lock, so a row added
  meanwhile (a `pre_delete`) is never pruned with its file. It also keeps a
  byte budget: `APP_SNAPSHOT_AUTO_MAX_MB` per app (default 1024) and
  `TABLE_HISTORY_MAX_MB` per table (default 512), the newest always kept.
- **Restores.** A data restore works when the live file is lost (the undo
  snapshot keeps the code only). A code restore no longer changes the live
  tools; it names the restored code's tools as `declaredTools` when they
  differ. A full restore and an undelete keep the snapshot's draft. A seed
  batch holds the registry row lock, so a restore waits for it.
- **Schema versions** declared by `app_db_schema_set`, the import route and
  `apps:push` start past the database's own version (after a data restore
  or an undelete a new schema used to be skipped).
- **Export dirty marks.** Every app write also stamps `last_write_at`, and a
  sync clears the mark only when no write came after its read. **Migration
  0223** (`0223_app_table_exports_last_write`).
- **Builds.** A build of source that changed meanwhile is not staged; the
  build step builds again (twice at most).
- **The error log** is bounded per caller (10 rows a minute each, 30 for all
  non-owner callers together, 2000 a day per app), the reaper drops error
  rows after 14 days and past the newest 2000, and `app_errors` fences its
  rows as untrusted visitor data. **Migration 0224**
  (`0224_app_access_log_error_idx`): a partial index for the error rows.
- **Imports** stream the upload to a spool file, check the size before
  reading, and take a turn from one per-process limit (two at a time). A zip
  with more than 16 entries is refused before parsing. A step that fails
  after the install drops the half-made app.
- **Backups** hard-link the two history trees instead of copying them; the
  table history copies run in a SQL child, off the event loop.
- **Lows.** Entry checks use `Object.hasOwn`. The Recently deleted and
  History lists read from the row, not the code JSON (**migration 0224**,
  `0224_apps_audit_lows`, adds the file count, source size and draft flag).
  A tool confirmation ticket is used once. The nightly `app-trash-purge`
  also sweeps work files a crash left behind after an hour.
- **share-ui:** `AppSandbox` refuses a second tool confirmation while one is
  open, and the browser-dialog fallback shows the start and the end of a
  long input.

## 0.234.0: app_export and app_import, the package as a brain file

- **`app_export` / `app_import`** (owner only, group apps, also on MCP): an
  agent saves an app as a `.mantleapp` file under /files (folder exports)
  and makes a new app from one; the Appsmith prompt teaches them with
  `app_duplicate` and `app_errors`.

## 0.234.0: table history (apps first-class, Phase 4)

- **Every table commit keeps the version it replaces** (a hard link, no
  copy) on the table's history; the newest 20 per table, plus the owner's
  own snapshots (never pruned, within `APP_SNAPSHOT_MAX_MB`). **Migration
  0222** (`0222_node_snapshots_table_commit`) adds the `commit` trigger.
- **Restore** puts a version into the table's draft; review, then commit
  (or `commit: true`). The commit keeps what it replaced, so a restore is
  undone the same way.
- **Tools** (owner only, group `tables`, also on MCP): `table_history`,
  `table_snapshot_create`, `table_snapshot_restore` and
  `table_snapshot_delete` (both confirm-gated). `table_commit` and
  `POST /api/tables/:id/commit` take a `note`.
- **Routes:** `GET/POST /api/tables/:id/history`, `DELETE …/history/:sid`,
  `POST …/history/:sid/restore`, `GET …/history/:sid/download`.
- The table backup copies the history; `app-trash-purge` also clears a
  deleted table's history after 30 days. The Ledger agent and the
  `table_authoring` skill teach the history. docs/tables.md section 4.

## 0.233.2: app export, import and duplicate; the app error log (apps first-class, Phase 3)

- **`.mantleapp` export and import.** `GET /api/apps/:id/export` downloads a
  zip of the code and a copy of the data (`?data=0` without).
  `POST /api/apps/import-package` (the file as the raw body) makes a new app
  from one: the package, schema and database (SQLite quick_check, then a
  clean copy in the SQL child) are checked before anything is made; the code
  is built here and published when it was published; unknown tools are left
  out and reported. docs/app-authoring-guide.md, "Export, import and
  duplicate".
- **Duplicate.** `app_duplicate` / `POST /api/apps/:id/duplicate` copies an
  app with its builds (live at once), draft, tools, schema and data
  (`with_data: false` for code only). Admin-only, unshared, no history but a
  "copied from" version, no table exports.
- **App error log (G4).** Every broker (owner, member, client, share) logs
  the errors it answers a running app with: kind `error` in
  `app_access_log`, with the message, the SQL or the tool slug, who ran it
  and the status. Capped at 30 rows per app per minute; busy waits are not
  logged; a server fault keeps the generic text. Read with `app_errors`
  (owner only, group apps) or `GET /api/apps/:id/access-log?kind=error`
  (`kind` and `limit` are new). An access-log write that throws before it is
  sent no longer reaches the caller.
- **App table exports survive a restart (D8).** The first app write of a
  burst stamps the app's exports `dirty_since` (**migration 0221**,
  `0221_app_table_exports_dirty`); the sync that reads the rows clears it.
  The web process resumes the dirty ones at boot. The maintenance task
  `app-export-catch-up` (`pnpm -C server/web app-export:catch-up`, dry run
  unless `--apply`) syncs any dirty for 20 minutes; by hand only, since a
  changed table is re-indexed (not on the nightly cron).

## 0.233.1: recently deleted apps, app_update, an import that checks first (apps first-class, Phase 3)

- **Recently deleted.** Deleting an app keeps a `pre_delete` snapshot (code,
  name, look and data) and its history for 30 days; it comes back with the
  same id (`app_undelete`, `POST /api/apps/deleted/:id/restore`), admin-only
  and unshared. `app_deleted_list` / `GET /api/apps/deleted` list them;
  `DELETE /api/apps/deleted/:id` purges one now; the nightly
  `app-trash-purge` sweep (`pnpm -C server/web app-trash:purge`) after 30
  days. A delete whose snapshot cannot be taken does not happen.
- **Migration 0220** (`0220_node_snapshots_outlive_node`): drops the
  node_snapshots foreign key so the history outlives the app.
- **`app_update`**: rename an app, change its description, icon, colour or
  tags. `PATCH /api/apps/:id` takes `description`.
- **Import checks first.** `POST /api/apps/import` validates the tool slugs
  and tries the schema before it writes anything (a bad one used to leave a
  half-made app), follows the create route's field rules, and snapshots an
  existing app before it overwrites it.
- **One build step** (`buildAndStageApp` in @mantle/tools) behind `app_build`,
  Preview, Commit, import and `apps:push`.

## 0.233.0: app history, versions and snapshots (apps first-class, Phase 2)

An app's code AND its data can now be put back
(docs/app-authoring-guide.md, "History: versions and snapshots").

- **Versions.** Every publish records the code that went live, with an
  optional note (`app_publish` takes `note`).
- **Snapshots.** The code and a copy of the app's database
  (`app_snapshot_create`, or the History tab). One is taken automatically
  before every restore and before `app_db_schema_set` changes the schema of
  an app with data. The newest 20 automatic ones are kept per app; the
  owner's own count against `APP_SNAPSHOT_MAX_MB` (default 2048).
- **Restore** in three modes (`app_snapshot_restore`, confirm-gated, or
  `POST /api/apps/:id/snapshots/:sid/restore`): `code` into the draft,
  `data` back as the live database, `full` both live. A data restore puts a
  marker beside the file: every broker and the SQL child answer busy (429)
  for the few seconds the swap takes.
- **Routes:** `GET/POST /api/apps/:id/snapshots`, `GET/PATCH/DELETE
…/snapshots/:sid`, `…/restore`, `…/download` (the `.sqlite` copy).
- **Tools:** `app_snapshot_create`, `app_snapshot_list` (group `apps`);
  `app_snapshot_restore`, `app_snapshot_delete` (group `app-admin`, both
  confirm-gated).
- Contract: `@crossworks/client-types` gains `AppSnapshot` and
  `AppRestoreMode`. Additive.
- The backup copies each app's snapshots with its database; deleting an app
  removes them.
- **Migration 0219** (`0219_node_snapshots`): the `node_snapshots` table (one
  numbered line per item, apps now, tables later), `apps.restored_from_seq`,
  and v1 for every published app (pure SQL).

## 0.232.387: apps speed (apps first-class, Phase 1)

- **Running an app reads less.** The db and tool brokers and the frame
  routes (owner and `/s`) load the app through `getAppRuntime`: its level,
  manifest and builds. They used to load the whole app (published and draft
  source, up to 50 × 256 KB each, the share, the owner's preferences) on
  every `host.db.query` and tool call.
- **The app list** reads only the columns a row shows: no draft source tree
  (it asks `draft_source IS NOT NULL`) and no node embedding.
- **Opening an app** serves its bundle and CSS from a 32 MB in-process cache
  keyed by content hash, instead of reading object storage on every load.
- **Off the main thread:** the authoring-time seed (`app_db_seed`, now one
  transaction in a SQL child via `runAppSqlBatch`), the schema read behind
  `app_db_list`, and the backup's per-app copy (`copyAppDbFile`).
- `app_db_list` reports an app whose database is missing on its own line
  instead of failing the whole list.
- **Migration 0218** (`0218_app_access_log_created_idx`): an index on
  `app_access_log.created_at` for the retention reaper. Additive.

## 0.232.386: apps safety (apps first-class, Phase 0)

The first slice of the apps audit of 2026-10-02: the fixes the snapshot and
restore work depends on (docs/app-authoring-guide.md, "Per-app SQLite").

- **A lost app database is an error, not an empty app.** An app that stored
  something and lost its file used to get a new empty file, with its schema
  not re-run, so every statement failed with "no such table" and nothing
  said why. Now every read and write refuses (`AppDbMissingError`; the
  brokers answer 503 `reason: 'missing'`), the agent's `app_db_query` and
  `app_db_list` say so instead of returning no rows, and the log names the
  path.
- **A bad schema can no longer stop a live app.** `app_db_schema_set`, the
  import route and `apps-push` try the script on a copy of the app's live
  database first (`checkAppSchemaScript`, a VACUUM INTO copy in a SQL
  child, off the event loop) and refuse one that fails there.
- **Schema versions apply once.** The applier takes a row lock, so web and
  api cannot both run a version, and the script stamps its version into the
  file (`user_version`, in the same transaction): a crash between the
  SQLite commit and the registry update is skipped on the next run instead
  of failing on "already exists".
- **The owner's db-broker** answers errors like the other brokers (429 when
  busy, the server's own errors not shown) and runs one statement at a time
  per admin login.
- **A tool that needs confirmation asks the owner first.** An owner's app
  could run a tool flagged "needs confirmation" with no confirmation. Now
  the owner tool broker answers 409 `reason: 'confirm'` with a five-minute
  ticket for that exact call (tool, input, app, login); the host page shows
  the owner what will run and sends the call again with the ticket on Yes.
  The app never sees the ticket. `AppSandbox` (share-ui) takes
  `confirmTool`; without it the browser's own confirm dialog asks.
  `app_tools_set` warns when it declares such a tool. Member, client and
  share runs refuse these tools as before.
- **Edits in flight no longer overwrite each other.** The editor's autosave,
  the assistant's file writes (`app_file_write` / delete), the manifest
  setters and publish now take the app row's lock: two writes in flight keep
  both changes, and a publish cannot clear a draft saved while it ran. The
  draft PUT takes `baseDraftUpdatedAt` and answers 409 `reason: 'conflict'`
  when the draft changed since the editor read it (the assistant wrote a
  file); `AppDetail.draftUpdatedAt` carries the stamp. Without the field a
  save goes through as before.
- **Delete removes the app before its database file**, so a delete that
  fails no longer leaves an app whose data is gone.
- **`scripts/app-dbs-restore.sh`** removes each restored file's old `-wal`
  / `-shm` first, so SQLite cannot replay a stale WAL into the restored
  database.
- **The public share routes cap the request body** (1 MB, `/s/**`): the
  gate refuses a declared length over it, and the app db-broker and the
  formula `evaluate` route stop a chunked body while reading. The share
  db-broker used to buffer any body an anonymous caller sent.

## 0.232.384: app identity, an app knows who runs it

A mini app can show who runs it and record who did what, and the record
cannot be faked from the browser (docs/app-authoring-guide.md, "Who is
running the app").

- **`host.me()`** answers `{ id, name, kind }` on every surface (the
  editor, member and client shells, a Contact share, an open link). `kind`
  is `admin`, `member`, `client`, `contact` or `public`. No email. The frame
  route bakes it into the frame document from its verified ticket, so the
  bridge protocol and the hosts do not change; the owner frame ticket now
  names the admin login (`act`).
- **Server-filled SQL parameters** `:host_me_id`, `:host_me_name`,
  `:host_me_kind` in `host.db.query` / `host.db.exec`, filled by every
  broker (owner, member, client, /s). A browser value under any `host_me_`
  name is refused (400), and so is an unknown one (`:host_me_email`). SQL
  without them is unchanged. A caller that names no person (the assistant's
  `app_db_query`) cannot use them. The access log is unchanged.
- **Per-app pseudonymous id**: HMAC of the login or contact id, keyed with
  a random per-app salt. **Migration 0217** (`0217_app_viewer_salt`):
  `app_databases.viewer_salt`, nullable, filled on first use.
- Contract: `@crossworks/client-types` gains `AppViewer` / `AppViewerKind`
  (and the `app-viewer` subpath); `@crossworks/share-ui` re-exports the type
  and its frame builder takes an optional `viewer`. Additive.

## 0.232.383: a tool group answers its level

`ToolGroupDTO.audience` (optional in the contract) is set from the row, so
`GET /api/tool-groups` and `GET /api/tool-groups/:id` carry the group's
level. The owner UI shows and sets it with it. No migration.

## 0.232.382: an item deleted during a save drops out of its embeds

`mantle_sync_embeds` checked that an embedded item exists, then inserted the
edge. An item deleted in between failed the foreign key, and with it the
user's save of the page, drawing or note. **Migration 0216**
(`0216_embed_sync_skips_deleted`) replaces the function: the insert joins
the target and locks it for key share, so a delete in flight is waited for
and the row skipped.

## 0.232.380: "Team apps may use", an admin switch on one outside tool

A member's run of a team app could call only read-only built-in tools, so a
site's own connectors were refused in every team app. (Renamed External
access in 0.234.3.)

- **Migration 0215** (`0215_tool_team_apps`): `tools.team_apps`, set when an
  admin confirms the tool only reads, with who and a signature of the
  handler. It counts only while that signature matches, so any handler
  change voids it; tool edits clear it.
- mcp and http tools only (no PUT, PATCH or DELETE); never recipe or shell;
  never a tool that needs confirmation. The app must still declare the tool.
- `PUT /api/tools/:id/team-apps` (admin logins); `api_tool_update` takes
  `team_apps` and `read_only_confirmed` (on only from the owner's MCP client
  or tool console); `ToolDTO.teamApps`. Each switch writes an audit row.

## 0.232.379: contact shares, one item for one contact

An admin shares ONE workspace item with ONE outsider, without showing it to
the team (docs/sharing.md section 4b). The item's level never changes.

- **Migration 0214** (`0214_contact_shares`): `contact_share_codes` (one row
  per contact that ever had sharing: an HMAC of the code keyed from
  `MANTLE_MASTER_KEY`, an epoch that only goes up, the failure counters and
  the lock), `shares.contact_id` and `shares.can_write` (apps only, a
  CHECK), a trigger (a contact of the same owner, a workspace item, never a
  folder), the open-link unique index split from a per-contact one, and
  `share_access_log`. A lock change raises `needs_you_changed`.
- **The contact.** "Enable sharing" makes an 8-character code, shown once.
  Regenerate, switch off (revokes every share), a "Locked" state after 30
  wrong codes in a day (24 hours, a "Needs you" notice). The contact DTO
  carries `sharing`. Deleting the contact removes its code and shares.
- **The gate.** A contact share's `/s/<token>` opens only with the
  contact's `mantle_contact` cookie (path `/s/`, 30 days), set by
  `POST /s/<token>/code`. Without it: the code prompt (401, no title) and
  401 on every other route. Same 401 and same work for every failed code;
  limits per address, per share (10 an hour) and per contact (30 a day).
- **What a contact may do.** Read the item and what it embeds, at any
  level. An app with "Can write": write its SQLite (export sync scheduled,
  `client_written_at` marked). Never brain tools. A "Shared with you" menu
  on the view links the contact's other live shares.
- **Owner API.** `POST /api/contacts/:id/sharing`, `GET` and `DELETE
/api/contacts/:id/shares` (the "Shared" tab, Revoke all),
  `POST /api/shares/contacts`, `PATCH /api/shares/:id { canWrite }`;
  `DELETE /api/shares/:id` on a contact share changes no level.
  `contactShares` on the access view and `access_get`; Shared links name
  the contact.
- **Levels.** Every level path reads open links only: a level change never
  touches a contact share, and the other open-link queries (client report,
  old client links, comments visibility, app share mode) skip them.
- **Contract** (`@mantle/client-types`): `dto/contact-shares.ts`,
  `AccessNodeView.contactShares`, `SharedLinkRow.contactId/contactName/
canWrite`, `NeedsYou.sharing`; `ContactRow.sharing` in content-core.
- **Races and the trail (audit fix round).** A share create locks the
  contact's code row before its sharing-on check, so a switch off running
  at the same time cannot leave a live share; Enable from off revokes any
  live share too. A double click on Enable or on Share answers one code or
  one share, not a 500. `share_access_log` keeps its rows when a share or a
  contact is deleted (both ids SET NULL). A try the per-share limit refused
  no longer counts toward the contact lock. The tool broker and the gate
  401 write `refused` trail rows (the 401 sampled, one a minute per share);
  `contact.share_created` and `contact.share_can_write` audit rows.
- **Fix.** The code alphabet of the retired team codes is 54 characters, not
  56; the new generator rejects bytes from the real length, so every
  character is equally likely.
- **Docs.** sharing.md 4 and 4b, access-levels.md 7, contacts.md 2a and 2b,
  security.md 3, app-authoring-guide.md "Sharing an app",
  maintenance-runner.md.

## 0.232.379: public apps leave the member launcher

Public now means "anyone with the link" for an app, as it does for every
other kind (contact shares plan P0, decided 2026-10-01).

- **Member launcher.** `GET /api/member/apps` (and its folders) and the
  member home's `apps` list team and client apps only, never a public one
  (`MEMBER_LISTED_APP_LEVELS` in `packages/content/src/member-apps.ts`).
  A public app inside a folder shared with the team is still listed: the
  team reads it through the folder.
- **Running is unchanged.** A member who has a public app's link still runs
  it, read only. The pinned home app is unchanged. The contract is
  unchanged (`MemberAppLevel` still names public).
- **Docs.** `docs/member-logins.md` section 7, `docs/access-levels.md`
  section 7, `docs/team-hub-app-sdk.md` section 2.

## 0.232.378: a row deleted during the share-drift repair no longer fails the sweep

`repairShareDrift` wrote every expected embed edge in one statement, so a
node deleted meanwhile failed the foreign key and the whole nightly sweep.
It now writes only the missing edges and locks both ends for key share.

## 0.232.374: the phone app for members and clients

Members and clients can use the phone app; a push reaches one login.
docs/mobile-companion-backend.md, member-logins.md, client-logins.md.

- **Sign-in:** `POST /api/auth/device-login` (admin or member, the answer
  names the role), the emailed client code in device mode (a bearer, no
  cookie), refresh for all three roles, `GET /api/auth/whoami`. A client's
  device refreshes for at most 90 days from the code that signed it in. A
  rotated token presented after its successor was used ends the login's
  sessions once (`auth.token_reuse`). Device mode refuses a browser page.
  Dead device tokens are reaped nightly.
- **Push:** the owner's teasers, approvals and Needs you go to active admin
  devices only. A member or client enrols its own phone
  (`/api/member/push`, `/api/client/push`); a device is pushed to only while
  the token that enrolled it is live. Ten devices a login, the oldest goes.
  The `login_notice` channel tells one login about a reply in its chat, a
  review result or a comment. Teasers are plain words, not markdown.
- **Unread:** a per-login read cursor for the member and client chat thread.
- **Migration 0213** (`0213_mobile_roles_push`): one row per routing token,
  the login binding, and old rows bound where the login holds exactly one
  live phone token.
- **Fix:** an unpair or a sign-out no longer answers 500 when the relay
  identity cannot be read.

## 0.232.373: a restored brain keeps its folder share refresh

Every `pg_restore` of a dump taken at migration 0204 or later gave one
error (`operator does not exist: public.ltree = public.ltree`) and the
restored brain had no `nodes_share_refresh_after` trigger: 0204 compared the
ltree `path` column with `IS DISTINCT FROM` in the trigger's WHEN clause, a
form pg_dump cannot write so that a restore can run it. On such a brain a
folder share, unshare, move or rename no longer reached the rows below the
folder (an unshare failed open). `scripts/db-restore.sh` went on and said
"Restore complete, WITH 1 pg_restore error(s)". A brain migrated in place
never lost the trigger.

- **Migration 0212** (`0212_restorable_share_refresh_trigger.sql`,
  idempotent) locks `nodes`, sets every stale `inherited_level` right (a
  brain that never lost the trigger is not written) and makes the trigger
  again on the text of the path, which a dump can carry. A brain restored
  without the trigger is repaired on its next migrate. Where the
  maintenance worker runs, the nightly `share-drift` sweep had already
  bounded a stale level to about a day; its run history shows whether a box
  was hit. To check a box: `select count(*) from pg_trigger where tgname =
'nodes_share_refresh_after'` (1 is right). A "lock timeout" on 0212 in a
  roll means a long transaction held `nodes`: run the roll again.
- **`scripts/db-restore.sh`** checks every trigger the dump lists
  (`pg_restore --list`) and exits 2, without "Restore complete", when one is
  missing. After a dump from before 0212 it makes the one trigger such a
  dump cannot carry, as 0212 does, and from 0204 on it fails the restore
  when that trigger is not there. It exits 3, after its last step, when
  `pg_restore` reported an error it cannot explain; it never says "Restore
  complete" over one. On exit 2 and 3 the full `pg_restore` output is kept.
- **Tests.** `packages/db/src/dump-restore.db.test.ts` dumps a migrated
  brain with a few rows (`pg_dump -Fc`), restores it into an empty database
  and asks for no `pg_restore` error and the same triggers, policies,
  functions, constraints, indexes and rows on both sides; it also proves
  that 0204's own trigger is lost that way. `share-refresh-restored.db.test.ts`
  proves the repair, and `db-restore-run.db.test.ts` runs the restore script
  against six dumps (exit 0, 2 and 3). No other stored expression in the
  schema has the pattern.

docs/access-levels.md, section 6.

## 0.232.372: tree reads never need write rights

`GET /api/tree/:kind`, `/api/tree/:kind/marks` and `/api/app-nav` answered
500 on a database that refuses writes (a read-only replica, a SELECT-only
role): each read began with an unconditional insert of the kind's root row.
Every step a tree read makes for itself now looks first, writes only what is
missing, and skips a refused write (`bestEffortWrite` in @mantle/db, with a
five-minute pause per call site). The same guard covers the onboarded stamp
(`GET /api/onboarding`), a peer's last-seen stamp and the share view
counter.

## 0.232.371: the team responder opens in one step on a fresh install

`team-read` and `formulas-eval` are team level in the manifest, but a brain
installed after migration 0159 seeded both at admin, so lowering the team
responder to team answered 400 `group_above_agent`. A fresh install seeds
them at team, and the boot reconcile fixes brains installed with the wrong
levels (no migration). `setAgentAudience` takes `dropGroupsAbove` (API
`dropGroupsAbove`, `access_set drop_groups_above`): the groups above the new
level leave the agent in the same call and come back in `removedGroups`. The
plain call is still refused, and the refusal names each group and the fix.

## 0.232.368: the team and client Apps launchers get the folders

`GET /api/member/apps` and `GET /api/client/apps` answer `folders` next to
`apps`: where the apps a reader may run sit in the admin's Apps folders,
read only (`AppLauncherFolder`: id, name, icon, colour, `parentId`,
`appIds`). A folder is answered only when it holds, at any depth, an app of
the same answer, so a folder of admin apps, of drafts, or of nothing is
never named, whatever its share. The existing fields are unchanged; an
older client ignores `folders`. Apps stay out of the reader tree kinds: the
rule to run an app (published build, no embed, client level exactly for a
client) is the list's own. A failed folder read never hides the apps: the
answer then carries no folders. docs/folder-tree.md, "Apps for members and
clients".

- **Fixed: a member's tree by name.** In a search and in the A to Z view
  (`GET /api/member/tree/:kind/search`) a member's drafts were put first in
  the order they were last changed (Beta before Alpha), and only the first
  page carried any, so a member with more drafts than a page never saw the
  rest. Drafts and the brain's items are now one list by name, paged by one
  cursor; a page holds at most `limit` items.

## 0.232.365: folder system phase 7, pages in folders

Pages join the item tree like notes, and a page is never the parent of
another page (Jason, 2026-09-30: pages live in folders exactly like notes;
no page children; no index pages; a page may reference another page
without it becoming a child; nothing is lost). Plan: "PLAN: Universal
folder system", section 10; docs/folder-tree.md, "Pages".

- **Pages are a live tree kind.** `GET /api/tree/pages` and the member and
  client trees serve them; folders, three levels, shares and their
  inheritance, embeds and the confirm diff apply as for notes. The tree
  tools take `kind: 'pages'` and sit in the `pages` tool group; a private
  page shows at the root of the owner's tree.
- **Migration 0210** (`0210_pages_in_folders.sql`, idempotent) files the
  old hierarchy: every page that had child pages becomes a page next to a
  folder of its name, its former children move into that folder (a child
  with children makes its folder inside its parent's), cut to three levels;
  every page's `parent_id` that named a page is cleared (it was ON DELETE
  CASCADE); a stray `pages.<id>` path lands at the deepest folder above it.
  Folder slugs follow `folderSlugOf` (`mantle_folder_label` in SQL, pinned
  to the TypeScript by a test); a taken slug gets `-2`. A member's nested
  draft becomes the member's own folder.
- **Creating and moving.** `createPage` takes `folderId` (the deprecated
  `parentId` means "the same folder as that page"); `POST /api/pages` takes
  `folderId`; `POST /api/pages/:id/move` files a page in a folder through
  the tree's item move, with the 409 `visibility` confirm. `page_create`
  and the `page_from_*` tools take `folder_id`; `page_move` takes
  `folder_id` or `to_top_level` and `confirm`. Accept lands a page like a
  note (`folderId`; `parentPageId` is ignored). `page_split` and
  `page_extract_section` (`extractSectionToPage`) make pages next to the
  source, in the same folder.
- **The page link card.** The `childPage` block (`[Title](page:<id>)` on its
  own line) is a link to another page, still an embed edge (0208), never a
  parent-child bond. The public renderer keeps its inert label.
- **The Folder index block** (`folderIndex`; `[Folder index](folder:<id>)`
  or `folder:here` on its own line): a live, title-only list of a folder's
  pages as the reader sees them (the owner's, member's or client's tree
  read); the open link renders an inert label; it indexes as nothing.
- **Gone with the nesting**: `movePage`, `listChildPages`,
  `countPageDescendants`, `withPagePlacement` (list rows are plain
  `PageRow`s; `childCount` and `parentTitle` are absent), the "Share
  sub-pages" cascade (`setShareCascade`, `listPageDescendantIds`,
  `POST /api/shares/cascade`, `page_share`'s `children`, the `preferred`
  level on `createShare`): a set of pages is shared by sharing its folder.
  Kept on the wire for older clients: `PageRow.parentId` (null),
  `AccessNodeView.childCount` (0), a link's `cascade` (false),
  `GET /api/pages/:id/descendant-count` (`{ count: 0 }`).
- `PageDetail.folderId` names the folder a page sits in (null at the top
  level; null too when the reader may not read the folder row).

## 0.232.363: Recall R5, page-built maps retired

Recall v1 compiled a map from a page tree whose root carried the `recall`
tag. The dev maps were re-authored as native maps (R4), so the compiler and
everything around it goes (Jason, 2026-09-30: "completely remove the Page
Built Maps, that is legacy").

- **A map is only a native `recall` item.** The page compiler, the page
  hooks (create, commit, update, move, delete), the extractor's metadata-only
  path for map pages, `GET /api/recall/pages/:id`, the compile report
  (`lastCompileOk`, the map `report`, `RecallLintIssueDTO`,
  `RecallPageStateDTO`) and the v1 fallbacks in `recall_open` and
  `recall_map_get` are removed. `content-core/recall-compile` keeps only
  `recallSlug` and the two caps clients read.
- **`recall` and `prompt` are ordinary page tags** again; agent page tools no
  longer strip them.
- **Nothing serves a leftover v1 row.** Every serving read, the owner API and
  the write path require `recall_maps.node_id`, so a row without its tree item
  is never listed, opened, followed, matched, embedded or written.
- **Migration 0209** deletes those rows (their cards cascade) and names them
  in a NOTICE. `last_compile_ok` and `last_compile_report` stay, unused, so
  the previous release still runs after a rollback.
- **`scripts/roll.sh` refuses a box that still has a page-built map**, naming
  its slugs; `ROLL_ALLOW_V1_RECALL=1` overrides for a map the owner agreed may
  go. Pre-roll checks and the rollback note are in docs/update-prod.md.
- The in-app Recall help page is rewritten for native maps, and the folder
  tools' `kind` hint now names `recall`.

## 0.232.361: a folder delete merges; embeds follow their embedder

Follow-up to the folder system audit of 2026-09-30 (findings C2 and S5),
decided by Jason the same day.

- **A folder delete always merges** (plan section 5, option B; it used to
  refuse on any clash). What the folder holds lands one level up; a
  subfolder whose name is taken there merges into that folder,
  recursively, and the folder that was there keeps its name, look and
  share. A file whose name is taken gets `-2` (`report-2.pdf`, as
  Auto-filed does); other kinds may share titles and keep theirs. A
  subfolder named like the deleted folder takes its place. Rows-only kinds
  do it in one transaction; Files check everything read only first
  (untracked files in every directory that goes, a name already on disk
  where a folder moves up) and then move child by child, disk first.
  Members' drafts follow by path. The visibility confirm compares each row
  at its real landing place: what merges into a shared folder takes its
  share and is listed.
- **Embeds follow their embedder** (audit S5; Jason: an embed "should not
  show it anymore as technically it does not have permission"). A folder
  share no longer lowers the own level of what its pages, drawings and
  notes embed. **Migration 0208** keeps the embed edges (`node_embeds`, by
  triggers on `pages.doc`, `draws.file_refs` and a note's markdown) and a
  derived `nodes.embedded_level`: an embed is read through a shared
  embedder, transitively, only while that embedder is. Unshare, move out,
  delete the folder or take the embed out, and the access goes; nothing's
  own level moves. `nodes_viewer_read` reads own level OR inherited share
  OR embedded level (still a same-row check); the reader checks, the
  client-exposure checks, the page text folding and the tree's `level`
  (with `embedded`) follow; the client thread does not. Accept and saves
  lower embeds only to the item's own level. The visibility refusal lists
  `alsoEmbeds` (from, to and type) instead of the unreleased
  `alsoLowered`; an embed opens any workspace item it names (Jason: a
  shared folder shares everything in it), never an admin-only kind. An
  Accept into a shared folder lists what its bundle embeds too. The agent
  tools that write note and page content say it. Page, note and drawing
  saves retry once on a lock clash, then answer 409 "try again". The
  nightly `share-drift` sweep repairs edges and embedded levels too.
  Review fixes: an unshare closes a loop of embeds; a drawing embeds what
  its published scene places (a draft opens nothing); an embed opens an app
  for reading only; the Access control, access_get and the rows say what
  an item is read through (readThrough, embedded) and floor at it; the tree
  confirm counts every embed a change opens (embedsTotal, in seen) and asks
  when only embeds change; Accept lists what its bundle opens even at the
  folder's own level; a member's note save checks every media id.
  Measured: 0208 takes about 15 s on a 212,000-row brain (10,000 pages,
  20,000 notes, 180,000 edges); the largest live brains are about 100
  times smaller.
  Existing data: items lowered by earlier folder shares keep their level;
  nothing is raised.

## 0.232.360: folder system audit fixes

From the folder system audit of 2026-09-30 (dev brain, "AUDIT: Universal
folder system, phases 1 to 5") and a second audit's review.

- **Nothing changes who can see an item without asking.** Accept in place
  now checks the share of every folder its items land in (the item and its
  bundle, the legacy Files folder too, for a reviewed and an admin's own
  Accept) and answers 409 `visibility` with the list until
  `visibilityConfirmed`; the client-level confirmation and the embeds
  follow the level the item is read at. The Files screen's move, copy and
  new-file routes, uploads, and the agent tools `file_move`, `file_copy`,
  `folder_move`, `folder_copy`, `file_create` and `file_upload` ask the
  same way (`confirm`). `tree_folder_update` declares `confirm` (over MCP
  it could never go ahead), and a test pins that every tool reading it
  declares it. A confirm may carry `seen`; a different change by then is
  asked again. The refusal also lists the embeds that go down with it
  (`alsoLowered`).
- **Migration 0207**: a shared folder deleted by any writer leaves no share
  behind; an unshare can no longer race an insert into the folder (a share
  lock in the triggers for rows under shareable roots, always taken before
  row locks, with a 10 second wait; a conflict answers "busy, try again");
  the share refresh skips brains with no shared folder. A nightly `share-drift` sweep repairs and reports any row read at
  a share its folders no longer give.
- **Files folder tools and operations refuse another kind's folder** (a
  notes folder deleted through them left its notes behind with their
  share), a kind root and an Auto-filed folder.
- **A member's tree never reveals a folder the member cannot see** (naming
  an own folder like a hidden one showed its name, look and id); a member
  keeps at most 500 folders per kind; the tree counts children in one pass
  (it was quadratic) and pages drafts like items. A member's folder holding
  a submitted draft stays put until the review is done.
- A copy into a shared folder asks too (copies take the destination's
  share, never the shares inside the source).
- Agents can make and move Recall folders (`tree_*` with kind `recall`).
- Notes, drawings, files and Files folders report the share they inherit
  (`inherited`; folders also `share`), so screens show the level an item is
  read at.
- Smaller: folder renames and moves re-check on locked rows; a combined
  folder update checks its share before writing anything; a Files
  delete-lift refuses over untracked files before moving anything; a
  forged tree cursor restarts at the top; an app in a client-shared folder
  counts as a client app for the client-sourced rules.
- Tests: the viewer DB tests no longer race on the cluster-wide viewer
  roles, and the two client byte-total tests share a lock; a full
  `packages/content` run is green 3 of 3 on a fresh database.

## 0.232.356: client v0.6.184 (folder system and Recall v2 screens)

- Pairs the client at jackdaw v0.6.184. It brings the UI for the folder
  system, phases 2 to 5: one folder tree on every item screen, folder
  sharing with the visibility confirm, member and client trees, members'
  own folders and drafts in place, and the Accept dialog's "Where it
  goes" with a folder picker. It also brings the Recall v2 screens (the
  native map editor and Recall in the item tree, behind
  `features.recallV2`).

## 0.232.354: the universal folder system, phases 2 to 5

- **One folder tree for every item kind** (docs/folder-tree.md). Notes,
  drawings, tables, formulas, tasks, events, contacts and secrets join
  Files on the tree (phase 2); Apps' layout document becomes folder rows,
  with pins and opens in `item_marks` (phase 3). Agents get folder tools
  for every row-only kind.
- **Share a folder** with the team or clients: everything in it, now and
  later, is read at that level (phase 4, migration 0204). A tree write
  that changes who can see something asks first (409 `visibility` until
  confirmed); Accept, the Files routes and the Files agent tools did not
  yet (fixed after the audit, above). Access control says "Shared via" the
  folder. Members and
  clients browse read-only trees of what they may read; folder-shared items
  reach the member Library, the client's "Shared with you", redaction,
  images and apps; the owner's gates count folder shares. Clients comment
  on folder-shared items (migration 0205).
- **Members file drafts in place** (phase 5): private folders of their own
  inside any folder they see, new drafts and uploads filed there, a merged
  tree with their drafts and teammates' shared drafts. Brain folder renames,
  moves and deletes carry members' drafts along. **Accept claims in place**:
  a draft lands where its author filed it, the author's folders becoming
  brain folders; the admin may pick another folder.
- Migrations 0204 (folder sharing; the Recall root joins the folder depth
  check) and 0205 (the client thread on folder-shared items) run after
  main's 0201 to 0203. Pairs with jackdaw's folder phases 2 to 5.

## 0.232.352: the universal folder system, phase 1 (Files)

- **Files gets the folder tree** (docs/folder-tree.md): folders nest at
  most three levels (writers refuse or clamp; a deeper directory made on
  disk stays out of the brain), a folder's name is kept apart from its slug
  (the path label and the directory name), pins and opens live in the new
  `item_marks` table, and the tree pages 50 items at a time.
- **Auto-filed**: everything Mantle files by itself now lives under
  `files/auto-filed/` (assistant and Telegram uploads, exports, generated
  images, video, extracted images, sandbox exports, API docs), dated
  folders by month. On first start the file watcher moves an older brain's
  top-level machine folders there ON DISK and merges day folders into
  months (a clashing name gets `-2`). Operators: expect those top-level
  Files folders to move.
- Migration 0201 (`item_marks`, the folder depth check, added NOT VALID).
  (Entry added after the fact, by the folder audit.)

## 0.232.351: client v0.6.180 (whole client tier audit)

- Pairs the client at jackdaw v0.6.180, the client half of 0.232.350.
  Admins see and answer the client thread on drawings. A client's pictures
  load from the client routes in its own editor and in notes, sub-page cards
  make no admin call, and staff screens show no remote pictures from client
  text. Clients no longer read "admin" or "Library". A large client draft is
  saved again after a reload. Sign out from a neutral screen goes to the
  client sign-in. The storage card shows what client apps' databases hold.
  The Informational switch shows on team and client apps only.

## 0.232.350: whole client tier audit fixes

- **Client-level apps run the client tool rules for every runner**: an
  admin's or a member's run of a client-level app can no longer read team
  or admin data into a database every client reads (audit L1).
- **App databases are bounded**: 256 MB a file (`APP_SQL_MAX_DB_MB`), 8 MB a
  reply, one statement at a time per caller; server error text never
  reaches an app (I1, L4).
- **Client app exports** index at retrieval depth and commit at most every
  10 minutes; a Table that holds rows clients wrote stays client-sourced
  after its app is raised or its export removed (I2, I3, migration 0199).
- **Access log upkeep**: reads sampled once a minute, no audit row per
  client broker call, a 90-day sweep (I4). App write tools are owner only
  (I8).
- **Give back** reads absolute brain URLs as references (L2). Deleting a
  client login deletes its comments; its log rows read "Removed client"
  (I5). A trigger refuses any role change to or from client (migration
  0200). Race tests for the client caps (I7). A client's embed refusal no
  longer names the Library (U6).
- Roll notes: update-prod.md, "Rolling to v0.232.350".

## 0.232.349: the notes behind the top facts get a passage

- **Retrieval reads the note a matching fact came from.** A fact is one
  sentence, so it matches a question far better than a whole passage does.
  Now up to 3 of the top facts' source notes that have no passage in the
  context get their closest passage, inside the same chunk_limit (empty
  slots first, then the weakest passages make room). The memory limits are
  unchanged; one small extra query per turn, no model call. The average
  context grows about 10% (slots the passage cutoff used to leave empty now
  fill). LoCoMo at the default limits, same ingest: 84.0% to 85.0%,
  retrieval misses 123 to 98, multi-hop evidence reach 46.5% to 55.3%.
- **Benchmark: `--snapshot` and `--retrieve-only`.** A run can keep each
  conversation's ingested database and later runs answer on a copy of it,
  so a retrieval change is measured without extraction noise and without
  paying for extraction again. `--retrieve-only` measures evidence reach
  with no answer calls. See docs/benchmarks.md.

## 0.232.348: client v0.6.179 (client logins C6)

- Pairs the client at jackdaw v0.6.179, the client half of 0.232.346/347.
  Clients get Apps beside Shared with you and My requests: the apps an admin
  set to client level, run in the sandbox. An informational app says so to
  members and clients; an admin marks an app informational on its page. The
  admin's client thread panel shows only the client thread.

## 0.232.347: C6, released

- The release of 0.232.346 (client apps and finish). The 0.232.346 tag built
  no image and published no contract: one route test warmed its route
  imports in parallel, which raced its auth mock in CI. The imports now run
  one at a time. No product change.

## 0.232.346: client apps and finish (client logins C6)

- **Clients run apps set to client level** (`/api/client/apps`, the frame,
  the tool and db brokers; the member routes' twins): read AND write, with
  every call logged with the client login. Never a team, admin or public app
  (the same 404). The frame ticket carries the client's session epoch, so End
  sessions stops a running app at once. App tools for clients: only the
  client read tools (redacted), declared by the app and held by a client-level
  group; no requiresConfirm, spending or owner-only tool.
- **Apps are shared workspaces** (Jason, 2026-09-30): members write apps at
  team AND client level, clients write client-level apps, unless an admin
  marks the app informational (`dataReadOnly`, migration 0198; owner PATCH
  /api/apps/:id). Only admins create or change apps.
- **Client-written app data counts for the lowering guard**: a table exported
  from a client-level app is client-sourced.
- **Finish:** an accepted item carries nothing from the live node to its
  author (tables and drawings redacted too, live summary, tags and app link
  dropped); the member files route serves an accepted file under its accepted
  name; `?scope=client` on the owner comment route; chat reply images point at
  the reader's own file route or are dropped. Docs: security.md 5a,
  access-levels.md 8, sharing.md 4a, member-logins.md 14, client-logins.md 10.

## 0.232.345: the benchmark judge always gets its verdict out

- **No more cut-off verdicts.** The benchmark's judge sometimes stopped
  before writing its CORRECT/WRONG label, which counted a right answer as
  wrong (7 of 762 in one run). It now has room for a long reply and asks once
  more when no verdict can be read.

## 0.232.344: client v0.6.178 (client logins C5)

- Pairs the client at jackdaw v0.6.178, the client half of 0.232.342 and
  0.232.343. Clients get My requests (their pages, notes and uploads, with
  Submit, Recall, the Returned banner and the review talk) and a comment
  thread on every item shared with them. Members get Client requests in
  their one list and the thread on client-level Library items. Admins get
  the thread on client-level items, and Team admin > Clients shows client
  comments and client storage. Threads are paged and show no remote images;
  a client never reads the word "admin".
- A client's item a reviewer holds answers in the client's words ("a
  reviewer"), never "admin".

## 0.232.343: client tier audit fixes (C2 to C5)

All findings of AUDIT: client logins C2 to C5 (leak paths 7, integrity 6.5,
UI 7 of 10; no Blockers). Migrations 0195, 0196, 0197.

- **An accepted item is redacted for its author.** A reviewer's edits made
  after Take over no longer show a client (or a member) the titles of items
  above their level; search, a held item's title and an accepted file's name
  come from the snapshot, not the live item.
- **The client chat's tools are fixed in code.** A client turn gets only the
  client tools plus read_result, whatever the tool groups say; an agent
  changing a group below admin goes to Pending; the reconcile resets
  client-read.
- **The lowering guard checks the target.** In a turn that read
  client-written text, every write to an item at client or public level,
  and every lowering, waits in Pending; every write tool is classified (a
  sweep fails on a new one). The mark lasts 24 hours per conversation,
  follows nodes the turn creates, and scans every id. Client requests stay
  out of the corpus map. The MCP surface is documented as not gated.
- **Abuse limits.** 100 comments a day per client login (a ledger), 1000 per
  thread, paged threads; page and note text count toward the 200 MB and 5 GB
  client limits (500 KB a page, 50,000 characters a note); an 8 MB JSON body
  ceiling (64 KB on auth routes); the item cap takes the quota lock; give
  back checks the client limits; client_request_create counts a ledger.
- **Admins see clients' storage and comments**
  (`/api/team-admin/clients/storage`, `/comments`, delete a client's
  comments); the total is `MANTLE_CLIENT_SPACES_TOTAL_BYTES`.
- A deleted client's item keeps the Client badge and the client-level
  confirmation at Accept.

## 0.232.342: client drafts, requests and comments (client logins C5)

- **Clients write their own pages and notes and upload files** in their own
  space, submit them for review and recall them (`/api/client/space*`), with
  My requests as one list (`/api/client/items`) and their accepted items
  (`/api/client/accepted/:id`). Lower caps than members: 20 MB a file,
  200 MB a client, 50 MB a day, 500 items, 10 submissions a day, 50
  waiting, and 5 GB for all client spaces together.
- **Members read clients' submitted items** as Client requests (decision
  5 B), read only, through row security that needs a member's own request.
- **Comment threads on items shared with clients** (decision 8): the team,
  admins and every client login read and write them. In a client's own
  space the client reads only the reviewers' comments and their own.
- **An item accepted from a client counts as client-written** for the
  lowering guard, even after the client login is deleted.
- Migration 0194. See docs/client-logins.md section 9.

## 0.232.341: memory benchmark experiments

- **Benchmark runs can change retrieval limits.** `bench:memory
--memory-config='{"chunk_limit":20}'` runs with the retrieval limits a
  real brain's agent carries, so a setting that scores better can be applied
  to a brain as it is.
- **The benchmark's answer prompt may infer.** The default answer prompt now
  reasons from what the memory says ("would she...?") and answers "not in the
  memory" only when nothing in it bears on the question; the strict prompt of
  the first runs stays available as `--answer-prompt=strict`.

## 0.232.340: memory benchmark fixes

- **Big benchmark results no longer crash the run.** With every answer's
  context saved, a conversation's result runs to megabytes; handed over on
  stdout it was cut off when the child exited. It is now written to a file,
  and one failed conversation is logged and skipped instead of ending the run.
- **The evidence check counts only what retrieval brought.** The corpus map
  lists every note title, and a benchmark brain has only a few dozen notes,
  so every answer-holding session always looked "found". The check now reads
  the retrieved blocks only.

## 0.232.339: the memory benchmark says why an answer was wrong

- **Each benchmark answer keeps its evidence.** `bench:memory` now saves
  the exact memory context every answer was given, checks whether the
  conversation sessions that hold the answer reached that context, and
  notes when the answer said the memory lacked it. The report splits wrong
  answers into retrieval misses (the right session never arrived) and
  answer misses (it arrived; the answer was still wrong), with evidence
  recall per question type. See docs/benchmarks.md.

## 0.232.338: client v0.6.177

- Pairs the client at jackdaw v0.6.177, the client half of 0.232.334 (one
  item list for members and admins). Every list screen uses one list kit
  with the state as a pill: the admin lists show private items beside the
  brain's (no Brain / Private switch), the member workspace is one list,
  and a client's "Shared with you" is the same list as every other screen.

## 0.232.337: client v0.6.176

- Pairs the client at jackdaw v0.6.176, the client half of 0.232.336
  (client logins C4). A client opens a chat dock from "Shared with you" and
  talks with the client-responder: the thread polls every 3 seconds while a
  reply is on its way and every 30 seconds while open, never while closed;
  a refused send says why in plain words (chat not open, too fast, today's
  limit). Team admin > Member chats filters All, Members or Clients and
  marks client rows; Requests marks a request from a client; Team admin >
  Clients shows each client's chat use today against the caps.

## 0.232.336: client logins C4, client chat

A client chats with the brain's client-responder in the client portal. Pair
it with jackdaw v0.6.176 (the client chat dock, a Clients filter on Member
chats, each client's chat use in Team admin > Clients). No migration.
Operator guide: docs/client-logins.md section 8.

- **Every brain gets client-responder, at client level.** The system
  manifest ships the agent and its `client-read` tool group at client level:
  fresh installs at onboarding, existing brains on the boot reconcile. No
  setup step. The reconcile converges `client-read` back to client; the
  agent's level stays the admin's.
- **The chat reads what the portal shows.** `client_shared_list`,
  `client_shared_search` and `client_shared_open` serve the portal's
  redacted items ("Private item" for anything a client may not read); the
  client's own drafts through `my_items_list` and `my_item_open`; no
  brain-wide search and no retrieval context (their chunks, facts and
  summaries were built from text that can name team items).
- **Client level, twice.** The agent must be exactly at client level (the
  route and the engine refuse any other), and the whole turn also runs
  inside `withViewer('client')`. The member chat now takes exactly a
  team-level agent. A spilled tool result is readable only by the client or
  member turn that wrote it.
- **Requests.** `client_request_create` files a "from client" request in the
  Requests queue (3 per message, 10 a day), extract-exempt until an admin
  acts; the admin's reply reaches the client's thread.
- **Client-written text cannot lower anything.** In a turn that read a
  client request or a client's thread, `access_set` to client or public, a
  share link or `email_page` with a link waits in Pending. Delegated
  children share the mark.
- **Owner-only tools refuse a missing surface.** They run only for the
  owner's web and Telegram turns and the owner paths that name themselves
  (MCP, runs, delegated children, approved pending calls, the dev console);
  a team or client turn, or a caller with no surface, is refused. A
  sweep pins the owner-only set and every owner call site.
- **Caps and queue.** The member caps per client login, taken from the turn
  ledger when queued; client turns run on their own queue (`mantle.client`),
  one per login at a time, `MANTLE_CLIENT_TURN_CONCURRENCY` (default 2). A
  turn queued before a sign-out, End sessions or Disable never runs.
- **Admin.** `GET /api/team-admin/clients/usage`: each client login's chat
  use today against the caps.

## 0.232.334: client v0.6.175

- Pairs the client at jackdaw v0.6.175, the client half of 0.232.333 (the
  C2/C2b audit fixes). The client portal never shows a summary, shows tables
  as the grid only, opens readable mentions in place and offers embedded
  files as downloads, refreshes on each poll, and uses the site name, never
  the peer name. Sign-in and invite pages read the code from the fragment
  (old `?code=` links still work), strip it at once and send no Referer;
  on a split-origin address client sign-in says it is not available. Team
  admin > Clients previews a sign-in sender and its Sent folders before it
  is chosen, shows delivered, failed, cap skips and whether an email worker
  runs, asks before a new link revokes an open one, and closes the link
  dialog only on Done or Copy. Member chats and accepted items name a
  client as a client.

## 0.232.334: one item list for members and admins

The brain side of the item-list alignment: a member's screen for a kind and
an admin's brain lists can now show everything the reader may see in ONE
list, each row with a small state pill, instead of hiding items behind
source switches. The jackdaw screens follow. Operator notes:
docs/member-logins.md section 13.

- **`GET /api/member/items?kind=&q=&state=&page=`.** A member's own items
  (with the ones an admin took over), teammates' shared drafts, the Library,
  and their accepted items above the Library's levels, merged newest first.
  Each row names its `source` and wears its `pill` (`private`, `draft`,
  `submitted`, `returned`, `with-admin`; brain rows none). Every source is
  read under its own rules exactly as its own route reads it; the route only
  merges. `state` narrows by pill, `brain` or `by-me`, pushed into each
  source's own query, so paging and `total` stay exact. Pages stop at 100.
- **`?state=brain|private|all` on the admin lists** (`/api/pages`,
  `/api/notes`, `/api/tables`, `/api/draws`, the files root and Recent).
  `brain`, the default, is the list as before. `all` merges the acting
  admin's own private items in the list's sort order as
  `AdminPrivateListRow` rows; `private` lists them alone. None under a tag,
  in a sub-page level or outside the files root.
- **Contract:** `MemberItemRow`, `MemberItemsPage`, `MemberItemSource`,
  `MemberItemPill`, `AdminPrivateListRow`; `MEMBER_ITEM_FILTERS` and
  `ADMIN_LIST_STATES` in `@mantle/client-types/member-kinds`; space rows
  carry `createdAt`.

## 0.232.333: client logins, fixes from the C2/C2b audit

Every finding of the C2/C2b audit (2026-09-29, 28 findings) is fixed. Pair
it with jackdaw v0.6.175: new sign-in and invite links carry the code in the
fragment, which only that client reads. Migration 0193. Operator guide:
docs/client-logins.md.

- **No summary reaches a client (B1).** The client list and reader no longer
  send `summary`, which the extractor wrote from the unredacted page text.
  Client and public pages now store only text their level can read: embeds
  the level reads, and "Private item" for mentions, links and child cards of
  anything else. A level change re-folds that text by SQL only (no
  extraction). Summaries and chunks refresh at the next commit.
- **Client tables are the grid only (B13)**, and cell refs to items a client
  cannot read show as "Private item". Every refused reference is hidden
  (external images too); scheme case and own-host URLs no longer slip past
  the redactor; readable labels show current titles; the drawing SVG drops
  links to hidden items and is rate limited (B25).
- **Members open public items by id again (B10).** A public item is open to
  anyone. The Library list stays team and client.
- **Email codes (B2, B3, B17 to B21).** Send caps are per email plus address
  (3 an hour, 5 a day), 20 a day per login (an address the client signed in
  from before is exempt), 200 a day brain-wide; IPv6 counts by /64. Every
  send records its outcome; Team admin > Clients shows delivered, failed,
  the last failure, cap skips and whether an email worker runs (codes are
  off without one). Verify does the same work on every branch. Codes are
  stored as an HMAC; open codes at deploy stop working. A plain-SQL
  `client-codes-reap` sweep clears old rows and addresses.
- **The sign-in sender (B4, B19)** is previewed before it is chosen, refused
  without a Sent folder, and choosing None or another sender restores the
  folders it excluded. Mail sync skips code mails and replies to them, and
  blanks sign-in link codes in ingested mail.
- **Sign-in links (B11, B12, B14, B15, B16).** No brain-wide failure cap
  (Jason's decision); the per-address cap stays. Links and invites use
  `#code=`; the Caddy log drops codes and Referer, and the sign-in pages
  send `Referrer-Policy: no-referrer`. Disable and End sessions revoke open
  links and codes. `/api/auth` POSTs refuse non-JSON (415) and cross-site
  (403) requests. Audit rows record the address Caddy saw.
- **Sessions (B23, B24).** Client asset tokens live 10 minutes; a client's
  Sign out ends all its sessions; `clientLoginActive` needs the epoch.
- **Restore (B22)** revokes open client links and codes and lists client
  logins. **Roster and authors (B26):** clients carry their role and are
  never shown as team members; Add client refuses an email the contact does
  not own.
- **Tests (B6, B7, B8, B18, B28).** Real byte routes driven with a client
  token, the thumbnail branch, row-lock races, the code queue end to end,
  and two flaky or order-dependent tests fixed.

## 0.232.332: memory dates from the document, and faster extraction

- **Facts start on their document's date.** A fact that is not an event
  (someone's job, a thing they own) used to start on the day it was
  extracted, so everything imported from years back looked brand new and
  outranked its own dated events. It now starts on the source's date: an
  email's sent date, else when the note was made.
- **Relative dates land on the right day.** The extractor now works
  "yesterday", "last Saturday" and "two weeks ago" out from the date the
  document was written, instead of stamping the event with that date. A
  vague time ("last week") is written against that date instead of guessed
  to a day.
- **Extraction makes fewer embedding calls.** A note's entity names are
  embedded in one call instead of two per new name. A provider key's
  throughput is capped under steady load, so fewer calls means faster
  extraction: 30% fewer calls and about 10 to 20% less time on the benchmark
  conversation, with the same facts and links.
- **Benchmark harness:** `--ingest-only` (extract, ask nothing, about $0.03
  per LoCoMo conversation) and an event-loop delay reading per run.

## 0.232.331: duplicate writes answer 409 again

- **A duplicate now answers 409, not 500.** Drizzle wraps every Postgres
  error from its query builder: the message is only "Failed query: ...",
  and the error code sits one level down, on `cause`. Code that looked for
  "duplicate key" or a constraint name in the message, or read `.code` off
  the top, never matched. So creating a login with a taken email, a key
  with a taken label, or an agent, skill, tool, tool group, worker group,
  heartbeat, model pool entry, docs collection, file or folder with a taken
  name answered 500 instead of 409.
- **Folder races no longer fail the call.** Nine "create the folder unless
  a parallel call just did" paths (generated images, video, API docs,
  sandbox exports, member review, folder paths) meant to ignore the
  duplicate and carry on. They threw instead.
- **The rfc_message_id backfill counts a duplicate as a collision** again,
  instead of logging it as an error.
- One shared check in `@mantle/db` now: `isUniqueViolation(err)`,
  `pgErrorCode(err)` and `pgConstraint(err)` walk the cause chain. The
  three private copies are gone. A database test pins what drizzle throws,
  so an upgrade that changes the wrapping fails there first.

## 0.232.330: memory benchmarks, and entities no longer lost to a race

- **A benchmark harness for the whole memory path.** `pnpm -C server/api
bench:memory` runs LoCoMo and LongMemEval through the real brain: each
  conversation goes into its own scratch database as dated notes, the
  shipped extractor processes them, the responder's retrieval answers each
  question, and the published judges grade it. Manual runs only, with a cost
  estimate and a hard spend cap. First smoke run (one LoCoMo conversation,
  20 questions): 80%, at about 5.4k tokens of context per question.
  Runbook: docs/benchmarks.md.
- **Parallel extraction no longer drops entity links.** When two documents
  being extracted at the same time both named a new person, the second one
  lost its link to that person (a unique-violation handler never matched
  the wrapped database error). It now reuses the entity the first one
  created. The benchmark found it: 5 speaker mentions across 19 notes.

## 0.232.329: client v0.6.174

- Pairs the client at jackdaw v0.6.174, the client half of 0.232.328 (old
  client links retire). Team admin > Shared links lists the retired client
  links under the live ones: each item, its level now, how often the old
  link was viewed and when last, and when it retired, with a pointer to
  Clients to add the people who used them. A retired link has no Copy and
  no open action: it answers "Sign in as a client" now.

## 0.232.328: client logins, phase C3 (old client links retire)

Before client logins, "client" meant "anyone with the link". Clients sign in
now (C2, C2b), so the old links retire (decision 4 A).

- **Migration 0192** revokes every link on an item at client level, an
  expired one included, and marks it `settings.retired = 'client'` (a link
  revoked earlier without the mark gets it too, keeping its revoked date).
  Every item keeps its level; links on items at other levels are untouched.
  On every box counted before the roll to 323 there were no such links.
- **/s answers an old client link with 410 "Sign in as a client"**: no item
  title, a Sign in button to `/client-signin`. The public link routes never
  serve a link on a client item, even one the migration did not reach, and
  a retired link stays retired if its item later leaves client.
- **Every link is public**: a folder or page link shows public items only
  (`linkLevels`).
- **Shared links** (Team admin) lists the retired client links, without a
  token: title, level now, views, last view, retired date.
- From C2b: `GET /api/auth/client-code` fails closed (codes off, never a 500) when the sender cannot be read; the code routes join the public
  session sweep.

## 0.232.327: keyword search finds the rare words in a chat question

- **The keyword half of hybrid search works on real questions.** It used to
  need a passage that held every word of the message, so it matched almost
  nothing on a chat turn (4 of 35 recent turns on dev). It now searches the
  rarest words of the message, ORed, and ranks the rows that hold the rarest
  ones first. On the same turns: 33 of 35 get keyword hits, and a task id
  buried in a long question now ranks its passages first. Applies to the
  responder's automatic passages and to the `search` and `search_chunks`
  tools. No model call; a short query of common words keeps the old
  behaviour. Idea from the Hindsight memory engine's term selection.

## 0.232.326: client v0.6.173

- Pairs the client at jackdaw v0.6.173, the client half of 0.232.324 and
  0.232.325: sign-in by an emailed code. /client-signin without a link asks
  for the email, then for the 8-digit code (paste friendly), with the same
  neutral words for every email ("If this email has a client login, we
  sent it a code"), Send a new code and Use a different email. The option
  shows only when the brain sends codes; otherwise the page says to ask the
  admin for a sign-in link. /login has a quiet line for clients. Team admin
  > Clients has a "Sign-in codes by email" card: pick the sender (or none),
  > see the sent folders kept out of the brain, and a banner when the daily
  > limit is reached.

## 0.232.325: client email codes, asking again

- **Asking again no longer strands the mailed code.** A browser that asks
  for a code again ("Send a new code", a double click) keeps its request
  id, so the code already in the inbox still works there; no second mail
  goes out while it is open. Once that code is used, dead or expired, the
  same browser gets a new one. Found by the jackdaw C2b build: before, the
  second request set a new request id and the client was stuck for up to
  10 minutes.
- **One browser, two emails.** "Use a different email" gets a code for each
  email, and each code redeems only with its own email. A wrong email finds
  no code (it no longer costs another email's code a try).

## 0.232.324: client logins, phase C2b (email sign-in codes)

A client who has no sign-in link can ask for a code by email, when an admin
has chosen a sign-in sender (Team admin > Clients). Codes stay off until then.

- **No oracle.** `POST /api/auth/client-code { email }` answers 200 with a
  fresh request cookie for every email and every body, and does the same
  work each time: it only queues the request. The email-sync worker looks
  the email up, applies the caps, stores the code and mails it (plain SMTP
  from the chosen account: no agent, no LLM).
- **The code.** 8 digits, 10 minutes, one use, 5 wrong tries counted in the
  database, stored only as SHA-256 of the request id and the code, and
  tied to the browser that asked: `POST /api/auth/client-code/verify` needs
  that browser's request cookie, so a forwarded code opens nothing. Every
  failure is the same 401. Success sets the 30-day client session.
- **Limits.** No new code while one is open for the same email and address;
  5 codes a day per email and address, 10 an hour per email, 200 a day for
  the brain (then nothing is sent and Team admin says so). Failed tries are
  limited per email plus address; there is no brain-wide failure lockout.
- **Codes never enter the brain.** Choosing a sender leaves its sent-mail
  folders out of mail sync, and every code mail carries a Message-ID marker
  that the sync skips in any folder (a provider's All Mail too).
- Migration 0191 adds `request_ip` and two indexes to `client_signin_codes`.

## 0.232.323: client v0.6.172

- Pairs the client at jackdaw v0.6.172, the client half of 0.232.322 (the
  C0/C1 audit fixes). The app shell keeps failing closed when /api/shell
  fails, but now retries by itself (2, 4, 8 s, then every 15 s), treats an
  offline probe as failed, and offers Sign out on every neutral screen.
  "What clients see" acknowledges by the fingerprint of the whole set,
  shows "New since checked" only after a check, names old links above an
  item, and never shows the title of an item outside the brain. The Access
  popover can revoke an old client link on the item (it stays at Client),
  names old links above it, and keeps the old copy on brains before C1.
  Shared links reads each link's level from Team admin and hides Copy on
  old client links. The review dialog shows the author's role, starts a
  client's item at Team, and at Client or Public asks for a tick on every
  item that goes down. Reset password shows for admin and member rows only.

## 0.232.322: client logins, fixes from the C0/C1 audit

Every finding of the C0/C1 audit (2026-09-29, 32 findings, none a leak to a
client) is fixed. Migrations 0189 and 0190; 0186 and 0187 gain a lock
timeout.

**Roll note (boxes on v0.232.315).** 0186 to 0190 land together. No manual
step. Admins will see: the Access popover with no link box at Client, level
badges in Shared links, the "What clients see" tab, needs-you notices, and
the share tools refusing a client item (`client-links-retired`). Read-only
counts before a roll: `scripts/client-level-counts.sql`. Rollback floor:
never below v0.232.318 once any client login exists (older images treat
every role that is not member as an admin); from this updater on, a roll
below it is refused while client logins exist (`MANTLE_ALLOW_BELOW_CLIENT_FLOOR=1`
overrides). The roll that brings this release still runs the old updater.

- **Restore works again (A1).** `scripts/db-restore.sh` restores into a
  pristine database. Before, the init script's `auth.users` (without
  `session_epoch`) made pg_restore skip the table: every login and the role
  CHECK were lost while the script said "Restore complete". It now exits 2
  when logins, the role CHECK or the row rules for nodes, agents and tool
  groups are missing, and prints every pg_restore error.
- **Client and public are siblings (A5).** The client role reads client
  items, agents and tool groups only (0189). A client scope never runs
  public-level work and a public scope never client-level work: refused
  (`ViewerLevelConflictError`, HTTP 403 `level-conflict`), never widened. An
  agent holds a tool group only at a level it reads.
- **Client role narrowed (A27).** `mantle_brain_id()` runs for the viewer
  and space roles only; the client role reads no embedding config and only
  `user_id, preferences` of profiles. A `read_result` spill carries its
  writer's level; a reader below it gets not found.
- **A client's items stay private (A17).** A database trigger refuses
  sharing a client's space item with the team.
- **Logins name their role (A14, A15, A16).** `auth.users.role` has no
  default (0190). Token refresh rotates admin and member bearers only.
  `withSpace` refuses a space that is not the login's own, and a disabled
  login. Admin password reset refuses a client or unknown-role target with
  400 `not-a-password-login` (member resets stay).
- **"What clients see" (A7, A8, A23, A24, A11).** Acknowledged by a
  fingerprint of every client item (409 `report-changed` when the set moved),
  so a brain with more than 2000 client items can be acknowledged. A ref to
  an item outside the brain shows no title. Email hints count finished
  sends only (to, cc, bcc, 400 days, indexed). Drawings and tables are
  scanned for refs. Old live links above an item (a client folder holding
  it, a client page embedding it) are named, here and in the Access
  popover (`oldLinksAbove`, `openLinkLevels`).
- **Links (A9, A10, A12, A18, A19, A20, A21).** "Include sub-pages" skips
  client sub-pages in one transaction. A client embed that goes public with
  its page is called out in the tool answer. Setting client on an item
  already at client keeps its old link. `/api/team-admin/shares` carries
  each link's level. `email_page` with `includeLink` on a client page is
  refused before sending. A revoked client link is marked
  `retired = 'client'`. The refusal tells a model to ask the owner.
- **Accept (A6, A22, A28).** The review queue names the author's role. The
  Accept preview lists the embed closure; accepting a client's item at
  client or public needs every going-down item ticked (`confirmedIds`), on
  the review path and after Take over. The confirm copy is right at public.
- **The admin shell survives a broken part (A13).** `/api/shell` answers
  200 when preferences, the pending count, onboarding or the asset token
  fail; member and client shells likewise for their brand.
- **Tests (A3, A4, A31).** Session-reading public routes are driven for
  every role from one table (`public-session-routes.ts`) with a completeness
  check; a fast unknown-role check; a real team-delegation DB test;
  non-circular client grant facts; CI fails when a database test URL is
  missing; the admin-space count no longer races client submissions.

## 0.232.321: client v0.6.171

- Pairs the client at jackdaw v0.6.171, the client half of 0.232.320: the
  client portal. A client opens the sign-in link, types their email and
  lands on "Shared with you": the items at client level, newest first, by
  kind, with read-only viewers and downloads. A reference the client may
  not read shows as plain "Private item". The client chrome shows the brand
  name only, with Sign out and Sign out everywhere; the portal polls, so an
  ended session goes to sign-in on the next poll. Team admin > Clients adds
  client logins, issues sign-in links (shown once, with copy), revokes
  them, ends sessions, disables and deletes; Add client and Issue sign-in
  link stay disabled until "What clients see" is acknowledged. Settings >
  Logins shows the role Client. The member Library marks client items with
  a Client badge.

## 0.232.320: client logins, phase C2 (client logins and the portal, read)

Clients can now sign in. An admin adds a client login in Team admin >
Clients and hands the client a sign-in link. A client reads the items set to
client level, and nothing else.

- **Client logins and sign-in links (migration 0188).** Add client and Issue
  sign-in link are refused (409 `report-not-acknowledged`) until an admin
  has acknowledged "What clients see", and again once a new item goes to
  client. A client login is made with role client and a password nobody
  knows: password sign-in, a mobile bearer and pairing never open it. A
  sign-in link lives 72 hours, is one use, is stored only as its SHA-256,
  and asks the client to type their email as a check; a new link revokes
  the older one. `POST /api/auth/client-link` answers every failure with
  the same 401 and is rate limited per address and, on failures,
  brain-wide. End sessions, Disable and Delete are the users routes.
- **Client sessions last 30 days**, bound to the login's session epoch. A
  client cookie that claims to last longer is refused.
- **Deny by default.** A client reaches only the routes in
  `CLIENT_ROUTES` (`GET /api/client/shell`, `shared`, `shared/:id`,
  `files/:id`, `draws/:id/svg`); every other route refuses it, and admins
  and members are refused on these. `client-sweep.test.ts` and
  `role-sweep.test.ts` drive every route.
- **The client portal, read only.** "Shared with you" lists the items at
  client level, read at the client level. A reference in a page or note to
  something a client may not read shows as "Private item" with no target;
  an embed of one is left out. Client answers carry no staff or author
  names. The client polls; there is no live stream for clients.
- **Members see what clients see (decision 6).** The member Library lists
  team AND client items; each row carries its level.
- **Mail gates (decision 10).** A client login's email passes the email
  gates only when the client is also a contact.

## 0.232.319: client v0.6.170

- Pairs the client at jackdaw v0.6.170, the client half of 0.232.318: the
  app shell knows three roles and fails closed (a neutral loading screen
  until the role is known, never the admin chrome by default; a client
  login sees a plain "client portal not available yet" card with Sign out).
  The Access popover says Client is "Signed-in clients (and the team)" with
  no link box (Public keeps its link). Shared links show each link's level
  and mark old client links. Team admin > "What clients see" lists every
  client-level item and records the acknowledgement.

## 0.232.318: client logins, phases C0 and C1 (the client level, dark)

No client login can be made yet (the users API refuses role client until
phase C2). What changes for an admin today: **client no longer means "anyone
with the link"**. It means signed-in clients, and public is the only level
with an open link.

- **Three login roles, fail closed (C0).** A login is an admin, a member or a
  client. The session code names each role; a role it does not know is no
  login at all (before, every role that was not member resolved as an
  admin). Every admin and member gate refuses a client with 403
  `client-login`. Password sign-in, an admin password reset, change
  password, a personal assistant and MCP consent refuse a client; a role
  change to or from client is refused. `role-sweep.test.ts` drives every
  route with a client login and with an unknown role. Contract types
  `LoginKind`, `LoginRefusedReason`, `LoginRefused`.
- **The client level in the database (C1, migration 0187).** The role CHECK
  admits client. The client role reads client items only, not public ones
  (decision 3), on every search arm. It reads agents and tool groups at
  client level and below only (the team role keeps every row), and holds no
  grant on logins (`mantle_brain_id()` is SECURITY DEFINER). The access
  matrix is per role. Proven on a copy of the dev brain: no leak on any arm,
  client searches 1 to 5 ms. The team-drafts read rule stops early now
  (it called the brain id once per hidden row).
- **No client links.** Setting an item to client removes its open link. A
  link on a client item is refused (`client-links-retired`) inside
  `createShare`, so `node_share`, `page_share`, `POST /api/shares`, the
  email link and the sub-page cascade all meet it. Old client links stay live
  until phase C3 retires them, and no re-sync moves their item. Turning an
  old client link off keeps the item at client. `/api/shares/all` shows each
  link's level. Contract type `ShareRetiredReason`, `SharedLinkRow`.
- **"What clients see"** (`GET /api/access/client-report`, `POST
/api/access/client-report/ack`, table `client_report_acks`): every item
  at client level, its old link and views, the addresses a page was
  emailed to, and the team or admin items it names. Adding a client (C2)
  waits until an admin acknowledges it. Contract types `ClientReport*`.
- **Client spaces.** `withSpace` takes its level from the login's role
  (client for a client). A client draft may name only its own items and
  client items. Accept of a client-authored item defaults to team; client
  or public needs `lowerConfirmed` (409 `confirm-level`). Give back after
  Take over checks the item at the author's level.

## 0.232.317: client v0.6.169

- Pairs the client at jackdaw v0.6.169, the client half of 0.232.316: a live
  "N waiting for review / N open requests" notice at the top of the rail, a
  toast when something arrives, the tab title "(N)" and a favicon dot, an
  opt-in browser notification (profile menu, per browser), and in the desktop
  app the dock badge, a dock bounce (macOS) or taskbar flash (Linux) until
  focused, and a native notification that opens the item.

## 0.232.316: admins are told what waits for them

- **"Needs you" live event.** Migration 0186 raises `needs_you_changed`
  (payload: the brain's owner id) from triggers whenever something starts or
  stops waiting for an admin: a member submits or recalls, an admin returns,
  accepts, takes over, gives back or discards, a login is deactivated or
  reactivated, a team request is filed, done, reopened or deleted. Saves,
  shares and edits never fire it. Notify-only: nothing listening starts LLM
  work (a test pins the two listeners).
- **`GET /api/team-admin/needs-you`** (admins only): the Review queue
  (submitted, left behind) and open requests as counts, plus the newest of
  each by title and author, never content. The owner live stream sends
  `needs_you` when they may have moved. Contract type `NeedsYou`.
- **Phone push** to active admin devices only (never a member's, a
  deactivated admin's or an unattributed device), once per arrival, title
  and member name only; follows the approvals toggle.
- The Requests badge counts with a count query (it stopped at 100).
- Scratch test databases get the access matrix grants, as migrate gives them.
- The client half (rail notice, toast, tab title and favicon, browser
  notification opt-in, desktop dock badge and bounce) ships in the next
  client release.

## 0.232.315: client v0.6.168

- Pairs the client at jackdaw v0.6.168: the Access popover says how many
  embedded items will be shared too before you confirm a lower level, and
  shows what went down with the item afterwards. Also the client halves of
  0.232.310 to 0.232.313 (agent delete keeps or deletes the conversation,
  onboarding purpose limit and Memory "Runs via" default).

## 0.232.314: embedding means sharing

- **An item's embeds follow it down.** Lowering a page, drawing or note below
  admin (the Access control, `access_set`, `node_share`, `page_share`, a share
  link, the accept level) is one admin decision for the item and what it
  embeds: images, files, drawings and child pages go down with it, in the
  same transaction. Nothing is ever raised, an embed already lower is left
  alone, and a kind that can never leave admin is reported (`stillAbove`).
  Answers carry `alsoLowered`. Folders keep their own rule: a folder's
  contents do not follow it.
- **Later embeds follow on save.** A new embed saved into a page, drawing or
  note below admin takes that level. One an admin raised on purpose stays
  raised.
- **Pages lowered before this release** get the same decision applied once
  per brain on first boot (a marker keeps it from running again).
- **Share links serve by level.** A page or drawing link serves an embed only
  at the link's level, so an embed an admin raised back to admin leaves the
  link.
- The Access popover says how many embedded items will be shared too before
  you confirm (client release after this one).
- `scripts/roll.sh` checks the updater's pre-roll backup line as one quoted
  phrase (it failed every check on a box whose updater takes the backup).

## 0.232.310 to 0.232.313: files, agents and onboarding

Tagged together with 0.232.314 (these releases were not tagged on their own).

- Deleting a folder no longer removes files on disk that the brain does not
  track.
- A file name is unique per folder, not per brain.
- Deleting an agent can keep or delete its conversation.
- Onboarding refuses an over-long purpose instead of trimming it.
- Model pool prices round, so onboarding cards stop showing float noise.

## 0.232.309: the client with the audit fixes and Take over

- Pairs the client at jackdaw v0.6.164: Take over and Give back in Team
  admin > Review and the Private view, "With admin" for members, the
  accepted snapshot notice, "Sign out everywhere" (account menu, and each
  login's Devices card in Settings > Users), member citation links that open
  from any source, the admin reply to a member's request, and the error
  states the audit listed.
- `scripts/roll.sh` no longer reads a fleet box's url as its stack dir when
  the box has no `stack` field.

## 0.232.308: final audit fixes for member logins, and Take over

Fixes every finding of the final member-logins audit (F01 to F31). Migrations
0180 to 0183. Roll web and api together, refresh compose (new env names), and
take the first roll with `scripts/roll.sh` (the box still runs the old
updater, which takes no backup). Never roll back below this release once
0183 ran without giving back or accepting taken items first.

- **PDF and drawing renders no longer carry a session (F01).** The render
  sidecar gets its own short `render` cookie for the acting admin and one
  node, set on the print origin only; every request to another origin is
  aborted, and `/print` sends a strict CSP. An outside image in an exported
  page used to receive the anchor's live session.
- **Take over (F07).** An admin can take a submitted member item (and its
  bundle) into their own private space, correct it out of the member's
  sight, then accept it into the brain (the extractor runs once, on the
  corrected version) or give it back with a note. The member sees "With
  admin" meanwhile. Every Accept now stores a snapshot for the author: a
  member reads what was accepted, never later admin edits.
- **The submitted bundle is frozen (F04).** Submit records the bundle and
  refuses unsaved bundle drafts; its items stay frozen until a decision, and
  Accept moves exactly that bundle.
- **Safe deletes (F03, F18, F21).** Purge and Discard delete only rows still
  in the space and lock like Accept; the purge keeps anything a shared or
  submitted item embeds; a deleted login's space is purged after 30 days
  and no longer counts as a member's; promotion to admin turns shared and
  submitted rows back into private drafts.
- **Sessions can be ended (F06).** A signed session epoch (0181) ends every
  session and bearer on password change, disable, role change, and the new
  "Sign out everywhere" (`POST /api/auth/logout {everywhere:true}`,
  `PATCH /api/users/:id {signOut:true}`). OAuth codes and web-token
  refreshes are claimed atomically; a login for an unknown email takes the
  same time; one login per contact is a unique index.
- **Member chat cost (F08, F09, F17).** A turn ledger at enqueue (0182) holds
  the daily cap, plus a daily token budget per login
  (`MANTLE_MEMBER_DAILY_TOKENS`), on a member queue of its own
  (`MANTLE_MEMBER_TURN_CONCURRENCY`). Member change requests are capped and
  reach no model until an admin acts. Member apps never call a built-in that
  spends. Member writes are rate limited and NUL-stripped.
- **Rolls (F02, F15, F16).** The updater takes a strict four-part backup
  before every roll and refuses the roll when it fails, then prunes old
  server and client images (never sandbox images). New `scripts/roll.sh`
  with the apps, sandboxes and app-db count guard.
- **Links and levels (F19).** A shared folder lists and serves only items at
  or below the link's level.
- **Smaller items.** `TeamRequest.loginId` (admins can reply to member
  requests), `used_private` backfilled, re-embed skips archive pages, a
  recovered team turn no longer sees its message twice, audit paths and
  my-space traces drop personal item ids, SECURITY DEFINER functions are
  not PUBLIC, `linked` removed from the member chat answer.
- **Tests and docs.** The team-agent level rule, the member realtime filter
  and the RLS owner check have tests that run in CI; drop-table tests use
  their own database; security.md, access-levels.md, member-logins.md and
  update-prod.md match the code.

## 0.232.307: the installer survives a dropped image download

- `scripts/install.sh` retries a failed `docker compose pull` three times
  (10s, then 20s). One reset connection to a registry used to abort the
  whole pull, and the `up` after it created only some services. If every
  attempt fails, the installer now stops before `up` and prints the exact
  command to re-run. A re-run is safe. The client image pull retries too.
- The owner UI step first checks that the server network (`mantle_default`,
  read from `docker-compose.client.yml`) exists. If it does not, the step is
  skipped with a clear message instead of compose's "declared as external,
  but could not be found".
- `scripts/install.sh --check` no longer calls Caddy's own HTTP to HTTPS
  redirect for the configured site address "not Mantle". It names it as the
  redirect. Other output is unchanged.

## 0.232.306: sandboxd negotiates the Docker API version

- sandboxd no longer pins Docker Engine API 1.43. Docker 29.0 and 29.1
  raised the daemon's minimum to 1.44, so every sandboxd call failed,
  `/healthz` answered 503 and a fresh install ended "Installation
  incomplete". sandboxd now asks the daemon's unversioned `/version` once
  and keeps 1.43 inside the range the daemon accepts (1.44 on Docker
  29.0/29.1). If Docker is not up yet, it asks again on the next call.
- `scripts/install.sh` preflight notes a raised Docker API minimum, since
  an older pinned `--image-tag` still carries the 1.43-only sandboxd.

## 0.232.305: Phase 6 compatibility fields removed

- The fields Phase 6 kept for one client cycle are gone (every box runs
  client v0.6.162 or newer): `TeamMemberActivity.tokenLastUsedAt`, the
  hub-app `modeChanged` (the answer is `{ appId, levelChanged }`),
  `membersEnabled` on `GET /api/users`, and the forum parts of the Team
  admin answers (upload badges and lists, `dashboardTags`, member `forum`
  and forum post paging). The unused frozen `Forum*` types leave
  `@mantle/client-types`.

## 0.232.304: client v0.6.163

- Paired with jackdaw v0.6.163: the client no longer reads the retired
  one-cycle fields (the hub-app `modeChanged` fallback and the forum badge
  types are gone).

## 0.232.303: member file links take an asset token

- The gate admits a member's `?at=` asset token on the member space byte
  routes (`/api/member/space/:id/bytes`), as it already did for admins.
  Another member's file is still a 404 in the token's own space, and a token
  from another brain is a 401.

## 0.232.302: client v0.6.162

- Paired with jackdaw v0.6.162. Team codes: the first Team admin tab is the
  Chat archive (contacts with old portal chat; Invite as member stays), the
  invite page takes invite codes only. Phase 7: a Keep private switch in New
  page, table, note, drawing and a Private upload; a Brain | Private switch
  on each list; private items open with Save version, Delete and Accept into
  brain. The client pins the contract at 0.232.301.

## 0.232.301: team codes retired (0178) and admin private items (Phase 7, 0179)

- Migration 0178 drops `contact_team_tokens` (its one FK to nodes dropped by
  name first, then the table without CASCADE). Contacts, their old portal
  chat and every other row stay.
- An old 8-character team code no longer redeems anything: only a
  16-character invite code does. Invites made before 0178 still redeem. The
  invite code's alphabet cutoff is fixed (216, not 224) so every character is
  equally likely.
- Team admin's first tab lists every contact with old portal chat (a chat
  archive), newest first. `TeamMemberActivity.tokenLastUsedAt` is always null
  (deprecated one cycle); `memberSince` is the first portal message.
  `ContactRow.team` is gone.
- Phase 7: an admin keeps items private in their own space (routes
  `/api/admin/space*`, mirroring the member ones with no share, submit,
  recall or comments) and accepts them into the brain themselves
  (`POST /api/admin/space/:id/accept`, the Team admin accept body and
  answer; no author badge). While private, an admin's item may embed any
  brain item. Migration 0179 limits the team-drafts read rules to member
  spaces, so a member promoted to admin never exposes later edits to
  members. The review queue shows only member-written items.

## 0.232.300: client v0.6.161

- Paired with jackdaw v0.6.161: Team admin no longer shows the forum Export
  banner (the brain dropped the forum tables in 0.232.299; the Forum archive
  pages stay in Pages).

## 0.232.299: the forum tables are dropped (Phase 6, migration 0177)

- Migration 0177 drops forum_topics, forum_posts, forum_uploads and
  forum_read_cursors. Their foreign keys are dropped by name first, then each
  table without CASCADE. It aborts if a topic has no Forum archive page.
  The archive pages, the files the export filed, the JSON dump and every row
  outside those four tables stay.
- The forum export goes with the tables: its api boot task, the
  `/api/team-admin/forum/export` route (now 404) and the Drizzle schemas.
  The archive pages stay admin-level and un-indexed.

## 0.232.298: client v0.6.160

- Paired with jackdaw v0.6.160, the client side of stage 6: no Revoke code
  button (its route is gone), a shared link is always public (no team pill),
  the home app toast speaks of the Team level, and /team or /hub go straight
  to /login with nothing carried (an old team code no longer rides along in
  `next`). The client pins the contract at 0.232.297.

## 0.232.297: team links retired (Phase 6 stage 6)

- Migration 0176 revokes every team-mode share link. Items keep their level:
  a team item stays at team, members read it with their own logins.
- A team link can no longer be made: `PATCH /api/shares/:id` answers 400
  `team-links-retired`, and `node_share` / `page_share` take only `public`.
  An old team `/s` link shows a "Sign in as a member" page (410).
- Removed: the team gate, `/s/[token]/auth`, the team visitor cookie, the
  contact id on share frame tickets and `/api/contacts/[id]/team`. A shared
  app's tool broker refuses every call (public apps never had tools).
- Home app designation puts an admin-level app at team instead of making a
  team link, and answers `levelChanged` (`modeChanged` stays one cycle).
- Contract: `ShareMode` is `'public'`; `DELETE /api/shares/:id` drops
  `keptTeam`; the hub-app PUT drops `shareToken`.

## 0.232.296: client v0.6.159

- Paired with jackdaw v0.6.159: the team-code portal screens (/team, /hub,
  the team workspace, the forum pages and the Team admin Topics tab) are
  gone, matching the brain's stage 5 in 0.232.295. The forum Export button
  shows only while topics are left to export.

## 0.232.295: the team-code portal is retired (Phase 6 stage 5)

- /team, anything under it, and /hub redirect to /login; /api/team/* and
  /api/team-portal are gone, with the raw team-code bearer and the signed
  team-chat credential. Team-mode /s links and contact_team_tokens stay
  until stage 6 (invites still accept an old code once).
- The forum turn runner is gone: a forum turn still queued on a box runs
  into a no-op stub under its old name and ends cleanly. The admin forum
  routes, topics, thread-read and dashboard-tags go; members, requests and
  settings keep their answer shape with the forum parts empty.
- team_member_list, team_notify and the team-notify group are retired (the
  boot reconcile disables them). The team-responder prompt is rewritten for
  member chat; it replaces a live prompt only when that prompt is exactly a
  shipped default (an edited prompt is kept; the old text stays as v1).
- An admin's reply to a request a member login filed lands in that
  member's own chat thread.

## 0.232.294: client v0.6.158

- Paired with jackdaw v0.6.158: Team admin shows a member's earlier team
  chat apart from their thread; the forum is read-only with a closed notice
  and an Export to Pages action; the team portal points code holders to
  /invite.

## 0.232.293: the team forum closes and becomes an archive (Phase 6 stage 4)

- The forum takes no new topics, replies, uploads or admin posts (410
  forum-closed, with a hint to ask for an invite); reads stay for now.
- Team admin can export the forum (POST /api/team-admin/forum/export; a
  boot task also runs it once while topics are unexported): one admin-level
  page per topic under "Forum archive", a JSON dump in files/archive,
  unreviewed uploads filed to files/review/forum-archive, requests linked.
  Archive pages are never extracted or embedded (no model cost).
- The member daily cap and dedupeFilename moved out of the forum modules.

## 0.232.292: invites in the client; old team history follows the login (Phase 6 stage 3)

- Paired with jackdaw v0.6.157: Team admin > Invites (Invite as member on a
  code holder, copy the link and code, revoke), the public /invite page, a
  notice on the old team code gate, and the Users role picker always shows.
- Migration 0175: team_access_log.login_id; a redeemed contact's access log
  and comments are linked to its member login (also at redeem time). Old
  portal chats stay with the contact: admins see them beside the member's
  thread (member-chats portalThread, team_chat_read portal_history), the
  member never does, and they never enter the model's context.
- Removing a team link keeps the item at team level (team sub-pages too);
  team_access_list filters by loginId.

## 0.232.291: members always on, member invites, app SQL in child processes

- Phase 6 stage 1: the MANTLE_MEMBERS flag is gone; member logins work on
  every brain (GET /api/users still answers membersEnabled: true for one
  contract cycle).
- Phase 6 stage 2: member invites (migration 0174, member_invites). An admin
  invites a contact from Team admin and copies the link; the person sets a
  password at /invite and lands as a member. An old 8-character team code
  works once in place of the invite code while an invite is open for that
  contact; redeeming deletes the old code. Routes: /api/team-admin/invites,
  /api/auth/invite/:code, /api/auth/invite/accept. Contract: MemberInvite*.
- App SQL runs in a small pool of child processes: a write stopped at the
  time limit no longer leaves the app's database locked until a restart,
  and statements are faster (no thread start per statement).

## 0.232.290: client v0.6.156

- Paired with jackdaw v0.6.156: member chat stops polling a reply the brain
  never finished and a retried send is run once; a member table no longer
  adds a row twice after a lost save (it reloads on a conflict); a big edit
  a reload cut off is sent on the next open; the Access popover names an old
  brain on a 404; member app and member-chats types come from the contract.

## 0.232.289: member logins, the audit's small items (session 9)

- Lockout also unpairs the login's push devices (migration 0173,
  push_subscriptions.login_id), refuses its unclaimed pairing codes and
  releases its assigned assistant. A member cannot be given an assistant.
- /api/member/files/:id streams and is rate limited per login. A drawing's
  SVG keeps only the images the member may read.
- Member chat: a reused Idempotency-Key with new text is a 409. OAuth
  authorize tells a member plainly they cannot connect.
- Unsharing (the shares route, node_unshare, page_unshare) applies the admin
  closure rule and reports what stays below admin. Level and link change in
  one transaction; an expired link no longer blocks a new one; a sub-page
  cascade never passes through public. content_supersede warns when the old
  version is still visible. 0161: the deepest shared folder wins (new
  installs; boxes keep their levels).
- An app's schema DDL runs in the SQL runner (worker, authorizer, limit).
- Contract: member app, home and member-chats DTOs in client-types.

## 0.232.287: the member's own chrome (Phase 5); client v0.6.154

- Paired with jackdaw v0.6.154: a member changes their own password from the
  account menu, gets their own tour (once, on the member home; Take the tour
  opens it again), and reads the contract banner as text with no admin link.
  A `?tour=` link to an admin tour no longer traps a member on Home.
- docs/member-logins.md section 8. No brain change: the password route
  already served every login.

## 0.232.286: member uploads with a taken name; client v0.6.153

- A member uploading a file whose name their space already holds got a 500;
  it now files as `name-2.ext` (the rule Accept uses).
- Paired with jackdaw v0.6.153: the Accepted source on each member screen,
  the author byline, and the member-authored badge in the Library and the
  admin Access panel.

## 0.232.285: what a member wrote stays theirs to read (Phase 4 "not yet")

- A member lists what they wrote and an admin accepted
  (`GET /api/member/accepted`) and reads each one's saved version at any
  level (`GET /api/member/accepted/:id`), never an admin's draft. An image
  or drawing they wrote, accepted at admin, still renders in their other
  drafts. Nobody else gets anything new (docs/member-logins.md section 6).
- The member-authored badge: the member Library and the admin Access panel
  carry `author: { name, acceptedAt }` on an accepted item.
- `@crossworks/client-types`: `MemberAcceptedRow`, `MemberAcceptedPage`,
  `MemberAcceptedItem`, `MemberItemAuthor`; `author` on `MemberLibraryRow`
  and `AccessNodeView`. Additive; older clients ignore them.

## 0.232.283: member types in the contract (audit M2, M3, S13, P2)

- `@crossworks/client-types` publishes the personal-space wire shapes
  (`MemberSpaceItemRow`, `MemberSpaceList`, `MemberSpaceFile`,
  `MemberSpaceItemBody`, `MemberSpaceItem`, `MemberSpaceSharing`,
  `MemberReviewState`) and the one member kind list
  (`@crossworks/client-types/member-kinds`: `MEMBER_ITEM_KINDS`). The brain's
  space row is that type, and compile-time checks tie its body, file and
  enums to it. No wire change.
- Migration 0168 drops each policy before creating it, so it re-runs by
  hand (run 0171 after it). Boxes that ran it are unchanged.

## 0.232.281 and the patch after it: members run apps; app SQL is hardened

- Members run team-level apps from their shell (docs/member-logins.md
  section 7): published build only, a run-only tool broker (read-only
  built-ins from an enabled team-level group), writes only to team-level
  apps, access log by login (migration 0172), the pinned hub app as the
  members' home.
- **App SQL, every caller** (share links, members, the owner, `app_db_query`):
  each statement now runs in a worker thread with a 5 second limit, 50,000
  rows and 16 MiB per string or blob at most. The engine refuses ATTACH,
  DETACH, VACUUM and every PRAGMA but `table_info` / `table_xinfo`. Before,
  a leading comment slipped VACUUM INTO past the check, and one endless
  query froze the web process. An app that ran `VACUUM` itself, or queries
  more than 50,000 rows at once, now gets an error.
- Team Chat's `app_db_list` / `app_db_query` read apps at team level or
  lower (before: apps with an active team-mode share; the same set on every
  box checked).

## 0.232.249: the object store is RustFS; boxes copy their MinIO data over once (branch feat/objectstore-rustfs)

MinIO left open source (repo archived, public images deleted, only the licensed
AIStor build left), so the bundled object store is now RustFS (Apache-2.0,
S3-compatible). The `minio` service is replaced by two:

- `objectstore_init`, a one-shot that runs before the store. On a box with
  MinIO data it copies `data/minio` to `data/rustfs` ONCE (free disk checked
  first; staged in `rustfs.partial` so an interrupted copy restarts clean) and
  records the counts in `data/rustfs.copied-from-minio`. `data/minio` is never
  touched, so updating back to a MinIO release finds it exactly as it was;
  objects written after the switch exist only in `data/rustfs`. A new box
  gets an empty store. It copies rather than moves because RustFS rewrites
  its data dir on first start.
- `objectstore` (container `mantle_objectstore`), RustFS on `data/rustfs` as
  UID 10001, `mem_limit: 1g` (a full read of a 667 MB store peaked at 293 MiB
  and a 256m cap was OOM-killed), `nofile` 65536, console off.

The image is `titanwest/mantle-rustfs:1.0.0`, a byte-for-byte mirror of
`rustfs/rustfs:1.0.0` pinned by digest in `infra/rustfs/IMAGE` and published by
the new `rustfs-image` workflow, so an upstream repo vanishing cannot break a
pull again. `RUSTFS_IMAGE_TAG` replaces `MINIO_IMAGE_TAG`; `S3_ENDPOINT` now
defaults to `http://objectstore:9000`. Dev compose runs the same (console on
127.0.0.1:9001, creds unchanged).

Tested before this release: RustFS on copies of three real boxes' MinIO data
verified every object (10, 266 and 403), every S3 call the app makes passed,
and this compose file migrated a copy end to end with `data/minio` left
byte-identical.

New: `objectstore:copy-from --endpoint=<url> [--apply]` copies whatever the
store lacks from another S3 store (dry run by default): the repair for an
upload that landed in MinIO during the switch, and a way in from any S3.
`prod-db-tunnel.sh` / `prod-tailscale-serve.sh` default to
`mantle_objectstore` (`MANTLE_MINIO_CONTAINER` still honoured); `reset.sh`
wipes `data/rustfs` too. The MinIO image (`infra/minio`) stays published for
rollback and for reading an old `data/minio`.

Deploy note: a changed default service set (`minio` out, `objectstore_init` +
`objectstore` in). Check free disk first (the copy needs the size of
`data/minio` plus a margin; the init refuses and the update fails cleanly
otherwise). After the roll: `docker logs mantle_objectstore_init`, then
`docker exec mantle_web pnpm -C packages/storage objectstore:verify`. Delete
`data/minio` only after a couple of weeks green.

## 0.232.246: a mini app appears when it's ready, behind the host's loader (branch feat/app-nav-folders)

An app used to announce `ready` in the same tick as `root.render()`, before
React had drawn anything, and the frame sat `display:none` until then: the
host said "Loading…", then showed a blank or half-empty app, then the app's
own spinners.

- **Ready means painted.** The kit posts `ready` after the first commit's
  frame (or a 100ms timer, since background tabs run no animation frames), and
  after the app's own mount effects, so its first bridge requests reach the
  host first.
- **Revealed when settled.** `AppSandbox` keeps its loader up until the app has
  mounted and its in-flight `host.db` / `host.tools` requests have been quiet
  for 150ms (the host brokers them, so it sees them), then cross-fades. Never
  longer than 8s after mount. The rules live in `share-ui/app-reveal.ts`.
- **Explicit hold.** `host.ui.holdReady()` / `host.ui.ready()` for work the
  host can't see; the Appsmith prompt and the app authoring guide say loading
  is the host's job.
- **A `loader` slot** on `AppSandbox` (the owner UI passes its thinking orb);
  the frame stays laid out under it, so an app measuring itself on mount gets
  real sizes. A crash during the first render now shows the host's failure
  state with its reason.
- **The app list knows what can be previewed.** `AppNavItem.hasBuild` is a
  green published or draft build (the frame-ticket test), and building,
  discarding a draft or publishing notify `app_nav_changed`.

## 0.232.246: apps get folders, pins, icons and colours in the sidebar, synced everywhere (branch feat/app-nav-folders)

The server half of the sidebar apps tree. A brain with a dozen or more mini
apps had no way to organise them: the sidebar showed one "Apps" row and the
list page sorted by date. Mantle now stores the organisation, so every client
(web, desktop, phone) renders the same menu.

- **Shared layout.** `appNav` is a brain-level preference (one record on the
  anchor row, like the theme): folders nested up to three levels, their order,
  and where each app sits. An app placed nowhere is "unsorted", which is where
  a new app lands. `GET /api/app-nav` returns the tree, the login's pins and
  open counts, and every app in slim form in one round-trip, already pruned of
  deleted apps. `PUT /api/app-nav { baseRev, entries }` saves it
  compare-and-set: when another client saved first the answer is 409 with the
  current layout, so two devices can't silently overwrite each other.
- **Personal pins and usage.** `PUT /api/app-nav/pins` keeps up to 12 pinned
  apps per login. `POST /api/apps/:id/opened` counts opens per login, feeding
  "Most used" and "Recent".
- **Favourites follow the person.** `PUT /api/profile/nav-favorites` moves the
  sidebar favourites off the browser's localStorage onto the login's profile;
  `GET /api/shell` returns them as `navFavorites`.
- **Icons and colours.** An app's icon may now be `lucide:<name>` as well as an
  emoji, and it takes a `color` tint key (`APP_TINTS`, never a raw colour, so
  each theme supplies its own shade). Both are projected on read, so an old
  icon value that isn't renderable reads as unset.
- **Live.** Layout, pin and app create/rename/recolour/delete writes notify
  `app_nav_changed`, broadcast on `/api/realtime` as type `app-nav`.

The pure tree logic (projection, strict write check, move/place/dissolve, and
the flattening the sidebar renders its guide lines from) lives in
`@mantle/content-core/app-nav`, so a move the client offers is one the server
accepts. Types and limits are in `@mantle/client-types/app-nav`.

## 0.232.245: the object store goes backend-neutral; `createbuckets` is gone (branch feat/objectstore-neutral)

Step 1 of moving off MinIO (to RustFS, planned): nothing outside the storage
package may depend on which S3 server answers. The bucket is now created by the
`migrate` one-shot with a plain S3 CreateBucket
(`pnpm -C packages/storage objectstore:ensure`), so the `createbuckets` service
and its dependency on MinIO's `mc` are gone; `scripts/up.sh` runs the same step
in dev. The S3 client sends flexible checksums only when an operation requires
them (the SDK default breaks on servers that do not implement them), and
`S3_FORCE_PATH_STYLE`, which compose always set, is now actually read.
`S3_ENDPOINT` / `S3_REGION` / `S3_BUCKET` / `S3_FORCE_PATH_STYLE` can be
overridden from `.env`. New: `objectstore:verify` re-hashes every stored object
against its sha256 key, the check for any backend swap or data restore
(docs/backups.md). The dead presigned-URL helper went with its package.

Contract: `SystemHealth.storage.objectStoreUp` is added; `minioUp` stays as a
deprecated alias with the same value. Labels read "Object storage", the health
probe is `storage.objectstore`, and the sanity check's bucket fix is
`docker exec mantle_web pnpm -C packages/storage objectstore:ensure`.

Deploy note: removing `createbuckets` changes the default service set. The
updater's `up --remove-orphans` removes the old exited container; boxes
brought up by hand keep it harmlessly until their next `up --remove-orphans`.

## 0.232.244: our own MinIO image, so rolls and fresh installs pull again (branch fix/minio-own-image)

The v0.232.243 roll failed on every box at `compose pull`: the quay.io MinIO
images now answer 401, two weeks after MinIO deleted its Docker Hub repos. MinIO
has left open source (the repo is archived); the only image it still publishes,
`quay.io/minio/aistor/minio`, is the commercial AIStor build, and without a
licence it denies every S3 call. So we now build MinIO ourselves:
`infra/minio/Dockerfile` compiles the same pinned releases (minio
`RELEASE.2025-09-07T16-13-09Z`, mc `RELEASE.2025-08-13T08-35-41Z`) from
upstream's AGPL source, on the same ubi9-micro base, for amd64 and arm64, and
the new `minio-image` workflow publishes it as `titanwest/mantle-minio`. The
commit ids and `--version` output match the official binaries, and on a copy of
a real box's data every object came back with the same key, size and ETag.

The minio image already carries mc, so `createbuckets` and `scripts/up.sh` now
use it too: one image to host instead of two, and `MC_IMAGE_TAG` is gone
(`MINIO_IMAGE_TAG` still overrides the tag). Boxes recreate the minio container
once on their next update; the data is a bind mount and stays put. This is a
stopgap: replacing MinIO with a maintained S3-compatible store is planned.

## 0.232.187: MCP connectors sign in with pre-registered OAuth apps, so Power BI works (branch feat/mcp-entra-oauth)

Connecting Microsoft's Power BI MCP server failed silently: the connector sat
on "authorization pending" with no reason. Power BI signs in through Microsoft
Entra ID, which offers no dynamic client registration, and the connector flow
depended on it. An OAuth connector can now use a pre-registered app instead:
`microsoft` borrows the Settings → Microsoft app and signs in at its tenant (a
single-tenant app cannot use the `organizations` endpoint Power BI
advertises); `manual` takes an app registered by hand, sealed in the vault.
The Microsoft app always asks for `offline_access` (without it there is no
refresh token, and the connection died within the hour), shows the account
picker instead of the SDK's forced consent prompt (which blocks an
already-consented app on tenants without user consent), sends no RFC 8707
`resource` parameter, and posts the secret in the body. All through the SDK
1.30 provider hooks, no fork. Power BI ships as a catalogue entry with its
customer-side setup steps. Its redirect URI must be registered under the Web
platform, not "Mobile and desktop" as Microsoft's desktop-client guide says.

Bugs fixed on the way: a failed start, a refused consent or a failed code
exchange no longer leaves a silent `pending`; the reason lands on
`oauth.lastError`, with the cure appended for the common AADSTS codes. The
code exchange keeps the first token error instead of the one from the SDK's
own retry. A create whose authorization could not start now answers 201 with
`oauthError`, not a misleading "create failed".

API: `oauthClient` and `scope` on create and patch; the list also returns
`oauthRedirectUri` and `microsoftApp`. Contract (`@crossworks/client-types`):
optional `oauth.client` and `oauth.scope` on the MCP binding. 11 new tests
against an in-process Entra-shaped authorization server, plus 5 parser cases.
docs/mcp-connectors.md; help page extended.

## 0.232.184: MinIO images from quay.io: fresh installs pull again (branch feat/minio-quay)

On 2026-09-14 MinIO removed `minio/minio` and `minio/mc` from Docker Hub, so
every fresh install failed at `docker compose up` with "pull access denied for
minio/minio". Both images now come from `quay.io/minio/*`, which carries the
same pinned tags (`RELEASE.2025-09-07T16-13-09Z` / `RELEASE.2025-08-13T08-35-41Z`),
so no data or version changes. Prod compose, dev compose and `scripts/up.sh`
all moved. Existing boxes recreate the minio container once on their next
update (the image reference changed); the data is a bind mount and stays put.
`MINIO_IMAGE_TAG` / `MC_IMAGE_TAG` still override the tag only.

## 0.232.78: OpenAPI connectors: a service's spec as an http tool group (branch claude/zealous-leakey-73c34c)

The raw-API twin of MCP connectors, per docs/plans/openapi-connector.md.
Point the brain at an OpenAPI 3.x spec URL (JSON or YAML) and the selected
operations compile into ordinary `http` tools inside an `openapi-<slug>`
group; the dispatcher gained no new handler kind, and auth stays on the
group's own baseUrl/secretRef/authTemplate (never from the spec, whose text
is stripped of secret refs and whose per-operation server overrides are
ignored). Explicit sync with the mcp disable-on-vanish asymmetry; hand-edits
of mirrored tools are stamped and survive re-sync until overwriteEdited.
Selection by tag/operation with a hard 80-tool cap and a no-create preview
endpoint; `openapi-` namespace reserved across ensure/crud/generic routes;
KNOWN_OPENAPI_APIS catalog ships Open-Meteo (no key). One shared-engine
improvement: an http query pair whose optional `{param}` goes unfilled is
now dropped instead of shipping the literal brace string. API at
/api/openapi-connectors (+ preview, [slug], [slug]/sync);
docs/openapi-connectors.md; help page extended; 45 new tests including an
in-process spec-server end to end.

## 0.232.39: YouTube ingests from a VPS: the cookies-file escape hatch (branch claude/media-cookies)

Live testing surfaced the expected wall: YouTube blocks datacenter IPs
outright ("Sign in to confirm you're not a bot"), captions included, while
every other extractor works from the same box. The sidecar now honours an
optional operator-supplied `cookies.txt` mounted read-only at
`${MANTLE_DATA_DIR}/media/` — picked up per-request (no restart, delete to
disable), handed to yt-dlp as a per-run working copy so rotations never
write back and concurrent jobs can't clobber each other, and surfaced on
`/healthz` as `cookies: true/false`. This is the one deliberate exception to
the sidecar's holds-nothing posture, and the docs say so plainly: a scoped
browser-session export, some account-flag risk, goes stale on YouTube's
schedule. docs/video-ingest.md ("YouTube and the bot check") carries the
export recipe and the trade-offs.

## 0.232.37: client pair moves to jackdaw v0.6.5 (branch claude/client-pair-v0.6.5)

Interface-only roll: the paired jackdaw client moves to v0.6.5, which adds
the Media pill to the dashboard's system vitals (the yt-dlp/ffmpeg sidecar's
health + running versions, beside Tika/Chromium/Sandboxes) and ships the
files workspace's two-pane view series. No server-side changes beyond the
pair record.

## 0.232.36: video ingest hardened: the audit pass (branch claude/video-ingest-audit-fixes)

A three-way adversarial audit of the v0.232.32 video-ingestion release, with
every confirmed finding fixed. The two showstoppers were on the happy path:
the sidecar folded long video titles into multi-line HTTP headers that undici
rejects wholesale (every normal YouTube title made the client report
"unreachable" after paying for the full download), and the same encoding made
the duration header permanently unreadable. Headers now travel as single-line
percent-encoded tokens.

### Data safety

`syncFileFromDisk` replaced a node's `data` wholesale on any watcher-observed
byte change — silently erasing the per-file `indexing: 'metadata'` privacy
flag (a host-side re-save reverted a deliberately-excluded file to FULL
indexing) and video-ingest provenance. It now merges, clearing only the
extraction bookkeeping that genuinely must recompute. The file-node ingest
path could overwrite its own source (an `.mp3` input re-encoded onto itself)
or a same-named sibling; clips now save as `<base>-audio.mp3`, never
overwriting. The watcher gained a 512 MB sync cap so a dropped `.mkv` can no
longer OOM-kill the worker, and transcript pages point their `sourceFileId`
at the video only — deleting a disposable clip can no longer reap the
transcript. Migration 0151 backfills the pre-existing filename-only false
successes for media (LLM-free by construction).

### Sidecar protocol and process hygiene

Error responses close the connection (an unread request body no longer
poisons the keep-alive stream — a 429 on a 1 GB upload now arrives as a 429,
not "unreachable"); negative Content-Length can no longer wedge the
concurrency slots; subprocesses run in their own process group and the whole
group dies on timeout (compose runs the container with `init: true` so tini
reaps the orphans — SIGCHLD auto-reap was rejected because it silently zeroes
every child's exit code); the sidecar re-checks resolved addresses against
private/link-local ranges before yt-dlp fetches anything; live streams are
refused up front; the merged video is re-measured against the cap
(`--max-filesize` is per-stream); probe/captions gained their own concurrency
bound; malformed numerics are 400s, not 500s; and a missing token now serves
a degraded `/healthz` naming the problem instead of crash-looping.

### Pipeline honesty

Manual (human-authored) captions are exempt from the auto-caption garbage
heuristics — a tersely-captioned four-hour talk is no longer thrown away on a
vocabulary ratio. Google STT measures its 20 MB cap on the base64 wire size
and fails loudly on MAX_TOKENS truncation instead of shipping six minutes of
a forty-minute transcript as if complete, with `maxOutputTokens` raised to
the model max. `keep_video` now restamps the audio clip's provenance to the
video and is ignored (with a note) off the web surface, where a 25-minute
download reads as a hang. `.html`/`.htm` route to Tika instead of regressing
to unindexed. `file_node_id` gets a real precondition (teaching error, not a
Postgres 22P02) and size/mime gates run BEFORE the bytes are read. The ops
surface caught up too: `.env.prod.example` documents the profile with its
update-first ordering (enabling on a pre-media tag broke `docker compose
pull` for the whole stack), `docs/deploy.md` and the disposition catalogues
cover the new skips, and forks can build the `mantle-media` image via
`scripts/docker-build-push.sh`.

## 0.232.32: video ingestion: paste a link, get a searchable transcript (branch claude/mantle-video-extraction-650157)

The brain can now ingest a video. `video_ingest` takes a link (or a video
file already in Files), pulls the captions when the video has them — free and
already timestamped — and only when it doesn't extracts a speech-grade audio
clip and transcribes it through the owner's STT worker. The result is a real
transcript page: summarised, embedded, chunked with `## [m:ss]` timestamp
headings folded into each retrieval chunk, so "what did he say at 4:12" is
answerable months later without the video. The audio clip is kept as a
durable artifact beside its source, saved before transcription so a failed
STT run is an explicit partial success with a retry path, never a silent
nothing. Full design and caps: [docs/video-ingest.md](docs/video-ingest.md).

### yt-dlp and ffmpeg live in their own container

The fetch/transcode engine is a new sidecar (`infra/media-sidecar`, compose
profile `media`, image `mantle-media`) with no database, secrets, or
file-store access — because it runs the one dependency this repo refuses to
pin. yt-dlp breaks whenever a site changes its player and upstream fixes land
within days, so the sidecar refreshes it from PyPI at boot and daily, and the
running version is surfaced on `/healthz`, the health panel, and the
integrity readiness panel. URLs are SSRF-checked in the app before the
sidecar ever sees them, and the tool is owner-only: the `video-ingest` group
is never granted to the team responder.

### The file layer stops lying about media

When a media file's name cleared a 20-character length check, the extractor
indexed the FILENAME as the document body and recorded success — the exact
"filename-only false success" the `.mpp` handling exists to prevent, open for
every other parserless format. A generalised hollow-body guard
(`isHollowFilenameBody`, pure and tested) now closes it for all of them, and
media specifically records an honest `unsupported_media` skip pointing at
link ingestion. Building on v0.232.29's media MIME families and v0.232.30's
metadata-only indexing: the clips this tool saves are stamped
`indexing: 'metadata'` so they carry the deterministic name/type/tags spine,
and the disk-sync watcher now stores dropped media instead of silently
ignoring it — never transcribing on its own; transcription is only ever the
explicit tool.

SheetJS (`xlsx`) read every spreadsheet that entered the brain. It has not
published to npm since 0.18.5, and that release carries a prototype-pollution
and a ReDoS advisory — both reachable, because the code parses bytes a user
uploaded. A vendor CDN tarball patched the advisories but left a dependency
with no registry behind it, which is not a place to leave a parser.

`exceljs` replaces it. It was already in the tree writing `.xlsx` on the export
side, so this consolidates read and write onto one engine rather than adding
anything.

### The hang guard turned out to be unnecessary

The caps in `parseXlsx` existed because SheetJS's `sheet_to_csv` walked a
sheet's DECLARED dimension. Workbooks routinely declare a used range out to row
1,048,576 / column XFD around a handful of real cells, so an unbounded parse
iterated millions of phantom cells — two prod uploads hung ingest past the
10-minute watchdog that way.

`exceljs` builds rows from the cells that actually exist and ignores
`<dimension>` entirely. A workbook declaring `A1:XFD1048576` around 4 real rows
now loads in 6 ms. The row and column caps survive, but they are OUTPUT bounds
now — what reaches the chunker and the embedder — not a defence against a
stall, and a phantom range is no longer reported as truncation, because nothing
was dropped.

What did need replacing is the memory bound. `sheetRows` capped the read;
`exceljs`'s `load()` has no equivalent, so `sheet-read.ts` pre-flights instead:
sum the uncompressed worksheet XML straight from the zip directory, and refuse
past 32 MB (measured blow-up is ~25x to RSS — 100k rows x 10 cols is 40.8 MB of
XML and ~1 GB resident). Text extraction then falls through to Tika, which
parses out-of-process in its own capped heap; a grid import raises instead,
because a partial import that looks successful is worse than an error.

### `.xls` and `.xlsb` convert on ingest

`exceljs` reads OOXML only, and legacy auto-detection was the one thing SheetJS
did that it does not. Rather than keep a second engine alive for two formats,
those bytes are now converted to real `.xlsx` at the door and take the ordinary
path from there — one reader, one set of caps, one output shape.

The converter is Apache Tika, already a service in the compose stack: it is
Apache POI underneath, so it reads BIFF properly, and using it costs no new
container and no LibreOffice in the image. Honest about what it costs: Tika's
XHTML is a rendering, so **boolean cells are lost** (they render empty, though
column alignment survives) and **dates arrive as display text**. Numbers come
through and re-infer cleanly. In practice this is theoretical — across the dev,
prod and a client brain there is not a single `.xls` or `.xlsb` — and
`legacy-sheet.ts` records exactly what degrades if one ever lands.

### Smaller consequences

- `parseSheetToGrid` and `parseTextToGrid` are **async** now (`load()` is
  promise-based, and legacy conversion is a network call). Ingest paths should
  call the new `parseSpreadsheetToGrid(bytes, ext)`, which handles the legacy
  conversion, so the auto-table pass, the Tables import route and
  `table_from_file` cannot drift apart.
- Pasted and uploaded CSV/TSV parse with `fast-csv` rather than SheetJS —
  quoted delimiters, doubled-quote escapes and newlines inside quoted fields
  all keep working, and a tab inside a quoted CSV field no longer flips the
  whole parse to TSV.
- Dates in extracted text render ISO rather than whatever display format the
  sheet happened to carry, so a date in a query can actually match one in a
  spreadsheet.
- The `parse_document` trace's `parser` field gains `exceljs` and
  `legacy-sheet` in place of `sheetjs`.

## 0.232.7: sheet_build reaches MCP clients too (branch feat/sheet-build-mcp)

`sheet_build` shipped to the in-app agents but was never registered on the MCP
surface, so a Claude Desktop or Claude Code session could not call it. That is
the surface most likely to want it: the client is often the one holding the
numbers, working through a costing, and wanting a file back at the end.

One line next to `export_node`, which is on that surface for exactly the same
reason. Both transports (stdio and the HTTP route) build from the same builder,
so both get it.

## 0.232.6: an agent can build a spreadsheet, not just a table (branch feat/sheet-build)

An agent could already produce a styled `.xlsx` in two steps: `table_create`
then `export_node`. That is right when the thing being made is DATA. It is
wrong when the thing being made is a DOCUMENT, because it creates a stored
table nobody wanted in order to get a file.

`sheet_build` writes straight to bytes and stores nothing. The line, for anyone
extending either side: **a table is data you query, a sheet is a document you
send.**

### The spec is deliberately small

The temptation was to expose exceljs. An agent given fonts, ARGB fills and a
border API invents a different look every time, and a brain that emits ten
differently-styled spreadsheets is worse than one that emits ten identical
plain ones. So the spec carries CONTENT and INTENT (what the column means, what
to total) and the renderer owns every visual decision.

Styling is three presets and nothing else: `report` (default, for anything
going to another person), `plain` (no fills, for a sheet the recipient will
re-style or pivot), `compact` (dense reference data, where banding is noise).

A sheet takes an optional `title`, written as a bold merged row above the grid
with a spacer beneath it. The spacer is load-bearing: it stops Excel reading
the title as part of the table the first time someone hits filter.

### Rows are objects, not arrays

Keyed by column, always. A positional array is rejected outright rather than
accepted leniently, because a value omitted from an array shifts every column
after it, and the result is a spreadsheet that is wrong in a way that looks
completely fine. Keying turns that same mistake into a named error before a
file is ever written.

The whole spec is validated before any bytes are produced, and every message
names the sheet and the key at fault: an agent that reads "unknown column key
'amout' on sheet 'Revenue' (expected: client, amount)" fixes it next call.

Capped at 10 sheets, 5,000 rows a sheet, 20,000 total. Past that you are not
building a document, you are moving a database through a tool call, and the
error says to import it as a table instead.

### One house style, shared

The palette, the sizing rules and the type-driven formatting moved to
`packages/content/src/xlsx-style.ts`, and both spreadsheet writers import them.
Two copies would have drifted, and the first person to notice would have been a
client holding two files from the same brain that did not look related.

Ships as a `spreadsheets` tool group granted to the persona and to Ledger, plus
a `spreadsheet_authoring` skill on Ledger covering the sheet-versus-table call.

## 0.232.5: a table exports as the workbook it actually is (branch feat/xlsx-export-polish)

Downloading a table gave you one worksheet. Since Tables v2.1 a table has been
a WORKBOOK — every sheet of an imported spreadsheet becomes a tab of the same
table — so a six-tab table downloaded as its first tab, silently. Nothing said
so. `renderXlsxWorkbook` now writes one worksheet per tab, in tab order.

Markdown and CSV still export the open tab alone, on purpose: they are
single-grid formats, and flattening six tabs into one CSV would interleave
unrelated grids under one header.

Tabs whose names collide after sanitising get a numeric suffix rather than
throwing. Excel refuses duplicate sheet names, and `Q1/Q2` and `Q1?Q2` sanitise
to the same thing, so the alternative was a download that never happened.

### The file should be readable the moment it opens

That is the only reason to prefer .xlsx over CSV, so the export now applies a
house style instead of shipping bare data:

- A frozen, filterable header on a slate band, white and bold.
- Columns sized from their contents, floor 10 and ceiling 60 characters.
- Alternate rows banded with a hairline tint.
- Numbers right, checkboxes centred, text left.
- Dates as real date cells formatted `yyyy-mm-dd`, so a shared export cannot be
  read as 3 April in one office and 4 March in another.
- `url` columns become real hyperlinks, when the value is actually navigable.
- The totals row banded and ruled off from the data.

Two constraints shaped the palette. It has to survive greyscale printing, and
it cannot fight the reader's own dark mode, since a fill we write is fixed
forever. So nothing carries meaning by colour, and the great majority of cells
are left unfilled.

### Three bugs the polish surfaced

- **A money column showed `#######`.** Widths were measured from the STORED
  value, so `12500` was sized as 5 characters when it displays as
  `USD 12,500.00`, 13. Totals are wider still than any row they sum, so they
  are computed before the widths are set now.
- **A leading total was replaced by the word "Totals".** The label was written
  on a falsy check, so a first column whose sum came to 0 lost it. The label
  now goes to the first column that has no aggregate of its own.
- **A row COUNT inherited its column's money format**, so `count` on a currency
  column rendered the count as an amount.

## 0.232.0: a member can see the drawing the reply is talking about (branch feat/team-forum-drawings)

`![alt](draw:<node-id>)` in a reply now resolves, on both member surfaces.
Pictures have worked since v0.4.1; drawings were the marker in the Forum plan's
§5 table listed simply as "broken".

Two routes, `forum/drawing/[nodeId]` and `messages/drawing/[nodeId]`, siblings
of the media pair rather than a widening of it: `serveTeamMedia` streams file
bytes and refuses any mime that is not an image, which a draw node is not. Same
door, same gate, different thing behind it.

**Authorization is the media routes', unchanged.** The question is asked of the
POSTS — "is this node attached to something this member can already read?" —
never of the drawings tree, because that second question answers "any drawing
the responder ever touched". Absent, forbidden and malformed all answer 404.

The hardened SVG response lives in `lib/team-media.ts` as `serveTeamDrawing`
rather than in the two routes, so the Forum's copy and Team Chat's cannot drift
apart on a security header. An SVG is markup: served as an image it is a
separate script-disabled document, but this URL can also be opened directly, and
the `sandbox` CSP is what makes that case inert. Copied from
`/s/[token]/draw/route.ts` — if one changes, change both.

Both surfaces get it, deliberately. A marker that rendered in the Forum and
broke in Team Chat would be worse than not having one: the reply text does not
know which surface it will be read on.

## 0.232.0: a shared table gets the owner's totals, and they are RIGHT (branch feat/team-tables-grid)

`/team` tables were a centred `max-w-6xl` reader: a plain table, a "Load more"
button every 200 rows, and no totals at all. The owner grid has had per-column
aggregates and a sticky footer for a long time; none of it reached the people
the table was shared with.

### The totals had to come from the server, and that is the whole design

A file-backed workbook pages 200 rows at a time. A sum computed from the rows a
reader happens to be holding is not a smaller number — it is a **wrong** one,
and it looks exactly as authoritative as a right one. So:

- The share view now carries each tab's `aggregates` (the owner's settings) AND
  `aggregateValues`, computed server-side by `aggregateWindow` in SQL across
  every row. `describeWorkbook` grew an `aggregates` field to read the
  workbook's `_aggregates` table.
- **`GET /s/[token]/aggregate?tab=&col=&kind=`** answers a total the READER
  picks. View-local, never persisted — nothing on this surface writes. `kind` is
  validated against `AGGREGATE_KINDS` rather than cast, because it reaches a SQL
  expression builder. Authorization and the uniform 404 are the rows route's,
  verbatim.
- Legacy JSONB tables are the one exception, and only because they genuinely
  arrive whole: there the reader computes locally and no round trip happens.

A column that cannot carry a total — a formula target, a sum over text —
returns `null`, and the footer draws a blank. A `0` would be a statement about
the data that nobody made.

### The grid

Embedded (`chrome="embedded"`, v0.231.0) the presenter now owns its height: the
header and tab strip are fixed and the table scrolls in a bounded box, so the
**sticky header and sticky footer have something to stick to**. Column headers
carry the owner grid's own type icons. The "Load more" button is gone —
an IntersectionObserver sentinel fetches the next page as the reader
approaches it, and the header reads "N of M rows" so nobody wonders whether
there is more.

The footer row renders even when nothing is set, because the row IS the
affordance: a member who wants a total needs somewhere to ask for one.

The standalone `/s` page keeps its centred, growing, non-sticky layout.

## 0.232.0: an event listing that says when, not when it was edited (branch feat/team-list-event-time)

`TeamVisibleShare` gains an optional `startsAt`, read from `nodes.data.starts_at`
and null for every non-event type.

Every other field on that DTO describes the SHARE. This one describes the thing
shared, and it is carried because for an event the two are not interchangeable.
The `/team` section cards show `updatedAt` — right for a note or a table, and
useless for an event. A member scanning what is coming up needs when it
_happens_; an event edited this morning has no business sorting above one that
starts tomorrow.

The row query already selected `nodes.data`; the mapper simply read `icon` and
`summary` out of it and dropped the rest, so no query changed. Optional on the
type, so a client pinned to an older server still parses the payload.

## 0.231.0: the share presenters learn which shell they are in (branch feat/team-presenter-chrome)

Every presenter in `@mantle/share-ui` was written for one surface: the
anonymous public `/s` page, where the presenter _is_ the page. `/team` then
reused them inside a master-detail pane, and two of those choices became wrong
at once.

The pane draws the item's title in its own header, so the presenter's hero
title was the second of three on screen. And the centred `max-w` cap meant
dragging the pane divider only grew the empty margins while the content stayed
a fixed narrow column — members read that as "the drag is broken". The handle
was fine; the content was ignoring it. A non-previewable file was the worst of
it: a `max-w-md` card, phone-width, marooned in the middle of a 2000px pane.

### `chrome`, an optional prop on six presenters

`chrome?: 'share' | 'embedded'` — Note, Event, Task, File, Table and Draw.

`'share'` is the default and is byte-for-byte what shipped before, deliberately:
the public page must not change because an embedder forgot a prop. `'embedded'`
means the surrounding shell already owns the title and the padding, so the
presenter drops its hero title, tightens the vertical rhythm, and stops
centring.

⚠ `'embedded'` is **not** a synonym for full-bleed. It means _the shell owns
the chrome_; what to do with the width is still the content's call. A table, a
media viewer and a file row all get better as they get wider, so they span the
pane. A note does not — a 2000px line is unreadable in anyone's pane — so prose
keeps its measure and simply stops being centred under a title it no longer
draws. The bug was a floating box, not a reading measure.

Event and Task also drop their card frame when embedded. On an empty page that
border is what tells a reader where the item begins; inside a pane that already
has a header rule and a border of its own, it is the box.

### The folder listing can carry a Modified column

`ShareFolderListing.files[]` gains an optional `updatedAt`, populated by
`GET /s/[token]/view`. `FileRow` already carried it — it was simply not being
passed on, so no consumer could show when a file last changed. Optional, so a
client pinned to an older server still parses the payload.

## 0.230.67: Tasks grows up: a board, a lifecycle, and somewhere to put finished work (branch claude/handover-tasks-kanban-04d026)

`/tasks` was a checklist. It is now a project surface: a Kanban board, four
states instead of two, a checklist inside each task, and comments from logins,
team members and agents.

### The board shows three columns, not four

Blocked is a flag on work already under way, not a further stage, and a fourth
column cost more width than it earned. Blocked tasks render under **In
progress** with a badge, and you set the flag from the task form.

Reordering a blocked card inside that column no longer clears the flag. The
column a card lands in and the status written are two different things now,
which they were not before — tidying a column used to unblock tasks as a side
effect.

### Archive: where a thousand finished tasks go

A Done column grows forever. Archiving files a task away without deleting it:
`data.archived_at` on the node, excluded from **every** list, count, board and
tool unless asked for (`?archived=only|all`, `task_list`'s `archived`). The
exclusion lives in `taskConds`, the one place every query already goes through,
so no caller can forget it.

Archive is orthogonal to status: an archived task keeps the status it had. And
archiving is metadata — deliberately absent from `updateTask`'s
`contentChanged` check, so filing a thousand tasks away costs zero embeddings
and zero LLM calls.

### Smaller things you will notice

- The checkbox no longer flattens four states into two. Ticking a Blocked task
  and unticking it restores **Blocked**, not To do.
- The comment composer sits above the thread, newest comment first.
- The task form, the detail view, the task list, the nav rail and the activity
  column are all resizable, and each remembers its width.

## 0.230.58: Links that survive the split (branch feat/companion-split-fix)

**A stored link is permanent, so it has to be right on the day it is written.**
`nodeUrl()` mints `${MANTLE_PUBLIC_URL}/n/<id>` and hands it to the assistant on
every tool result; the assistant writes those links into chat replies, pages,
forum answers and outbound email, and nothing ever re-resolves them. But
`MANTLE_PUBLIC_URL` has to be the **server** origin — `/s/<token>` share links
and the Microsoft OAuth callback are served there — while `/n/[id]` itself moved
to `client/web` in the v0.200.0 split. On a deployment that gives the owner app
its own vhost, every one of those links was a 404, and each one was written into
the brain to stay.

`/n/*` now forwards to `MANTLE_CLIENT_ORIGIN`, joining the `/login`, `/hub` and
`/team` stubs. Keeping the minted link canonical and redirecting at the edge is
what makes one stored URL correct under either topology; rewriting the minter to
point at the client origin would have broken it the other way. With no client
origin configured it explains itself instead of looping, same as its siblings.

Single-host installs — where one hostname fronts both stacks — never saw this,
which is exactly why it stayed hidden.

Also: `GET /api/assistant/thread` takes `?withMessages=0`, returning the agent
picker list and the resolved active agent without the 100-message thread. The
mobile companion needs both at launch — it holds no agent cookie, so the
server's resolution _is_ its default, and that resolution is what now respects
`agents.assigned_user_id` — but it pages its own history from the local cache,
so the thread was fetched and dropped on every cold start. Opt-out, so every
existing caller is untouched.

## 0.230.14: Four fonts, one library, every face variable (branch claude/variable-font-refactor)

**A typeface library is not a list of decorations.** The old one had grown into
two registries with different rules: twenty-two display faces for the wordmark,
twelve for the interface, most of them chosen to be striking for two words of
header. Anything you would actually set a document in was accidental.

There is now one library of sixteen families, and every one is a variable font
with at least two axes. One file carries every weight, and where a family has a
slant axis, its italic too.

### Four things you can set

Settings and Appearance now offers a face and a size for each of the interface,
the wordmark, the peer name, and a new one: **Pages and Notes**. That last is
the only typography choice in the product that leaves the browser, because it
typesets the PDF export as well as the editor and the share page.

Each row opens the same chooser rather than spilling the whole library down the
page: filtered by kind, previewing every face in your own text. The peer name
and Pages/Notes default to "same as interface", so a brain that picks one font
still looks deliberate. Sizes gained an Extra small, and the three new ones
scale only what they name; Interface size still scales the whole shell.

### The ranges are read out of the files, not typed

`scripts/fonts-import.mjs` parses each font's own `fvar` table for its real axis
ranges, converts to woff2, installs into both apps with the licence, and prints
the registry row. It refuses a face with fewer than two axes.

This is not tidiness. A variable font declared without its weight range makes
the browser treat the file as a single regular and fake the bold, which shows up
as smeared headings across every screen. Hand-typing sixteen sets of ranges is
sixteen chances to introduce that quietly.

Faces stay lazily fetched: a file downloads only when something actually paints
in it, so the library costs nothing until you choose from it.

### Two things that were already broken

The interface font never reached share links or `/print` at all. Only the two
header faces were stamped into those documents, so a share always rendered in
Inter no matter what the brain had chosen. Both surfaces now carry every font
the app does, which is what makes the Pages/Notes choice reach a PDF.

Separately, the Appearance screen showed Inter as the selected interface font
however you had it set. The face was applied correctly; the attribute the picker
reads its state back from was never rendered.

### What went away

Bukhari Script and the twenty-two decorative faces are gone. An existing brain
that had chosen one falls back to the new default rather than stranding, which
is what the registry contract has always promised. The default wordmark is now
Bricolage Grotesque, and Mantle's own mark in the footer follows it.

Only one monospace family survives the two-axis floor (Inconsolata). More can be
added at any time: that is now one command and one pasted row.

## 0.224.0: The models you pinned, and whether they still exist (branch feat/model-drift)

**A pinned model is a decision, not a subscription.** It was right the day it
was chosen and nothing ages it. Nothing in the product ever checked whether the
ids `agents.model` and `ai_workers.model` actually send are still real — the
first sign of a delisted model is a failed conversation.

`pinned-model-drift` is a new read-only maintenance report, on the nightly
schedule alongside `deps-drift`. It reads every enabled agent and worker, asks
each provider what it currently lists, and reports pins that no longer exist
plus newer versions of the same family. It never rewrites a model: which one
you run is a cost and behaviour decision, and that stays yours.

It does not replace `models-drift`, and the two are easy to confuse.
`models-drift` is catalogue-level — does our onboarding dropdown still offer
what providers serve — and it deliberately skips OpenRouter, whose list is
built from the provider and cannot drift. That is true of a catalogue and false
of a pin, so this report covers exactly what that one skips.

**Most of the work here is in not crying wolf.** The naive version was written
first and pointed at the real fleet, where it confidently reported three
retired models across five healthy boxes. All three were the checker being
wrong:

- OpenRouter's `/models` enumerates **chat models only** — no TTS or STT id
  appears in it at all — so every voice worker read as dead. A pin is now
  compared only against catalogue entries of its own modality, and the modality
  comes from the row, never from the catalogue.
- `~x-ai/grok-latest` is a **real, current** id; the tilde is OpenRouter's
  auto-alias marker. Ids are matched exactly, never normalised or tidied. An
  alias is also never told that something newer exists — tracking the family is
  the point of pinning one.
- A provider with no list API, or one whose key is missing, tells us nothing.

So everything unjudgeable is reported as **not checked, with the reason**,
never as missing, and every cannot-see case is decided before any conclusion
about the id. A report that flags healthy pins gets muted within a week, and
then the genuine delisting goes unread too.

One judgement is stated wherever the output is read rather than buried in the
source: version segments compare as integers, so `4.20` is newer than `4.5`,
matching how these vendors number releases rather than how decimals sort.

## 0.223.3: An assistant that answers to its own name (branch feat/agent-name-token)

**A copied assistant introduced itself as the one it was copied from.** Give a
login its own assistant called Tommy and his prompt still opened _"You are Mira
— a specialist assistant to a Risk-Based Inspection team"_, because cloning
copies the prompt verbatim and the name lived in the prose. Caught on a live
box the day per-login assistants shipped.

The name and the prompt were always two separate columns with nothing keeping
them in step, so the same bug was already there without any cloning: renaming an
agent in Settings → Agents writes `name` and never touches `system_prompt`, so
it kept introducing itself by the old one.

An assistant's name is now a token in its prompt — `{{name}}` — resolved once
per turn from the agent actually running. Rename it and the prompt follows;
copy it and the copy is itself.

Three things had to agree for that to be true:

- **Resolution happens at the composition seam**, the one function every
  surface routes through — real turns, delegated specialists, heartbeats, runner
  workers, the Studio sandbox, and Studio's composed-prompt preview. Substituting
  any deeper would have let the model see a name the preview didn't, which is the
  hidden prompt that seam exists to prevent. The name is a required argument, so
  a future call site cannot quietly omit it — which immediately earned itself:
  it caught a sixth call site (delegated specialists) that a search for the
  function had missed.
- **The persona bank stops baking names in.** New assistants are name-agnostic
  from the start. The token is declared in two packages because the bank is a
  browser-safe leaf that the resolver depends on, so importing back would cycle;
  a tripwire test fails if the two literals ever drift, and caught a missing
  export the first time it ran.
- **Cloning rewrites the source's name to the token, not to the new name.**
  Baking "Tommy" in would recreate the bug the moment anyone renamed Tommy.
  Whole-word and case-sensitive, so an assistant called Max doesn't turn
  "maximum" into a template.

A prompt that never mentions its own name is unchanged, byte for byte — the
cached prefix every turn depends on is untouched until a brain opts in. The
existing `{{secret:service/label}}` refs are a different mechanism resolved in
the HTTP tool dispatcher, and are never matched: their syntax appears verbatim
in the toolsmith skill's own instructions, and a greedy matcher would have eaten
the example it teaches from.

## 0.220.0: Your own assistant, not everyone else's thread (branch claude/per-user-agent-duplication-60eb10)

**Two people signed into the same brain were talking to one assistant, in one
conversation.** Extra logins have always been co-admins on the anchor account's
data rather than tenants, and chat was never split off that: every login
resolved to the same default agent, and the conversation store is keyed
`(owner_id, agent_id)`. So a second person's turns appeared mid-thread, and
worse, each turn's history block handed the model the other person's words as
though the user had said them.

A login can now have its own assistant. In Settings → Users, name one when you
add a login (or later, from that login's panel) and pick which agent to copy;
the copy becomes that login's default chat target. Because the stream was
already keyed per agent — as are the live-turn NOTIFY payload, unread cursors,
digests and the inbox — one pointer, `agents.assigned_user_id`, splits all of
them at once. There is no new scoping model.

The copy is the same assistant with its own history: model, route, prompt,
skills, tool groups and delegation all come across, so it can reach the shared
specialists from its first turn. Three things deliberately don't:

- **Persona notes.** What an assistant learned about the person it was talking
  to is about _that_ person. A copy starts with none.
- **Telegram.** A bot binding is a row against the old agent id, so a copy has
  no transport and no credentials — by construction, not by filtering.
- **Rank.** A copy sits one priority below its source. Headless callers (event
  reminders, heartbeats) break priority ties on slug, so an equal-ranked copy
  named `aaron` could quietly have become the brain's background default.

**This is separation, not privacy, and the screen says so.** The brain is still
one trust boundary: every login can open every assistant from the picker, and
`recall_window` replays any thread. What changes is that your chat is your chat.

The sticky agent cookie is per-browser, which would have made this land nowhere
for the exact people it's for — someone already chatting to the shared assistant
keeps landing there. The thread payload now carries when the assignment was
made, and the client switches over once against a local watermark; a deliberate
pick from the picker afterwards is left alone.

Releasing an assistant only drops the binding. The agent and its whole archive
stay, as an ordinary shared agent — deleting one remains a deliberate act on
Settings → Agents, same reasoning as the earlier fix that stopped agent deletion
destroying chat history.

## 0.219.0: A picture where the sentence needs it (branch claude/vibrant-elion-4dda88)

**A chat reply could not put a picture mid-answer.** Every image a turn produced
was collected and rendered as a strip below the whole reply, in the order the
tool was called. For the case this feature exists for, an illustrated walkthrough
of a product manual, that is the wrong shape: the reader wants each step's
screenshot under that step, not a clump at the bottom to map back by counting.
v0.218.10 corrected the prompt to describe that limit honestly. This removes the
limit instead.

The renderer already had everything. Chat replies render through the same TipTap
schema Pages uses, image node included, and that node resolves a stored file from
its id. The missing link was one converter: `markdownToDoc` (Pages, server-side)
turned `![alt](media:<file-id>)` into a real image, while the chat converter let
it fall through to a broken `<img src="media:...">`. So the same syntax now works
in a reply, and the assistant writes each screenshot where it belongs.

Two converters drifting is how the bug happened, so the reference schemes
(`media:`, `page:`, `mention:`) moved to one dependency-free module both import,
with a test that runs the same markdown through both and fails if they disagree
about which picture goes where. The standalone form deliberately does not go
through `marked`: the `<p>` wrapper it adds makes ProseMirror close an empty
paragraph before the image, putting a blank line above every picture.

Three edges, decided rather than left to chance:

- **Shown twice.** A reply that writes the image inline _and_ calls `show_image`
  for the same file used to show it in both places. The reply's own placement
  wins; the strip copy is dropped at finalize. Mechanical, not prompt-only,
  because a confused model doing both is exactly the case a prompt misses.
- **Mid-stream.** A half-typed `![alt](media:` is not a complete markdown image,
  so it stays literal text until the closing paren lands: no crash, no
  broken-image flash. The live stream buffer resolves finished markers through
  the same route the durable reply uses.
- **Telegram.** That surface sends plain text, where a marker would arrive as
  literal `![...](media:...)`. Inline markers are stripped on the way out and
  counted on the trace. `show_image` remains the only path that delivers a photo
  there, and `visual_answers` now says so.

No new surface area: the `<img>` hits the same owner-gated bytes route Pages and
the attachment strip already use. It answers unauthenticated with 401 and scopes
every read by owner id, so an invented or someone else's file id is a broken
image, never a leak.

## 0.217.5: One implementation per tool, one verifier per credential (branch feat/arch-cleanup)

**24 MCP tools had two implementations, and the spare had gone stale.** Notes,
tasks, events, journal entries, peers and the email reads were each written
once as an in-app builtin and again by hand for the MCP server. Only the
in-app one gets exercised in development, so the MCP twin quietly fell behind:
`note_create` recorded no ingest provenance, so a note made from Claude Desktop
appeared in its own biography from nowhere; reads returned no permalink and,
worse, answered a missing row with a bare `not found` and no `isError`, which a
client reads as success; `task_list` returned a bare array where every other
surface returns `{tasks, count}`.

They are now bridged from the in-app definitions, so both surfaces run one
implementation. **This changes MCP response shapes** — if you parse these tools'
output in a connector, re-check it:

- `task_list` returns `{tasks, count}` (was a bare array).
- `task_get`, `note_get`, `event_get`, `journal_get` include a `url` permalink,
  and answer a missing id with a structured error flagged `isError` plus the
  tool that finds the right id.
- `note_create` / `note_update` accept a title over 200 characters by
  truncating it, where the hand-written tool rejected the call.

The MCP surface itself is unchanged: every slug that was exposed still is, and
bridging deliberately did NOT pull in the other members of those groups —
`email_send` and `email_page` in particular stay in-app only, since exposing
outbound email over MCP is a decision, not a refactor. `page_get`/`page_list`
and the table reads keep their hand-written ProseMirror/row shapes on purpose.
A test pins the remaining overlap exactly, so it can only shrink.

**The bridge also validated less than the in-app dispatcher.** Declared
preconditions were never checked, so an id naming a missing — or wrong-type —
node reached the handler and came back as an unhelpful `not found` instead of
the teaching error every other surface gives. And the JSON-Schema→zod
conversion silently dropped every size bound, so MCP was the only surface that
would accept `contact_list limit=500` against a declared maximum of 200. Both
are fixed for all bridged groups, including the seven bridged before this
change.

**The chat worker's "Test" button did not test what production runs.** It read
`api_key_id` directly, took the adapter and called `.chat()` — reproducing
neither of the two things chat routing actually does. So it lied in both
directions: a keyless `local` worker failed its test with _no api_key
configured_ while working perfectly in production, and a worker whose primary
was down but whose backup was healthy also failed, though every real caller
would have been served. It now goes through `resolveChatRoutes` +
`chatWithFailover` — the production path — and reports which route answered, so
a green tick that came from the backup says so. The other modalities' test
buttons are left exactly as they were: they resolve keys the same way
`builtins-workers.ts` does, so they were already faithful.

Also hardened the embedding failover classifier, which decided 4xx-vs-5xx by
searching the message for any three-digit number — so an error mentioning a
dimension count or a port could be read as a client error and strand the caller
on a dead primary. It now prefers a status the error actually carries, and the
message fallback is anchored to the reported-status position. It stays separate
from chat's `classifyChatError` on purpose, with the reason written down: that
classifier reads a structured status the embedding adapters do not throw, and
its retryable set would drop 501 and proxy 52x — exactly what a self-hosted
primary behind a tunnel returns when it is down.

**Separately, `lib/auth` had five copies of its signature check.** There was a
shared `sign()` but no shared verifier: the split-on-dot, HMAC and
constant-time-compare preamble was pasted five times, differing only in which
kind byte followed — duplicated constant-time comparison in the module 265
others depend on. They now share one verifier, and the file splits along the
boundary its own comments already drew: `auth/tokens` (pure crypto),
`auth/session` (cookies, headers, `auth.users`) and `auth/request` (reading a
credential off a Request), behind an unchanged `@/lib/auth` façade. Four bearer
parsers that had genuinely diverged on whitespace become one, with the
null-vs-empty rule the gates depend on stated and tested; the rate-limit denial
shared by the four credential-exchange endpoints and the SSO origin check move
to `auth/preflight`. No behaviour changes — the kind-isolation matrix is now
pinned by a test that mints every credential and offers it to every verifier.

**The ten workers each hand-wrote the same shell**, and the copies had drifted
where it shows least: one shut down synchronously, two exited from a
`setTimeout` racing their own cleanup, and none bounded how long shutdown may
take — so a wedged `boss.stop()` left a container that looked alive and did
nothing until Docker's grace period ran out. `runQueueWorker` / `runWorker` now
own that shell; 1053 lines of worker become 715. Three things the fleet did not
have: signal handlers installed BEFORE setup (the three workers that block in
`waitForOwner` on a fresh brain previously met Node's default handler), a
shutdown deadline that exits non-zero and says so, and an explicit keep-alive —
"stays up" had been an accident of whatever handle setup happened to create.
Smoke-tested against a live Postgres: all ten start and stop cleanly in ~0.5s,
and a teardown that never resolves exits at 15.3s.

Separately, `pnpm dev` started **seven** of the ten workers. calendar, microsoft
and push each have a dev script and a production container and had simply never
been added to the list, so three ingest paths were dark locally while looking
fully wired.

**A deleted git worktree destroyed the local database, and could again.** The
dev stack mounts `${MANTLE_DATA_DIR:-./data}/postgres` relative to compose's
working directory, and the project name is pinned — so running it from a
worktree does not give you a separate stack, it gives you the SAME containers
pointed at a DIFFERENT data directory. A stack brought up inside a worktree put
Postgres' data there; removing the worktree pulled the directory out from under
a running database. `scripts/dev-compose.sh` now resolves the original clone
and operates there, `reset.sh` resolves its wipe target the same way, and the
rule is written into CLAUDE.md. Also `infra:psql` ran `docker exec -it
mantle_pg` — the PRODUCTION container name — so on a host running both stacks it
opened a psql session on production.

**The Runners screen 500'd on a restored brain.** The engine-absent guard knew
42501, 3F000 and 42P01 — all of them about schemas — but DBOS keeps its journal
in a separate DATABASE, and `pg_dump` is per-database, so a brain restored from
a bundle has none and Postgres answers `3D000 invalid_catalog_name`. A
provisioned cluster served by a read-only role says 42501 instead, which is why
the workstation passed and the deployed demo failed.

## 0.216.7: Adding a Microsoft scope quietly killed every older account (branch claude/sharepoint-auth-directory-listing-d78be4)

**A connected Microsoft account had a shelf life measured from the last time we
edited a constant.** Every token refresh asked Azure for the app's _current_
scope list, but on the refresh leg Azure only honours scopes the user actually
consented to — anything beyond that set is not a widened grant, it's a rejected
request. So the day `Mail.Send` joined the list, every account connected before
it stopped being refreshable: `invalid_grant` / `AADSTS65001, the user has not
consented`. The account kept working until its access token expired, then went
dark, and the only cure was a reconnect nobody knew to perform.

The refresh no longer sends `scope` at all — omitting it re-issues exactly the
consented set, which is also what comes back on the response, so the granted
scopes we record (and gate outbound send on) stay accurate. The authorize and
code-exchange legs still ask for everything, because that is where consent is
actually given.

**The failure was also invisible from both ends.** Server-side, the refresh
error was recorded onto `ms_accounts.last_sync_error` _inside_ the transaction
it then aborted by rethrowing — the write rolled back with everything else, so
an account that had been failing for a fortnight still read as healthy. It is
now written after the transaction unwinds. Client-side, a token failure threw a
plain `Error` with no status, so the drive browser's "reconnect the account"
branch never fired and the folder picker said only _Could not list the folder.
Try again_ — advice that could never work. `invalid_grant` now carries a 401,
which is the branch that tells the truth, and the browse route logs the
underlying Graph error instead of swallowing it.

## 0.216.0: The pictures inside your documents (branch claude/mantle-image-extraction)

**Every parser in the stack was text-only, so a diagram in a Word file or a
screenshot in a PDF manual was dropped on the floor** — invisible to recall and
to display alike. Some answers cannot be described, only shown: a screenshot of
a settings screen _is_ the answer to "how do I configure this". Documents now
give their pictures up.

`extractEmbeddedImages` mirrors the text path's three tiers — docx through
mammoth's parsed document, pptx/xlsx/ODF through the zip and its relationship
files, PDF through pdfjs's image XObjects, and the legacy binaries through
Tika's `/unpack/all`, a capability that container always had and we had never
called. Extracted pictures become ordinary image files under
`files/extracted-images/<document>/`, which is what keeps the change small: the
extractor already indexes images (vision describe plus OCR, which reads the
labels _inside_ a screenshot), and Pages already embeds a stored image by node
id.

**Reading order is the feature, not a detail.** A manual's screenshots are only
useful in sequence, and listing the media folder gives the wrong answer — part
numbering reflects when a picture was first embedded, and an image reused twenty
times appears once. So each extractor walks the document body and resolves
references to parts: slides in numeric order, sheets in workbook order, pages in
page order. Names follow a cascade of alt text, caption, then nearest heading,
rejecting Office's defaults (`Picture 3`) which look like names but say nothing;
titles carry meaning while filenames stay mechanical and zero-padded, so a plain
listing is reading order and a reworded caption can never orphan bytes.

Retrieval needed one addition. A vision worker looking at a cropped screenshot
writes "a mobile settings screen with several input fields" — true, and useless
for finding it, since nothing there names the manual or the step. Each image
stores its provenance and it is folded in ahead of the vision text, so the
summary, the embedding and the chunks all know where the picture came from.

**No model runs during extraction, and that is the point.** A sixty-slide deck
carries a hundred images — logos, bullets, one icon per slide — and describing
them all would be a hundred LLM calls. Pulling bytes out is free and always
happens; only survivors of deterministic filters (container, pixel dimensions,
byte floor, duplicate collapse, thirty per document) are worth a vision call.
The byte floor is deliberately _low_: flat line art compresses to about 2 KB, and
an initial 8 KB floor rejected precisely the diagrams this exists for. Pixel
dimensions do the real filtering.

Showing one is `show_image` in chat and `![alt](media:<file-id>)` in a page — no
new page machinery, since that syntax already resolved to a stored file. A
`visual_answers` skill carries the judgment: show rather than narrate, put each
step's screenshot beside its step, and never invent a file id. (At the time this
shipped, `show_image` did **not** place a picture where it was called: the chat
surface clumped every image from a turn into a strip below the whole reply. See
"A picture where the sentence needs it" below, which made the inline form work
in chat too.)

SVG is accepted, and is the best case rather than the risky one — vector stays
crisp at any zoom. It is safe because `safeDownloadHeaders` already serves it
under a sandboxed, network-less CSP and both display paths embed through `<img>`,
where SVG scripts never run. Office hides an inserted SVG behind a raster
fallback, so the OOXML walk prefers the vector; without that, an EMF fallback
would be dropped and the diagram would vanish with no error. EMF and WMF
themselves are dropped — no browser renders them — and scanned PDFs are left to
the existing OCR path rather than being mined for "figures" that are really just
pages.

Existing documents are swept by `pnpm -C server/web extract:images-backfill`,
dry-run by default. The documents themselves are free: the image pass sits ahead
of the extractor's already-extracted guard, so no text, summary or embedding
work re-runs.

Fixed while here: `upsertFile` reset a file's title to its filename on _every_
upsert, so any deliberately-titled file silently reverted on re-ingest.

## 0.213.1: The rest of the "all good" over a dead brain (branches feat/healthcheck, feat/sanity-services, feat/test-timeouts)

**Four layers now have to agree before an install calls itself healthy.** The
installer work closed the reporting side; this closes the two places that were
still capable of staying quiet.

**The web container's healthcheck notices it has no network.** When a published
port can't bind, Docker abandons that container's whole network setup and the
process keeps running — attached to nothing, unable to resolve postgres,
unreachable by Caddy. Every HTTP-only check passes there, because 127.0.0.1
_inside_ the container works perfectly. It now asks `os.networkInterfaces()`
for a non-internal interface before asking whether the server answers.
Deliberately not a probe of postgres: Caddy gates on this check, so folding a
peer's health into it would let a routine database restart take the front door
down. "Do I have an interface" answers the real question and depends on nobody.

**The health check names services that were never created.** Everything else
can only judge containers that exist, so a service that failed to be created
dropped out of the report entirely. Removing `tika` from a live stack used to
read "All good — 23 healthy"; it now names it and exits non-zero. Safe because
the expected list honours `COMPOSE_PROFILES` from the install's own `.env` — an
opted-out embedder isn't reported missing, `sandboxd` is expected once
sandboxes are on.

Two bugs surfaced while building it. Repeating a label filter with the **same
key ANDs the terms**, so a query for two compose projects at once matches
nothing — the straggler cleanup in `uninstall.sh` was built on the opposite
assumption and was a silent no-op. And `sanity.sh` derived the stack directory
from its own location while accepting an env-file override, so `--stack-dir`
could read one install's `.env` against another's compose file; it honours
`MANTLE_STACK_DIR` now, and the installer passes it.

**Test timeouts, separately.** Two tests failed the pre-push gate on a green
tree, passed alone in 1.7s, and never failed on macOS. Both load modules
_inside_ the test body, so module resolution and the esbuild transform are
billed against the 5s `testTimeout` — and vitest runs about one worker per
core, so on a 24-core box under real load a `require('mathjs')` costing 411ms
idle sails past five seconds. `testTimeout` is now 15s, and mathjs moved to a
module-scope import so 18MB leaves the per-test budget entirely.

## 0.213.1: An uninstaller, and a project-name bug it exposed (branch feat/uninstall)

**`scripts/uninstall.sh`** — there was no supported way to remove Mantle, so
everyone improvised, and the improvised version is the one that eats a
database. It splits the operation in two, because only one half is reversible.

The default removes containers, networks and named volumes and **keeps your
data**: postgres, the object store, files and backups are bind-mounted into
`MANTLE_DATA_DIR`, and the only named volumes are a tailscale socket and
Caddy's cert cache — so a re-install brings the same brain back with the same
keys. `--purge` additionally deletes the data directory and `.env`, which is
the brain plus `MANTLE_MASTER_KEY`; without that key a vault cannot be
decrypted even from a later backup, so it asks you to type `PURGE` rather than
press `y`. `--dry-run` prints the blast radius and changes nothing, `--images`
reclaims the ~4 GB of pulled images, and the whole thing refuses to run against
the `mantle-dev` development stack or without a terminal to confirm on.
Root-owned data (containers create it as root) is removed via sudo where
available and otherwise through a throwaway container — no password needed.

Writing it surfaced a bug in the installer merged earlier this cycle: port
ownership was keyed on a project name derived from the stack **directory**, but
both compose files set `name:` explicitly, and that wins. On any box not
installed into a directory literally called `mantle`, ownership detection
would have failed and every re-run would have relocated a working front door to
:8080. Now read from the compose file, with compose's own precedence.

Also fixed in both scripts: probing for a controlling terminal leaked
`/dev/tty: No such device or address` onto stderr in a piped or detached run —
redirections apply left to right, so the failure printed before `2>/dev/null`
took effect.

## 0.213.1: Onboarding: orientation before the first message (branch feat/onboarding-tutorial)

**The last screen said "you're all set" and handed you to the assistant.** It
now says what to do with it, in four lines total.

The lead carries the thing that makes the rest cohere and that nobody guesses:
Mantle takes in whatever you give it and indexes it automatically — there is
nothing to tell it to learn or remember. People arriving from chat assistants
go looking for a "remember this" step, and since no builtin exposes that verb,
the search ends in doubt about whether anything was stored at all.

Then three items, and deliberately no more. Files are indexed on arrival, so a
document can be asked about the moment it lands (large ones take a minute —
extraction is a concurrency-capped queue, not an instant embed, and the copy
says so rather than promising magic). Email is gated on the contacts list: no
contacts means nothing inbound is ingested, which is indistinguishable from a
broken mail setup unless you're told it's deliberate — with the real carve-out,
that your own mail always comes in. And everything else happens by asking.

## 0.213.1: Installer: guided setup, honest health checks (branch feat/install-probe)

**An install can no longer report itself healthy when it isn't.** A host port
already holding `:3000` made Docker abandon the web container's entire network
setup; it stayed `running` and `healthy` — its healthcheck only probes inside
itself — with no network, no postgres, and unreachable by Caddy. The sanity
check then confirmed the illusion: it probed `http://localhost:3000` first and
accepted any 2xx–4xx, so the squatter on that very port answered with Mantle's
own `307 → /login`. "All good — 23 services healthy" over a dead brain.

Now: the web container's debug port is configurable (`MANTLE_WEB_DEBUG_PORT`)
and the installer picks a free one; the health check probes the **front door**
and proves Mantle answered via `/api/auth/bootstrap-state` instead of trusting a
status code; a container running with no network or an unbound published port
fails loudly; and the check's verdict is the installer's verdict — a failure
ends in "Installation incomplete" and a non-zero exit.

The front door's host ports moved the same way (`MANTLE_HTTP_PORT` /
`MANTLE_HTTPS_PORT`), because a busy :80 killed a container that matters far
more than the debug tunnel. Without a certificate the installer just moves to
8080 and prints the address with its port; with a domain it refuses to move and
says why — HTTP-01 is answered on 80 and TLS-ALPN-01 on 443, so any other port
means no certificate, ever. `--behind-proxy` covers the box that already runs
nginx: Caddy on loopback:8080, the existing proxy keeps :443.

That also fixed a live bug in `MANTLE_SERVER_ORIGIN`, which the client app
serves to the browser as `apiBase`: it was hardcoded to `http://localhost` for
every non-domain install, so a `--lan` box sent every remote browser's API call
to its OWN machine. It now tracks the address the installer actually tells you
to open, port included.

The installer also asks the question that shapes the install — a domain with
HTTPS, this machine only, or this machine's network — instead of one yes/no
about a domain. `--localhost` binds the front door to loopback
(`MANTLE_BIND_ADDR`), which is the only thing that genuinely keeps a brain off
the network given a published Docker port bypasses the host firewall. A domain
is verified before TLS is enabled — every A **and** AAAA record against the
box's public and local addresses, via getent then dig/host — and a mismatch
offers a re-check, plain HTTP, another domain, or a clean stop rather than
letting Caddy burn that hostname's Let's Encrypt limit; unattended, it falls
back to HTTP instead of proceeding into a doomed request. Prompts read from
`/dev/tty`, so `curl … | bash` can ask real questions instead of answering them
all from an empty stdin. Disk, memory and ports 80/443 are checked before the
~2 GB pull.

## 0.206.1: CLI Sandboxes (branch feat/cli-sandboxes)

**The coder agent gets a computer that isn't the brain's.** Persistent
isolated Ubuntu sandboxes managed by a new `sandboxd` supervisor (the third
docker-socket holder, fixed-verb by construction), opt-in per box behind the
`sandboxes` compose profile: clone and explain a repository, evaluate
untrusted code, build a service — with the work in a `/files` host dir that
outlives the container. Services published from a sandbox become normal
integration tool groups through a bearer-gated proxy (the SSRF guard's one
deliberate, test-pinned exemption); a keyless in-sandbox Claude Code MCP
toolbelt gives structured Read/Edit/Grep/Bash; three egress tiers (`full` /
`balanced` allowlist-proxy / `none`); a batteries-included
`titanwest/mantle-sandbox` base image (~5 s create-to-toolchain); a
`/sandboxes` master-detail surface; and the `sandbox-work` skill so the
grant arrives with its doctrine. Migrations 0138–0139; verified on the
workstation via four tool-layer batteries plus an 8/8 compose-profile demo
([full entry](docs/_changelog/unreleased-cli-sandboxes.md),
[feature doc](docs/sandboxes.md)). Version assigned at the release cut.

## v0.204.0 — 2026-07-26

**The team workspace reads inline — and the split mis-detection is fixed.**
Selecting a shared page, table, note, task, event, file, folder or formula in
`/team` (or the hub) renders the content in the reader pane itself: a new
`GET /s/<token>/view` returns the presenter payload as JSON (same
authorization as the `/s` page, cookie or bearer), and the share presenters
moved to `@mantle/web-ui/share` so both apps render one implementation. No
iframe, no "opens on the brain's own site" card. Pages arrive as
server-sanitized HTML; apps keep their `AppSandbox` execution sandbox.

Underneath sat the bug that produced that card: the client treated
"`MANTLE_SERVER_ORIGIN` configured" as "the API is cross-origin" — but the
installer sets it unconditionally, so **every default one-domain deployment
read as split**: redirect cards instead of content, bearer-only member
sessions, needless SSO detours. `isCrossOrigin()` now compares real origins,
and `POST /api/team/sso` with no `next` answers 204 + Set-Cookie — the silent
bearer→cookie upgrade existing sessions get on their next load. A genuinely
cross-origin client keeps the old top-level SSO behavior. No migrations, no
compose or config changes; e2e 31/0 across both topologies
([full entry](docs/_changelog/0.204.0.md)).

## v0.203.0 — 2026-07-25

**The formulas workbench.** `/formulas` becomes a place you can author a
calculation, not only read one: a signature calling-contract (`signatureOf` —
what must I hand this formula, per target, statically), a guided editor with a
live in-browser validation rail over one form+YAML draft, sharing a formula as
a `/s` live calculator (static equations + warnings render with no JS; only
the calculator is an island), Euler the mathematician specialist, and five
instructional seed formulas that double as the arithmetic regression suite.

Carries two pre-existing **fleet-wide** fixes found en route: copied share
links pointed at the client origin (which does not serve `/s` — broken for
every node type since the member carve), and `client/web` Tailwind never
scanned `packages/web-ui`, so every Switch and Checkbox rendered with no
checked state ([full entry](docs/_changelog/0.203.0.md)).

## v0.202.1 — 2026-07-25

**Release-engineering fix — use this tag, not v0.202.0.** The split's release
matrix (its first real run) collapsed to arm64-only: `platform` lived only in
the matrix `include`, whose entries merge into existing combinations with
later includes overwriting values earlier ones added — so both targets built
arm64 twice, and `mantle-{server,client}:v0.202.0` + `:latest` published as
**arm64-only manifests** unusable on amd64 boxes. (The server image's
`node:sqlite` probe caught it; the client had no such gate and published.)
No code changes vs v0.202.0.

- `platform` is now an original matrix dimension (a true 4-job cross
  product); the `include` entries only attach the runner.
- Two new tripwires in the merge job: exactly one digest per architecture
  BEFORE anything is tagged, and the pushed manifest must list both
  platforms — for both targets, closing the client's gateless publish.

## v0.202.0 — 2026-07-25

> **Do not deploy this tag** — its published images are arm64-only (release
> matrix bug, fixed in v0.202.1). Everything below shipped correctly in
> v0.202.1.

**The server tier runs Hono now — Next.js is removed from `server/web`.** After
the member carve (v0.201.0), `server/web` was an API-first tier: the whole
`/api/**` plane plus a handful of render surfaces, with almost no React left.
Carrying the full Next.js runtime — App Router, RSC, the Edge middleware
sandbox, `next build` — to serve JSON and two static pages was pure weight. So
`server/web` now runs a **Hono app under `@hono/node-server`, executed by
`tsx`** — the same runtime `server/api` and the workers have always used. Boot
is a sub-second `tsx server/main.ts`; there is no compile step. `client/web`
stays a Next.js app, untouched.

- **The gate is a faithful port of the Edge middleware.** Session-HMAC verify,
  the `k:'m'` mobile bearer, `?at=` asset tokens, `PUBLIC_PATHS`, and CORS
  (including the wildcard refusal on the credential-minting `/api/auth/**`
  paths, preflight-before-auth) all moved to `server/middleware/gate.ts`.
  Request path/method now travel via `AsyncLocalStorage` instead of injected
  `x-mantle-*` headers.
- **Route files kept their shape.** A local `NextResponse`/`cookies()`/
  `headers()` compat shim (`server/http-compat/`) and a generated,
  precedence-sorted route manifest (288 `app/**/route.ts` handlers, lazily
  imported and adapted onto Hono) mean the ~280 route files carry the same
  handler convention behind the seam — a mechanical, reviewable diff, not a
  rewrite. Migrating individual routes to native Hono idioms is optional
  future cleanup.
- **Render surfaces are hand-rolled, no Next renderer.** `/s/<token>`
  server-renders via `react-dom/server` with three client islands
  (app/table/token-prompt) bundled into `public/share-runtime/` (Tailwind v4
  CLI compile + esbuild + KaTeX); `/print/pages/<id>` is a plain HTML template
  around `renderPageDoc`; `/login`, `/hub`, `/team/*` are redirect stubs.
- **The HTTP contract did not change.** Same routes and shapes, same port
  (3000), same `/api/health`, and **no new env vars**. e2e is green in both
  topologies (29 passed / 0 failed), with SSE client-abort, 8 MB multipart
  upload, and share-asset `Range` verified live under the node server.
- **The Docker server image drops the compile step**: `build` is asset
  generation only (app-runtime, route manifest, share-runtime), and `CMD` is
  the exec form `pnpm -C server/web exec tsx server/main.ts` — exec, not the
  run-script form, so `SIGTERM` reaches the server instead of dying in the
  package-manager wrapper (`docker stop` settles in ~0.2 s rather than burning
  the full 10 s grace and taking a `SIGKILL`). The client target is unchanged.
- **`pnpm dev:fe` now runs `client/web`.** The client app is zero-secret and
  natively detached, so the old bearer-minting machinery is gone — you sign in
  on the login page. Config moved to `client/web/.env.detached.local`
  (`MANTLE_REMOTE=…` only; the legacy `server/web` file auto-migrates). The
  remote box must allowlist your dev origin (`http://localhost:3000`) in
  `MANTLE_API_CORS_ORIGINS` — the wildcard never covers `/api/auth`. See
  [`docs/db-less-dev.md`](docs/db-less-dev.md).
- **Scheduled backups work again on PostgreSQL 18 boxes.** The image shipped
  the PostgreSQL 17 client, and `pg_dump` refuses to dump a server newer than
  itself — so from the moment a box moved to pg18, every scheduled backup
  failed silently. The image now ships the **18** client (a newer `pg_dump`
  handles older servers, so pg17 boxes are unaffected). After upgrading, run
  one manual backup (Settings → Backups) to confirm the pipeline is alive.
- **Migration guide:** [`docs/upgrading-to-v0.202.md`](docs/upgrading-to-v0.202.md)
  — the full path from the single-image era to the split (DNS, env additions,
  compose adoption, per-box smoke checklist, the pg17-era notes, rollback).
- **The runtime moves to Node 26** (`26.5.0`, V8 14.6) — base image
  `node:26-slim`, `engines: node >=26`, `.nvmrc` and CI matched. Node 26 is the
  _current_ line, not yet LTS; it promotes around Oct 2026, so until then this
  pin rides ahead of LTS deliberately, for the V8 and stream performance work.
  Nothing in the application tree needed changing: the only native/wasm
  dependencies (`@napi-rs/canvas`, `libsodium-wrappers`) are N-API/wasm and
  survive the ABI 147 bump untouched, and the `node:sqlite` engine probes that
  back Tables v2 and the per-app broker — the exact things a runtime bump would
  break — pass unchanged.
- **The image's base OS moves with it: Debian 12 (bookworm) → 13 (trixie)**,
  since that is what `node:26-slim` is built on. This broke the image build
  until fixed: the PostgreSQL apt repo line hardcoded `bookworm-pgdg`, which
  does not resolve on trixie, and `apt-get install postgresql-client` failed
  outright. The codename is now **derived from the base image**
  (`. /etc/os-release` → `${VERSION_CODENAME}-pgdg`) so the next base bump
  can't reintroduce it. Anything else that assumes bookworm package names in
  an image layer is worth a second look.
- **The brain's appearance is server-rendered — one delivery path.** The
  colour theme + the two display fonts (system-wide: they live on the anchor
  owner's profile row, so one admin choice brands every surface and every
  browser) now render straight into the `<html>` tag as attributes + inline
  font vars, everywhere: the client app's root layout fetches the new public
  `GET /api/appearance` server-to-server (30s cache, 2s timeout, fail-soft —
  a page never fails over branding) and the share/print surfaces read the DB
  directly. The old localStorage before-paint scripts are DELETED, not
  coordinated with: the document arrives correct, the client providers read
  the attributes back as initial state, and the theme-flash on a
  never-visited browser (which the client-origin split would have made
  universal) is gone. Semantics: share/print surfaces are the brain's brand —
  the owner's appearance is the only appearance, including branded PDF
  exports (still forced-white paper); a default choice is the absence of the
  attribute. The font picker also gains a home it never had: Settings →
  Appearance → Typography (it was previously mounted only on an unrouted
  demo page, so display fonts could not be set from the UI at all).
- **Footprint** (measured back-to-back on one host, idle boot): server image
  **1.81 GB, down from 2.01 GB** (the `.next` output is gone); settled RSS
  ~**643 MB vs ~683 MB** under `next start`; boot-to-ready ~3.2 s vs ~2.4 s —
  the +0.8 s is tsx transpiling TypeScript at startup (the same trade
  `server/api` and every worker already ship with), not request-path cost.
  The multi-minute `next build` disappears from the image build entirely.

## v0.201.0 — 2026-07-24

**The member carve — the split now covers the team surfaces.** `/team`,
`/hub` and the owner's `/team-admin` move off the server app into the client
tier, completing what v0.200.0 started: the server app's UI is now render
surfaces only (`/s/<token>` shares, `/print`, the login stub).

- **The team credential goes bearer-shaped.** The signed team-chat value is
  minted either as the classic cookie (same-origin) or as a bearer
  (`POST /api/team/auth {mode:'bearer'}`, held by the client app and sent as
  `Authorization`). One format, two carriers; the same per-request membership
  liveness — revoking a member still locks them out mid-session — and the
  raw-contact-token bearer (the MS Teams seam) is untouched. No ambient
  credential cross-origin means no CSRF surface.
- **Members ride the client origin.** The workspace, forum and hub fetch
  through the new `@mantle/web-ui/team-fetch` transport; live turn streaming
  is a fetch-based SSE reader (Last-Event-ID resume) because EventSource
  can't carry a bearer. Old `/team` bookmarks redirect from the server
  origin; members re-enter their 8-char token once (deliberate: forwarding a
  30-day credential through a URL fragment was rejected — fragments land in
  history and session stores).
- **Share reading hops origins safely.** Opening a briefing/team share from
  the client origin goes top-level through `POST /api/team/sso` — the bearer
  rides the form BODY (never a URL), a fresh server-origin cookie is minted,
  and `/s/<token>` renders exactly as before. Cross-origin iframes are not
  used (they can never carry the cookie, and third-party cookies are dying).
- **The designated hub app stays first-class**: the sandbox host page
  attaches the bearer to the app brokers (`bundle`/`tool-broker`/
  `db-broker`), which now accept it and answer CORS preflights — only those
  three `/s` sub-paths, nothing else.
- **`/team-admin` under the owner bearer**: per-tab `GET /api/team-admin/*`
  routes + a client page; "mark read" is now an explicit action, not a render
  side effect.
- e2e grows `team-bearer.spec` (exchange, cookie-free workspace, SSO
  open-redirect table, broker CORS scoping) + a team-admin smoke; the full
  suite gates both topologies.

## v0.200.0 — 2026-07-24

**The true server/client split.** Mantle is now TWO applications shipped as two
images from one lockstep release: **`mantle-server`** — the headless backend
(the full `/api/**` surface, the DBOS runner, every worker, and the public
surfaces: `/s/<token>` shares, the `/team` workspace, `/hub`, PDF print) — and
**`mantle-client`** — the owner UI, a ZERO-SECRET Next app holding no database
connection, no session secret, and no server code, driving the server origin
purely over bearer + CORS. Run the server alone for a headless brain; point any
client at any server via one env var (`MANTLE_SERVER_ORIGIN`, read per-request
— one prebuilt client image serves every box).

Under the hood: the owner web session is a first-class bearer (30-day tokens
via `POST /api/auth/token`, atomic rotation via `/token/refresh`, per-device
revocation with a **Signed-in devices** panel under Settings → Security); PDF
export works over ANY auth transport (the exporter mints its own short-lived
internal render cookie for the Chromium sidecar); the shared UI layer lives in
`packages/web-ui`; and an ESLint boundary makes a server-value import in the
client tier a build error. Deploys: `docker-compose.yml` (server) +
`docker-compose.client.yml` (client) share one `.env` and one
`MANTLE_IMAGE_TAG`; the server Caddy gains an `app.<domain>` vhost
(`MANTLE_CLIENT_SITE_ADDRESS`); the updater rolls and drift-checks both stacks.
A new end-to-end Playwright net (owner flows, SSE, asset tokens, shares, team
tokens, PDF, mini-app sandbox — run in BOTH topologies) gates the whole arc,
and set `MANTLE_PUBLIC_URL` on every box: the `NEXT_PUBLIC_APP_URL` server-side
fallback is deprecated.

## v0.160.2 — 2026-07-23

**Postgres 18 is the default; Tika and Chromium bumped.** The bundled database moves
to PostgreSQL 18 (pgvector `pg18` = PG 18.4 + pgvector 0.8.5) — fresh installs come
up on 18 directly. Postgres 17 → 18 is a _major_ upgrade for an existing box (it
needs a dump/restore, not a tag swap), so the image is env-gated via
`POSTGRES_IMAGE_TAG` (default `pg18`; pin `pg17` to defer), and the service now sets
`PGDATA=/var/lib/postgresql/data` — the pg18 images moved the default data path and
otherwise refuse the existing bind mount. Full per-box migration runbook and rollback
in [`docs/postgres-18-upgrade.md`](docs/postgres-18-upgrade.md). Also bumped: Apache
Tika `3.3.0.0 → 3.3.1.0`, browserless/chromium `v2.54.2 → v2.55.0`, and the Ollama
(`0.32.2`) and Tailscale (`v1.98.9`) default image pins.

## v0.137.0 — 2026-07-16

**Tables v2.2: export formats + linked reference columns.** Export any table
straight from the grid via a format dropdown — **Excel (`.xlsx`)**, **Markdown**,
or **CSV** (a multi-tab workbook exports every tab). Linked **reference
columns** (`type: 'reference'`, from v2.1) gain a first-class grid affordance: a
🔗 menu on a linked column header to **Change source…** or **Delete link**
(unlink keeps the cell values as plain text). A reference is a convenience
picker — the chosen value is copied as plain text, Excel data-validation style,
so `table_sql` sees an ordinary column; soft integrity flags values missing
from the source as `DANGLING REFS` in the profile, and removing a source
degrades the column to plain text with values intact.

A reference column **always stores as text** — the engine maps `reference →
select` at every storage / read / filter boundary via `storageType()`. (An
earlier cut of v2.2 explored per-column reference _modes_ — a checkbox variant
and a deferred multi — but they were removed before release: the checkbox mode
was flaky and the mode machinery widened the type surface for no user-visible
gain. A linked column now has exactly one behavior.)

**Deploy: tag-only bump — no migration, no compose change.**

## v0.136.0 — 2026-07-15

**Tables: reference columns from the grid + Excel-style cell expand.** Two UI
follow-ups to v2.1's reference columns, both grid-only (no engine/schema
change). (1) A **"Link to another tab…"** item in the column-header menu opens
a dialog to pick a source tab + column and turn the column into a cross-tab
reference — the shipped validation / draft-op / `ReferenceCell` pipeline does
the rest, so references are now creatable without the assistant. Retyping away
from reference clears the link. (2) Long **text/url cells** get an expander (⌘↵
save, Esc cancel): because the grid virtualizes on a fixed row height, the full
value opens in a portal popover instead of growing the row — no reflow, no
virtualization fight. Shipped after a 2-reviewer adversarial audit; fixes in
the same release (Esc-cancel now truly cancels; re-pointing a reference
refreshes its dropdown; a rejected op no longer wedges autosave).

**Deploy: tag-only bump — no migration, no compose change.**

## v0.135.0 — 2026-07-15

**Tables v2.1: multi-tab workbooks + cross-tab reference columns.** One Table
is now one SQLite workbook of N tabs (the Excel model): a tab bar switches
sheets, spreadsheet imports land every sheet as a tab of one node (the
sheet→tab flip — no more sibling tables), and a bare single-tab doc stays
byte-compatible with v2. New **reference columns** (`type: 'reference'`) offer
values from another tab's column, Excel data-validation style — soft integrity
(free text allowed, dangling values flagged in the profile, degrade-to-text
with values intact when a source is removed). An embedded **schema layer**
(data dictionary + join edges) backs `table_sql` and rides the corpus map as a
`schemaDigest`. The grid autosaves as **op batches** (`diffTableDocs` → the
`draft_rev` etag), scaling edits past the 10k window; reference cells get a
lazy typeahead editor (`?distinct=` on the rows route).

Shipped after a 3-reviewer adversarial audit; every confirmed finding fixed in
the same release. Notable fixes: formula↔stored column retypes are now DDL (a
retype used to leave the file unreadable); new-row runs and top-of-grid inserts
persist in the right order (op round-trip is now `applyOps(X, diff(X,Y)) === Y`);
autosave no longer drops edits typed during an in-flight save; the whole-doc
guards and truncation caps are draft-aware; `PUT /draft` carries the `if_rev`
etag; and file-replacing renames sweep stale `-wal` sidecars first. The
`draft-ops` route is now validated with a strict per-op schema.

**Deploy: tag-only bump — no migration, no compose change.** The `table-dbs`
mount and migration 0120 shipped with v0.134.0; v2.1 is code-only. Skill
bodies (`table_authoring`, `tool_grounding`) force-sync on the version bump.

## v0.134.0 — 2026-07-15

**Tables v2: sqlite-native table storage.** Each Table node now lives in its
own SQLite workbook file (`TABLE_DB_DIR`), with the Postgres registry row as
the lock spine (migration 0120, additive). Highlights: read-only `table_sql`
with a worker-thread watchdog; profile-only indexing (rows are never embedded
— schema/profile chunks + FTS trigram shadows replace row dumps); draft-op
batches with a `draft_rev` etag and WAL-safe commit-promote (VACUUM INTO +
atomic rename); windowed reads past the 10k materialize cap; `.sqlite` export;
part-splitting retired (2M-row explicit ceiling); lazy migration of legacy
JSONB tables plus a background sweep. JSONB dual-write is kept as the rollback
lever; blob retirement (`retire-table-blobs.ts`) lands next release.

**⚠️ Deploy note — compose refresh REQUIRED, a tag-only bump is not enough.**
This release adds the `table-dbs` volume mount (`TABLE_DB_DIR=/data/table-dbs`)
to the web and worker services. Refresh `docker-compose.yml` on every box
before `compose pull`, or table storage lands inside the container filesystem
and is lost on recreate. `db-dump.sh` and the scheduled backup now snapshot
the workbook files (VACUUM INTO) alongside pg_dump.

## v0.133.2 — 2026-07-15

**Hotfix 2: migration 0119's journal `when` predated 0118's**, and the
migrator gates on `when` > max recorded `created_at` — so boxes that already
ran 0118 skipped 0119 even with the journal entry present. Restamped to the
+1-day ledger convention; the journal guard test now also enforces strictly
increasing `when` values.

## v0.133.1 — 2026-07-15

**Hotfix: migration 0119 was missing its journal entry**, so the migrate gate
skipped it ("Already up to date") while v0.133.0's code queried the new
`content_chunks.search_tsv` column. Journal entry added; a new guard test
fails the suite whenever a migration .sql lacks a journal entry (or vice
versa). Boxes that rolled v0.133.0 self-heal on this release — the migration
SQL is idempotent.

## v0.133.0 — 2026-07-15

**Retrieval: hybrid passage search, spreadsheet profiles, corpus map.** Born
from a production recall audit. (1) `search_chunks` gains a keyword arm —
weighted RRF over the new `content_chunks` tsvector (migration 0119) with a
rescue floor, so exact rare tokens (error codes, field names, coined terms)
are findable even when they embed poorly; the responder's auto-context uses
it too. (2) Spreadsheets index as one profile chunk per sheet (headers +
sampled rows + honest coverage note) instead of thousands of embedded grid
rows — they were 74% of one brain's chunk table; full text still persists for
`file_read`. Versioned exports (date/`_version_NN` families) get their older
copies salience-down-ranked, newest self-heals. (3) Every responder turn now
carries a cached corpus map — branch-grouped titles (+ page/table one-liners)
on its own prompt-cache breakpoint, `memory_config.corpus_map_limit` to tune.

## v0.120.1 — 2026-07-07

**Duplicate block ids fixed + self-healing.** The page editor could mint two
blocks with one id (Enter-split copied the id; copy-paste re-imported it),
which made every later twin invisible to the block-level edit tools —
`page_block_get`/`update`/`delete` resolve the first match, so targeted
edits could land on the wrong block. The editor now re-mints ids on split
and paste (a new `appendTransaction` plugin in the `BlockId` extension keeps
the doc unique-id by construction), and server-side `ensureBlockIds` re-mints
any duplicate on read or save — first occurrence keeps its id, so held
addresses stay valid and already-corrupted docs/drafts repair themselves on
next touch, no migration. Also fixes `replaceBlock` id inheritance (the
"first new block keeps the target's id" contract was dead in production
because `markdownToDoc` mints ids at parse — every block update silently
churned the target's id).

## v0.120.0 — 2026-07-07

**Team Hub.** `/team` lands on a briefing hub — hero, curated briefing
cards, live brain stats, and Team Chat one tap away. Curation is just
sharing: the new **Team members only** toggle on a Page share puts it on the
hub; team-mode links now work for every content kind with automatic member
recognition from the hub. Full notes: `docs/_changelog/0.120.0.md`.

## v0.119.1 — 2026-07-07

**See what the validator sees.** v0.119.0's argument validation ships in
warn mode — recording what it _would_ correct while changing nothing. The
new **`/debug` → Tool validation** tab makes that telemetry readable without
SQL: the box's active mode (with what it means and how to flip it), flagged
calls per tool over a selectable window (repairs / unknown keys /
violations, violations highlighted), and each recent flagged call in full
detail — violation texts, did-you-mean suggestions, repair notes — linked to
its trace. Violations are the enforce-flip question; a cluster on one tool
usually means a schema bug to fix first. Clean calls write no telemetry, and
the page says so, so an empty tab means "nothing flagged", not "no data".

## v0.119.0 — 2026-07-07

**Tool calls stop being a wild card.** Until now, most of what kept an
agent's tool use correct was _prose_ — descriptions asking the model to pass
the right types, call things in the right order, and report honestly. This
release moves those rules into enforced machinery, end to end (the full
architecture: [docs/tool-reliability.md](docs/tool-reliability.md)):

- **Every call is validated against the tool's own schema.** Harmless drift
  is repaired automatically (`"42"`→`42`, a bare value where a list belongs,
  stringified JSON); real violations produce _teaching errors_ that name the
  field, what was expected, what arrived, and the closest valid alternative
  ("did you mean 'limit'?"), so the model fixes itself in one retry. Ships in
  **warn mode** (telemetry only, zero behaviour change); flip
  `MANTLE_TOOL_VALIDATION=enforce` per box once its violation profile has
  been reviewed.
- **Flail loops get cut short.** A call repeated verbatim after failing is
  warned at the 2nd failure and blocked at the 5th; a call that keeps
  returning the identical result is blocked as no-progress. Re-reads whose
  results change are never penalised.
- **The turn reports what actually happened.** When a turn runs out of tool
  budget, the model is handed the runtime's own ledger — "17 issued, 14
  succeeded, 2 failed, 1 queued for approval" — instead of being asked to
  remember. The same numbers appear under the reply in /assistant, with an
  always-visible notice when any call failed: the reply can no longer quietly
  omit a failure, and a queued action is never reported as done.
- **Outside content is fenced by provenance.** Results from user-authored
  HTTP tools — and recipes that ran one — are now wrapped in the same
  data-not-instructions fence as web pages, and error messages are scrubbed
  of instruction-framing (role tags, fake `[system]` markers) before the
  model reads them. A hostile API endpoint can no longer inject directives
  through either path. Fenced content itself is never rewritten — the
  boundary is the defense.
- **Outward-facing actions get the approval gate.** `email_send`,
  `email_page`, `page_share`, and `contact_delete` now default to operator
  approval on new brains (existing brains keep their settings — tighten
  per-tool in Settings → Tools).
- **Wrong-id calls teach instead of confusing.** Pages/tables tools check
  their ids up front and say exactly what's wrong — including the case no
  handler used to catch: "that id is a _note_, not a page."
- **Multi-block page edits are atomic.** New `page_blocks_apply` applies up
  to 50 block edits in one all-or-nothing call (one draft save; any failure
  aborts with the failing op named). The half-edited-draft failure mode from
  the v0.118.0 incident is now structurally impossible, and jobs like
  "wrap all 47 quotes" cost one call instead of ~95.

## v0.118.1 — 2026-07-06

**Boot reconcile works on multi-admin brains again.** Since the actor/anchor
split (v0.111.0), a brain with more than one admin had several `auth.users`
rows — and the boot reconcile's "single owner" check read that as an
unprovisioned install and silently skipped. Prompt, skill, and tool-group
updates stopped reaching those brains on upgrade. Owner resolution now keys on
the single anchor owner of the brain's content (with the old single-user check
as the fresh-install fallback), so upgrades propagate everywhere again.

## v0.118.0 — 2026-07-06

**Big page edits no longer die halfway.** A large SOP restructure on a production brain
exposed a chain of agent-editing failures, all fixed here:

- **Write batches are atomic.** The tool-loop's volume caps (40 calls/turn,
  15/tool) used to trip _mid-batch_ — a 10-delete batch got cut at 1-of-10 and
  left the draft half-edited. Caps now enforce at batch boundaries: a batch
  that starts under its caps always completes; when the budget ends the turn,
  the model is told explicitly so it reports what's done vs what remains.
- **`page_blocks_list` no longer lies about drafts.** It listed the published
  doc while the block-edit tools worked on the draft — so an agent looking at
  a broken draft saw a clean page and said so. The listing now reads the same
  editing baseline as the edit tools and flags `has_draft` /
  `draft_updated_at`; `page_get` flags the draft too.
- **Right tool for the job.** The pages agent now picks its edit strategy by
  size: block tools for targeted fixes, one whole-body `page_update_draft`
  pass for big restructures (with the markdown table pitfalls documented — a
  `# | …` header row parses as a heading, not a table).
- **Per-agent tool budgets.** `memory_config.max_tool_calls` /
  `max_calls_per_tool` override the flat caps; the pages agent ships with
  100/40. Specialist `memoryConfig` now force-syncs on upgrade (like
  prompt/model/params), so existing brains get the new budgets.

## v0.117.0 — 2026-07-06

**Team Chat — your team can talk to your brain.** Team members (the same
Contacts you mint team tokens for) get their own chat at **/team**: they enter
their token once and can ask the brain anything it knows — project history,
documents, decisions — with attachments and live streaming, in a private
thread that remembers them. What they _can't_ do is change anything: the team
responder is strictly read-only, and any "please update / fix / add this"
becomes a **request** in your review queue, where you (or a specialist) act on
it and send the reply straight back into their thread.

You stay in full control from the new **Team** screen (`/team-admin`): every
member's conversation is visible with unread badges, each answer links to its
full trace, open requests sit under their own tab, and a per-member access log
records every sign-in, question, and denial. Two guard rails worth knowing:
your **email and journal are excluded by default** — a clearly-labelled switch
(with a warning) is required before team answers may draw on them — and each
member is rate-limited with a daily turn cap, so a leaked token can't run up
your model bill. Revoking a member (or deleting the contact) cuts their access
instantly, mid-session.

## v0.116.2 — 2026-07-05

**The app docs caught up with the app platform.** The app-authoring guide (and
the matching Claude Code builder skill) now covers everything the recent
releases added: full-screen apps that own their own layout, the two share modes
and exactly what each one may do, per-app databases as a first-class store
(concurrent-safe, included in backups), and the assistant's read-only view over
app data. Release notes for 0.114.0–0.116.1 were also filled in under
/changelog.

## v0.116.1 — 2026-07-05

**Smoother concurrent access to app data.** App databases now use SQLite's
write-ahead logging, so reading and writing an app's data at the same time no
longer block each other. You'll notice it where it matters: a team-shared app
several people use at once, or the assistant reading an app's data while the app
itself is updating it — those now proceed without stalls or the occasional
"database is busy" hiccup.

## v0.116.0 — 2026-07-05

**Your assistant can read your apps' data.** If a mini-app keeps its own
database — a tracker, an inventory, a log — you can now just ask about it in
chat: _"how many open items in my tracker app?"_, _"what's in the inventory
table?"_. The assistant discovers which apps have data and reads it directly to
answer. It's **read-only** — the assistant can look but never change an app's
data — and it works across all your apps with no setup. (Apps with clearly named
tables and columns are the easiest for it to answer from.)

## v0.115.2 — 2026-07-05

**Your app data is now in the backup.** Mini-apps that keep their own database
(lists, trackers, anything an app stores) were living outside the regular
Postgres backup. The backup now snapshots every app database alongside it — a
consistent copy taken safely even while an app is in use — so a restore brings
your app data back with the rest of the brain. Nothing to do; it's part of the
standard backup from now on.

## v0.115.1 — 2026-07-04

**Shared apps got safer, and gained an activity log.** Public app links are now
strictly limited to the app's _own_ data — they can no longer reach your notes,
email, or other brain tools, so a "public" app can never become a window into
your private information. Team-shared apps stay full-featured for the people you
name, and every open, tool call, and data write is logged on the app's Activity
tab so you can see exactly who did what. Also tightened: the token entry screen
is rate-limited, and shared apps can only use built-in tools (never arbitrary
web or shell calls).

## v0.115.0 — 2026-07-04

**Share a mini-app with your team, full-screen.** A published app's Share
control now offers two modes. A **public** link is open to anyone who has it; a
**team** link asks the visitor for their team token (from their contact) and
lets in only your team members — every action they take is recorded against
them, viewable on the app's new Activity tab. Either way the app now opens in a
real **full-screen** frame, so dashboards and multi-pane layouts get the whole
window instead of a small embedded box.

## v0.114.0 — 2026-07-04

**Contacts can now be team members.** A new "Team member" toggle on any contact
mints that person a short access token (shown once — regenerate or remove them
to revoke it). On its own it changes nothing you'll see day to day; it's the
foundation for sharing apps with specific people, where the token both lets them
in and records who they are. Membership is the single source of truth: flip the
toggle off, or delete the contact, and their token stops working everywhere.

## v0.113.4 — 2026-07-04

**The cursor shows the moment an H1 is inserted.** A just-inserted empty H1
collapsed to a zero-width box, so the (correctly coloured since v0.113.3)
caret had nowhere to paint until the first letter arrived. The heading now
keeps a one-character minimum width.

## v0.113.3 — 2026-07-04

**You can see the cursor in an empty H1 again.** The Pages H1 gradient's
transparent text colour also hid the caret, so a freshly inserted empty H1
looked focus-less though typing worked. The caret is now pinned to the
theme's primary colour.

## v0.113.2 — 2026-07-03

**One version, one place.** The version badge next to the header wordmark is
gone — it duplicated the sidebar changelog link, which stays and now carries
the full build-identity tooltip (version · git sha · build date).

## v0.113.1 — 2026-07-03

**Centered page title, easier to read.** The floating title in the middle of
the header now uses the app font (Inter), smaller and bold, so longer titles
fit without truncating. The Bukhari script face is reserved for the wordmark.

## v0.113.0 — 2026-07-03

**Name your brain in the header.** A new **Site name** field in
Settings → Profile replaces the top-left "mantle" wordmark with your own
label — e.g. "Refinery" — so when you run several brains it's obvious at a
glance which one you're looking at. Leave it blank to keep the Mantle
wordmark; the header updates immediately after saving.

## v0.112.1 — 2026-07-03

**Complete release notes, in the app and in the brain.** Every release from
v0.82.0 onward now has an entry under /docs → Changelog (the 0.82–0.96 era was
backfilled from git history; 0.103+ notes moved into the per-version files the
reader and the Changelog collection actually use). Also ships the dev-tooling
fixes below.

### `pnpm reset` actually wipes the dev brain again

**`pnpm reset` actually wipes the dev brain again.** Since the v0.103 move
to bind mounts, `docker compose down -v` stopped deleting the postgres +
minio data (bind mounts survive volume removal), so `pnpm reset` claimed a
wipe it no longer performed. `scripts/reset.sh` now deletes
`${MANTLE_DATA_DIR:-./data}/{postgres,minio}` explicitly (via a container,
so container-owned files on Linux don't need sudo), shows the resolved data
dir in the confirmation prompt, and honors a root `.env` the same way
compose does.

- Docs caught up with the bind-mount reality: `architecture.md` §15 no
  longer documents the retired `mantle_pg_data` / `mantle_minio_data` named
  volumes (disaster recovery = `down` + `rm -rf` the data dirs);
  `deploy.md` §4 exports dev MinIO/files data with a plain `tar` off disk.

### Dev compose can no longer collide with a live prod stack

**Dev compose can no longer collide with a live prod stack.** The dev
compose (`docker-compose.dev.yml`) gets its own project name (`mantle-dev`)
and container names (`mantle_dev_pg` / `mantle_dev_minio` / `mantle_dev_tika`).
Previously it shared project `mantle` and the exact container names with the
prod `docker-compose.yml`, so bringing dev infra up on a host that also runs
a prod stack recreated the prod containers and took the live brain down
(2026-07-02 dev-box incident). Host ports are unchanged (54323 / 9000 / 9001
/ 9998), so existing `.env.local` files keep working.

- One-time migration on dev machines: old containers block the ports —
  `pnpm start` detects them and tells you to run
  `docker compose -p mantle -f docker-compose.dev.yml down` once (data is
  bind-mounted under `./data` and is reused as-is).
- `db-dump.sh` / `db-restore.sh` / `trace-node.sh` now autodetect the
  running container (`mantle_dev_pg` vs `mantle_pg`) and refuse to guess
  when both exist on one host; `MANTLE_PG_CONTAINER` still overrides.
- `sanity.sh` falls back to the `mantle-dev` project when the prod project
  has no containers.

## v0.112.0 — 2026-07-03

**Release notes your brain can read.** The changelog joins the documentation
system as a built-in collection: browsable under /docs and, once enabled
there, indexed by the brain — so "what changed in v0.99?" is answerable in
chat. Ships disabled by default; `_`-hidden folders stay out of every other
collection.

## v0.111.0 — 2026-07-03

**A calmer first screen, and frontend-only development.** The right-hand
Activity column starts hidden (expand with ⌘J; the choice sticks). New
`pnpm dev:fe` runs just the web app against a deployed brain — no local
Docker/Postgres; a box opts in via `MANTLE_API_CORS_ORIGINS` (plumbed through
compose). Runtime-verifying the detached path fixed three latent breaks
(layout onboarding gate, UsageCard's in-process DB read, cross-origin
credentialed fetches). First deployable image carrying v0.110.0.

## v0.110.0 — 2026-07-02

**Multiple admins, one brain** (untagged; ships in the v0.111.0 image).
Settings → Users manages additional full-admin logins (create / password
reset / delete) with a complete audit trail — logins, failed logins,
password changes, user management, and every mutating API call, attributed
to the acting login and durable past user deletion. Brain content stays
keyed to the anchor account; the anchor is undeletable, self-delete is
blocked, owner status is unreachable via the API.

## v0.109.3 — 2026-07-02

Completes the v0.109.2 sweep: the Tables grid's row/column IDs also used
`crypto.randomUUID()` bare (via `@mantle/content`'s table model), so table
editing would fail on plain-HTTP installs. Same fallback applied.

## v0.109.2 — 2026-07-02

**Assistant works on plain-HTTP installs.** Companion fix to v0.109.1:
browsers also remove `crypto.randomUUID`, `crypto.subtle`, the clipboard
API, and microphone access on non-HTTPS pages. The assistant composer
generated its idempotency key with `crypto.randomUUID()` and threw before
sending — pressing Submit silently did nothing. All client code now goes
through `lib/secure-context-fallbacks.ts` (UUID, sha256, copy-to-clipboard
fallbacks); voice input, which browsers hard-block over HTTP, shows a
clear "needs HTTPS" message instead of failing silently.

## v0.109.1 — 2026-07-02

**Login works on plain-HTTP installs.** On a no-domain install
(`MANTLE_SITE_ADDRESS=:80`, browsing by bare IP) the session cookie was
marked `Secure`, so browsers silently dropped it — login returned OK but
bounced straight back to the login screen, forever. Cookies (session +
Microsoft OAuth handshake) now take the `Secure` flag from the request's
actual scheme (`X-Forwarded-Proto`), so HTTPS installs behave exactly as
before and HTTP installs can actually sign in. Found on the first
plain-HTTP field install. HTTPS remains strongly recommended — see
`docs/installation.md` for pointing a domain at the box.

## v0.109.0 — 2026-07-02

**One install path.** The curl-able root `install.sh` now only bootstraps
(fetches the deploy bundle) and delegates configuration, startup, and
verification to the bundled `scripts/install.sh` — the same script used to
reconfigure a box later (`--domain`, `--check`). The deploy bundle now ships
`scripts/install.sh` + `scripts/sanity.sh`.

- `scripts/install.sh` gains `POSTGRES_PASSWORD` generation (kept on
  re-runs) and 80/443 port-in-use warnings.
- A release-tag `MANTLE_CHANNEL` now pins `MANTLE_IMAGE_TAG` to the same
  version, so bundle and image can't drift apart.
- Docs refreshed to match the product: online embedder default, the current
  onboarding wizard (system-status gate, Models, Memory), Sonnet 5 defaults,
  and this changelog added.

## v0.108.0 — 2026-07-02

- **Claude Sonnet 5 is the shipped default** for the assistant and the
  Sonnet-class specialists ($2/$10 per M tokens, 1M context — newer and
  cheaper than Sonnet 4.6). Existing brains: specialists move on upgrade;
  your assistant's model is operator-owned and never touched.
- Onboarding's OpenAI card is now GPT-5.5 (Azure-capable). Catalogs,
  pricing, and context tables updated for the new models.

## v0.107.2 — 2026-07-02

- **Fix:** re-saving an API key (e.g. resuming onboarding with a key already
  stored) hit a unique-constraint error that surfaced as a silent no-op.
  `setApiKey` now updates the existing key in place — with the ciphertext
  resealed against the existing row (AAD-safe).
- Onboarding surfaces request errors as toasts instead of swallowing them.

## v0.107.1 — 2026-07-02

- **Fix:** "Save & test" genuinely validates OpenRouter keys now — the
  models catalog is public (returns 200 for any key), so the probe validates
  against `GET /api/v1/key` first (bad keys get a clear 401 rejection).
- With a saved key and an empty field, the primary button becomes
  **Test saved key** instead of sitting disabled.

## v0.107.0 — 2026-07-02

- Onboarding's system-status panel gains a **Domain & HTTPS** row: proof-by-
  usage when you're browsing via the configured domain; DNS + server-side
  fetch verification otherwise.
- **Fix:** the installer never wrote `MANTLE_PUBLIC_URL`, so share/email
  links on installed boxes fell back to localhost. It's now derived from the
  chosen domain.

## v0.106.1 — 2026-07-02

- **Fix:** `text-embedding-3-large` via OpenRouter returned native 3072-dim
  vectors (the dimension parameter wasn't forwarded). The adapter now sends
  OpenAI's `dimensions` param and additionally truncates + renormalises
  (MRL) client-side, so the brain's 768-dim columns are always satisfied.

## v0.106.0 — 2026-07-02

- **System-status gate on onboarding step 1** — probes PostgreSQL, the
  pg-boss job schema, MinIO + bucket, Tika, and required secrets before the
  wizard begins; failures block Continue with a pointer to
  `scripts/sanity.sh`. A half-started stack now announces itself on the
  first screen instead of failing confusingly mid-wizard.

## v0.105.0 — 2026-07-02

- **Models step in onboarding** — curated, explained cards for the
  assistant's top-tier model and the background workers' fast model, running
  via OpenRouter (default, reuses your key) or **Azure OpenAI** (endpoint +
  key; OpenAI-family models). Choices apply at provision; everything remains
  changeable in Settings.

## v0.104.0 — 2026-07-01

- **Memory step in onboarding** — pick the embedding model
  (`text-embedding-3-large` recommended, `-small` budget) and route
  (OpenRouter — reusing the chat key, or OpenAI direct). The route is probed
  at 768 dims before the brain is pointed at it.

## v0.103.0 — 2026-07-01

- **Online embedder is the product default**; the local Ollama embedder is
  opt-in behind the `local-embedder` compose profile and no longer gates
  first boot (fixes fresh installs hanging on the model pull on restricted
  networks).
- **All persistent data bind-mounts under `MANTLE_DATA_DIR`** — postgres,
  minio, files, backups, app-dbs, Caddy certificates, ollama models. Nothing
  lives in named Docker volumes; `down -v` can't destroy data, and Caddy
  certs survive redeploys (no Let's Encrypt re-issuance).
- New `scripts/install.sh` (interactive + scriptable configurator with a
  DNS pre-check before enabling TLS) and `scripts/sanity.sh` (per-service
  health check with a clear pass/fail summary).
