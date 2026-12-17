-- Stage 3 of issue #406 (ADR-129): the remaining model calls on explicit
-- policies, and the space every embedding index was written in.
--
-- Nothing an existing call does moves:
-- * A person's own connections are released for what a person asks for
--   outside a run (titles, page symbols, the search's short answer, requested
--   compactions, pictures, AI columns) and for an automation in their own
--   personal workspace, which is what `USER_CONNECTION_PURPOSES` now lists.
--   New connections get the same list from the API.
-- * A workspace's connection is released for its automations too
--   (`WORKSPACE_CONNECTION_PURPOSES`): an automation in a workspace with its
--   own key is paid by that key, the deployment's otherwise.
-- * `embedding_index_space` records, per embedding model, the dimension and
--   normalisation its stored vectors were written with. A writer or reader in
--   another space under the same model is refused instead of mixed in. The
--   vectors that exist were written by OpenRouter at 1536 dimensions (the
--   column's own) and come unit length, so that is what is recorded for them.
--
-- Written by hand, like every migration here.

UPDATE "ai_provider_connection"
SET "purposes" = ARRAY(
  SELECT DISTINCT unnest(
    "purposes" || ARRAY['chat', 'image', 'title', 'icon', 'search_answer', 'compaction', 'fill', 'automation']
  )
  ORDER BY 1
)
WHERE "scope" = 'USER';

UPDATE "ai_provider_connection"
SET "purposes" = ARRAY(
  SELECT DISTINCT unnest("purposes" || ARRAY['automation'])
  ORDER BY 1
)
WHERE "scope" = 'WORKSPACE';

CREATE TABLE "embedding_index_space" (
  "model"         TEXT NOT NULL,
  "dimensions"    INTEGER NOT NULL,
  "normalization" TEXT NOT NULL,
  "fingerprint"   TEXT NOT NULL,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "embedding_index_space_pkey" PRIMARY KEY ("model"),
  -- `EMBEDDING_NORMALIZATIONS` in packages/contracts/src/embedding-space.ts.
  CONSTRAINT "embedding_index_space_normalization_check"
    CHECK ("normalization" IN ('unit', 'none')),
  CONSTRAINT "embedding_index_space_dimensions_check" CHECK ("dimensions" > 0),
  -- `embeddingSpaceFingerprint`: the three fields, one string.
  CONSTRAINT "embedding_index_space_fingerprint_check"
    CHECK ("fingerprint" = "model" || '|' || "dimensions"::text || '|' || "normalization")
);

INSERT INTO "embedding_index_space" ("model", "dimensions", "normalization", "fingerprint")
SELECT DISTINCT "model", 1536, 'unit', "model" || '|1536|unit'
FROM "document_embedding";
