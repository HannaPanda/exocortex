-- The admins' devices hear about a PDF text engine outage (issue #384).
--
-- A migration of its own, because PostgreSQL refuses a new enum value in the
-- transaction that added it. Why the admins' devices gain the kind at all is
-- in the migration before this one.

UPDATE "push_subscription" AS device
SET "kinds" = array_append(device."kinds", 'EXTRACTION'::"NotificationKind")
FROM "user" AS person
WHERE person."id" = device."userId"
  AND person."role" = 'ADMIN'
  AND NOT ('EXTRACTION'::"NotificationKind" = ANY (device."kinds"));
