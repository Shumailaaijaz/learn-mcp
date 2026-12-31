-- 011: an HNSW index: a map of which embeddings are near which, so a search needn't measure
-- every row. vector_cosine_ops must match the <=> in the query, or Postgres can't use it.
--
-- With a dozen rules per company Postgres ignores it, and measures every rule of the company:
-- exact, and faster. In a trial it switched to this index at 3,000 rules in one company. The
-- index is here now because building it later, on a big table, is slow and easy to forget.
CREATE INDEX policy_passages_by_meaning ON policy_passages USING hnsw (embedding vector_cosine_ops);
