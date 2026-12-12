-- Every registered device hears messages from members (issue #394).
--
-- A migration of its own, because PostgreSQL refuses a new enum value in the
-- transaction that added it. On by default is the decision of the issue: a
-- message somebody one works with sent on purpose is what a device is
-- registered for, and each device can switch it off again.

UPDATE "push_subscription"
SET "kinds" = array_append("kinds", 'MEMBER_MESSAGE'::"NotificationKind")
WHERE NOT ('MEMBER_MESSAGE'::"NotificationKind" = ANY ("kinds"));
