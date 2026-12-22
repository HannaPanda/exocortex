-- Vectors of several lengths in one table (issues #153 to #155, ADR-146).
--
-- Until now the column was `vector(1536)` with one HNSW index over it. A local
-- model makes 768, 512 or 256 numbers, and its index has to stand complete
-- beside the old one before the search changes over. So the column loses its
-- length, and each length gets an index of its own.
--
-- An HNSW index needs a length, which is why each is built over the column
-- cast to it, and only over the rows that have it. A query is served by one
-- only when it says the same cast and the same condition: `cosineDistance` and
-- `indexedAt` in packages/database/src/embedding-space-guard.ts.
--
-- `embedding_index_space` keeps holding every model to one length, so rows of
-- one model never differ.

DROP INDEX "document_embedding_embedding_hnsw_idx";

-- Only the limit goes: no row is rewritten.
ALTER TABLE "document_embedding" ALTER COLUMN "embedding" TYPE vector;

-- `m` and `ef_construction` stay pgvector's defaults, as before.
CREATE INDEX "document_embedding_hnsw_1536_idx"
  ON "document_embedding" USING hnsw (("embedding"::vector(1536)) vector_cosine_ops)
  WHERE vector_dims("embedding") = 1536;
CREATE INDEX "document_embedding_hnsw_768_idx"
  ON "document_embedding" USING hnsw (("embedding"::vector(768)) vector_cosine_ops)
  WHERE vector_dims("embedding") = 768;
CREATE INDEX "document_embedding_hnsw_512_idx"
  ON "document_embedding" USING hnsw (("embedding"::vector(512)) vector_cosine_ops)
  WHERE vector_dims("embedding") = 512;
CREATE INDEX "document_embedding_hnsw_256_idx"
  ON "document_embedding" USING hnsw (("embedding"::vector(256)) vector_cosine_ops)
  WHERE vector_dims("embedding") = 256;

-- The read of the knowledge map and of the index overview, by model.
CREATE INDEX "document_embedding_model_idx" ON "document_embedding" ("model");
