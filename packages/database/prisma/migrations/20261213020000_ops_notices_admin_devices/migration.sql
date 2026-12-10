-- The admins' devices hear the operational notices (issue #385).
--
-- A migration of its own, because PostgreSQL refuses a new enum value in the
-- transaction that added it. The admins asked for exactly these messages, the
-- same reasoning as `EXTRACTION` in 20261212010000_extraction_outage; nobody
-- else's device gains them, and nobody else is ever sent them.

UPDATE "push_subscription" AS device
SET "kinds" = array_cat(
  device."kinds",
  ARRAY(
    SELECT wanted
    FROM unnest(ARRAY[
      'SUBSCRIPTION_FALLBACK',
      'MODEL_NOT_COVERED',
      'MODEL_UNAVAILABLE',
      'MEMORY_JOB'
    ]::"NotificationKind"[]) AS wanted
    WHERE NOT (wanted = ANY (device."kinds"))
  )
)
FROM "user" AS person
WHERE person."id" = device."userId"
  AND person."role" = 'ADMIN';
