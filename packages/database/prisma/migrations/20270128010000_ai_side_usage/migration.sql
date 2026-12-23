-- What model calls without a run of their own cost (issue #462, ADR-153).
CREATE TABLE "ai_side_usage_day" (
    "day" DATE NOT NULL,
    "purpose" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "ownKey" BOOLEAN NOT NULL,
    "calls" INTEGER NOT NULL,
    "unpricedCalls" INTEGER NOT NULL,
    "inputTokens" BIGINT NOT NULL,
    "outputTokens" BIGINT NOT NULL,
    "costMicroUsd" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "ai_side_usage_day_pkey" PRIMARY KEY ("day","purpose","model","ownKey")
);
