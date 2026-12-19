-- A chat run's question put to somebody other than the person chatting does
-- not hold the chat (issue #420, ADR-108 addendum): only the person chatting
-- may carry a chat on, so such a question can no longer be answered as a
-- blocking one. Items raised before that rule stand open and blocking, and
-- would hold the chat's answer back for good. They stop waiting here; they
-- stay open, and their recipient answers them as a question of their own.
-- Data only, no schema change. Written by hand, like every migration here.

UPDATE "attention_item" AS item
SET "blocking" = false
FROM "ai_run" AS run
WHERE item."aiRunId" = run."id"
  AND item."status" = 'OPEN'
  AND item."blocking" = true
  AND item."workItemId" IS NULL
  AND run."workItemId" IS NULL
  AND run."evalAttemptId" IS NULL
  AND run."kind" <> 'FILL'
  AND (item."recipientId" IS NULL OR item."recipientId" <> run."createdById");
