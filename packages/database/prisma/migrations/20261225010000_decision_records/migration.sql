-- Decision engine records outside a run (issue #108, ADR-127): a search judged
-- after it answered, a session judged before its distillation. Ids, sizes,
-- timings, probabilities and outcomes only; never a query or a transcript.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TYPE "DecisionUseCase" AS ENUM ('SEARCH_RERANK', 'MEMORY_GATE');

CREATE TYPE "DecisionOutcome" AS ENUM ('DECIDED', 'UNAVAILABLE', 'TIMEOUT', 'INVALID', 'ERROR');

CREATE TABLE "decision_record" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "useCase" "DecisionUseCase" NOT NULL,
    "shadow" BOOLEAN NOT NULL,
    "outcome" "DecisionOutcome" NOT NULL,
    "workspaceId" TEXT,
    "model" TEXT,
    "provider" TEXT,
    "inputChars" INTEGER NOT NULL,
    "inputTokens" INTEGER,
    "latencyMs" INTEGER,
    "costMicroUsd" INTEGER,
    "confidence" DOUBLE PRECISION,
    "data" JSONB NOT NULL,

    CONSTRAINT "decision_record_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "decision_record_useCase_at_idx" ON "decision_record"("useCase", "at");
