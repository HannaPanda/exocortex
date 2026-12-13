-- The thinking a provider reported inside a run's output tokens (issue #392).
-- Nullable on purpose: every existing row has no figure, and an unknown
-- figure must never read as zero.
ALTER TABLE "ai_run" ADD COLUMN "reasoningTokens" INTEGER;
