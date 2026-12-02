-- What a database is for (issue #341), shown under its title; can be folded away.
ALTER TABLE "document" ADD COLUMN "databaseDescription" TEXT;
ALTER TABLE "document" ADD COLUMN "databaseDescriptionHidden" BOOLEAN NOT NULL DEFAULT false;
