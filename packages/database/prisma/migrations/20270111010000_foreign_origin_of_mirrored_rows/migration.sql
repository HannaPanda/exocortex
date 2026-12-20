-- Text that reached this deployment from outside, recorded where it is stored
-- (issue #425, ADR-030).
--
-- A calendar mirror's rows are written from a person's calendar, invitations
-- from anybody included. The database now says so itself, so the mark
-- outlives the link: disconnecting a calendar keeps the rows (ADR-109). The
-- sync sets it on every pass as well; this marks the mirrors that already
-- exist.
--
-- A cell an AI fill answered records the origin of the foreign text its model
-- read. Cells answered before this column are marked from what is known:
-- material that was not trusted, or a batch that read the row's files. A cell
-- that read no file is marked too, because nothing recorded whether there was
-- one, and the mistake in that direction is a refused write.
-- Written by hand, like every migration here. Idempotent in its data half.

ALTER TABLE "document" ADD COLUMN "foreignOrigin" TEXT;

ALTER TABLE "database_ai_fill_cell" ADD COLUMN "materialOrigin" TEXT;

UPDATE "document" AS d
SET "foreignOrigin" = 'calendar'
FROM "calendar_link" AS l
WHERE l."documentId" = d."id"
  AND d."foreignOrigin" IS NULL;

UPDATE "database_ai_fill_cell" AS c
SET "materialOrigin" = 'attachment'
FROM "database_ai_fill_run" AS r
WHERE r."aiRunId" = c."aiRunId"
  AND c."materialOrigin" IS NULL
  AND c."materialTrusted" IS NOT NULL
  AND (c."materialTrusted" = false OR r."useAttachments" = true);
