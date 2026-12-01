-- The model that fills an AI column (issue #331); NULL is the workspace default.
ALTER TABLE "database_property_ai" ADD COLUMN "model" TEXT;
