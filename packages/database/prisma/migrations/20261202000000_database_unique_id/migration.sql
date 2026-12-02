-- Issue #339: a column that numbers its rows ("Eindeutige ID").
ALTER TYPE "DatabasePropertyType" ADD VALUE 'UNIQUE_ID';

-- The next number a UNIQUE_ID column hands out. Null for every other type.
ALTER TABLE "database_property" ADD COLUMN "nextUniqueId" INTEGER;

-- Numbers are handed out by the database, never by a client: a row that
-- arrives under a database, created or moved there, gets the next number of
-- each of its UNIQUE_ID columns. The counter row is the lock, so two rows
-- created at the same moment can never be given the same number. A value the
-- row already holds is kept (a row moved back keeps its old number, and an
-- import writes its own number over the one given here, in the same request).
CREATE FUNCTION "assign_database_unique_ids"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  column_id TEXT;
  assigned INTEGER;
BEGIN
  IF NEW."type" <> 'PAGE' OR NEW."parentId" IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."parentId" IS NOT DISTINCT FROM OLD."parentId" THEN
    RETURN NULL;
  END IF;
  FOR column_id IN
    SELECT property."id"
    FROM "database_property" AS property
    WHERE property."documentId" = NEW."parentId"
      AND property."type" = 'UNIQUE_ID'
      AND NOT EXISTS (
        SELECT 1 FROM "document_property_value" AS value
        WHERE value."documentId" = NEW."id" AND value."propertyId" = property."id"
      )
    ORDER BY property."id"
  LOOP
    UPDATE "database_property"
      SET "nextUniqueId" = COALESCE("nextUniqueId", 1) + 1
      WHERE "id" = column_id
      RETURNING "nextUniqueId" - 1 INTO assigned;
    INSERT INTO "document_property_value" ("id", "documentId", "propertyId", "numberValue", "updatedAt")
      VALUES (gen_random_uuid()::text, NEW."id", column_id, assigned, now())
      ON CONFLICT ("documentId", "propertyId") DO NOTHING;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER "document_assign_unique_ids"
  AFTER INSERT OR UPDATE OF "parentId" ON "document"
  FOR EACH ROW EXECUTE FUNCTION "assign_database_unique_ids"();
