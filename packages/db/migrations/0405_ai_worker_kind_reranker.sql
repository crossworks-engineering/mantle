-- Add the `reranker` worker kind: the search reranker, a model that orders
-- the passages a search found by how well each answers the query
-- (packages/search rerank.ts, docs/ai-workers.md, "The Reranker"). ADD
-- VALUE only: nothing here uses the value. The rows come from the manifest
-- seed (a required worker, ON by default); a brain with no enabled
-- reranker keeps the search's own order.
ALTER TYPE "ai_worker_kind" ADD VALUE IF NOT EXISTS 'reranker';
