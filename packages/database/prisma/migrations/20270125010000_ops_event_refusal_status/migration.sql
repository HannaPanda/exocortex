-- Why a subscription refused the turn OpenRouter answered (issue #147): the HTTP
-- status, 0 when the request never got an answer, NULL for a row from before.
ALTER TABLE "ops_event" ADD COLUMN "refusalStatus" INTEGER;
