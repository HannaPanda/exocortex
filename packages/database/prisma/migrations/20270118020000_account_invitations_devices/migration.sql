-- Every registered device hears an invitation (issue #442).
--
-- A migration of its own, because PostgreSQL refuses a new enum value in the
-- transaction that added it. On by default like a message from a member; each
-- device can switch it off again.

UPDATE "push_subscription"
SET "kinds" = array_append("kinds", 'INVITATION'::"NotificationKind")
WHERE NOT ('INVITATION'::"NotificationKind" = ANY ("kinds"));
