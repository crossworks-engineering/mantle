-- Add the `reranker` worker kind: the search reranker, a model that orders
-- the passages a search found by how well each answers the query
-- (packages/search rerank.ts, docs/ai-workers.md, "The Reranker"). ADD
-- VALUE only: nothing here uses the value. Optional and OFF by default: a
-- fresh brain gets a disabled row at onboarding, an existing brain none; a
-- brain with no enabled reranker keeps the search's own order.
ALTER TYPE "ai_worker_kind" ADD VALUE IF NOT EXISTS 'reranker';
