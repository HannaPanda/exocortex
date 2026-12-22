-- A page's description is part of its search projection from now on (issue
-- #451). Pages that already carry one are indexed again by the sweep that
-- comes back for a projection without a block map.
UPDATE "document_search_index" AS index
SET "blockMap" = NULL
FROM "document" AS document
WHERE document."id" = index."documentId"
  AND document."databaseDescription" IS NOT NULL;
