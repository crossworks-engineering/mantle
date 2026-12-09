-- Add the `doclang_reader` worker kind: the DocLang reader, a page-picture
-- model (IBM Granite Docling V2) that reads one page into one DocLang
-- document (docs/ai-workers.md, "The DocLang reader"). ADD VALUE only:
-- nothing here uses the value. Optional and OFF: no brain gets a row by
-- itself (its route is the owner's own OpenAI-compatible endpoint, a Base
-- URL and a key). A brain with none runs nothing: the Agent pdf-doclang-read
-- then stops at `no_worker`.
ALTER TYPE "ai_worker_kind" ADD VALUE IF NOT EXISTS 'doclang_reader';
