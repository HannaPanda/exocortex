-- Tool calls counted per day, tool, surface, outcome and dispatcher (issue
-- #402, ADR-125). Names and numbers only: no arguments, no answers, no person.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TYPE "ToolUsageSurface" AS ENUM ('AI', 'MCP_HTTP', 'MCP_STDIO');

CREATE TYPE "ToolUsageOutcome" AS ENUM ('OK', 'ERROR', 'REFUSED');

CREATE TABLE "tool_usage_day" (
    "day" DATE NOT NULL,
    "tool" TEXT NOT NULL,
    "surface" "ToolUsageSurface" NOT NULL,
    "outcome" "ToolUsageOutcome" NOT NULL,
    "via" TEXT NOT NULL DEFAULT '',
    "calls" INTEGER NOT NULL,
    "lastCalledAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tool_usage_day_pkey" PRIMARY KEY ("day","tool","surface","outcome","via")
);

-- The built-in AI's calls so far, from its run timeline (ADR-073, recorded
-- since 2026-10-11), so the count does not start at zero. Only calls that ran:
-- `skipped` and `undelivered` never reached a tool. Only names the catalogue
-- could have: an external server's `mcp_<key>__<tool>` is not ours to count,
-- and a name a model made up (`default_api:exo_...`) is no tool at all. `at`
-- is stored in UTC, so its date is the UTC day the worker counts by.
INSERT INTO "tool_usage_day" ("day", "tool", "surface", "outcome", "via", "calls", "lastCalledAt")
SELECT
    "at"::date,
    "data"->>'toolName',
    'AI'::"ToolUsageSurface",
    (CASE "data"->>'status'
        WHEN 'succeeded' THEN 'OK'
        WHEN 'failed' THEN 'ERROR'
        ELSE 'REFUSED'
    END)::"ToolUsageOutcome",
    '',
    COUNT(*)::integer,
    MAX("at")
FROM "ai_run_event"
WHERE "kind" = 'tool_call'
  AND "data"->>'status' IN ('succeeded', 'failed', 'refused')
  AND "data"->>'toolName' ~ '^exo_[a-z0-9_]+$'
GROUP BY 1, 2, 4;
