-- A person's own provider connections (issue #406, stage 2, ADR-129) and the
-- Synthetic provider (issue #405).
--
-- Three changes, none of which moves an existing call:
-- * `synthetic` joins the providers a connection may hold. It gets no entry in
--   the credential reference check: the deployment never holds a Synthetic
--   key, so only a person's own connection can serve one of its models.
-- * `ai_connection_route` holds the order a person put their own connections
--   in, per purpose: the first one serving the model's provider answers, the
--   ones after it step in when it refuses before its answer began. Only
--   `chat` reaches a person's connection in stage 2, so only `chat` may be
--   ordered; a new purpose is a migration, like a new provider.
-- * `ai_run.connectionId` records the person's own connection a run was
--   queued against. Deliberately not a foreign key: a connection deleted
--   while the run waited must leave its id behind, so the run is refused for
--   it at execution instead of quietly moving on to the workspace's or the
--   deployment's key.
--
-- Written by hand, like every migration here.

ALTER TABLE "ai_provider_connection" DROP CONSTRAINT "ai_provider_connection_provider_check";
ALTER TABLE "ai_provider_connection"
  ADD CONSTRAINT "ai_provider_connection_provider_check"
  CHECK ("provider" IN ('openrouter', 'cline', 'synthetic'));

CREATE TABLE "ai_connection_route" (
  "userId"        TEXT NOT NULL,
  "purpose"       TEXT NOT NULL,
  "connectionIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "updatedAt"     TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ai_connection_route_pkey" PRIMARY KEY ("userId", "purpose"),
  -- `PERSONAL_ROUTE_PURPOSES` in packages/contracts/src/inference-connections.ts.
  CONSTRAINT "ai_connection_route_purpose_check" CHECK ("purpose" IN ('chat')),
  -- `PERSONAL_ROUTE_MAX_CONNECTIONS`: a person's own order, never a pool.
  CONSTRAINT "ai_connection_route_size_check" CHECK (cardinality("connectionIds") <= 10)
);

ALTER TABLE "ai_connection_route"
  ADD CONSTRAINT "ai_connection_route_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "user" ("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_run" ADD COLUMN "connectionId" TEXT;

-- The two Synthetic builds of DeepSeek V4.1 Flash (issue #405), switched off:
-- Johanna switches them on once her own connection answers. 512k context per
-- Synthetic's model page; the output limit, the price per token and whether
-- the endpoint takes `reasoning_effort: none` are unmeasured, so the rows
-- claim nothing beyond the documented efforts. A subscription is not priced
-- per token, so the estimate is zero until somebody enters one.
INSERT INTO "ai_model"
  (
    "id", "slug", "provider", "displayName", "description", "contextWindowTokens",
    "maxOutputTokens", "supportsVision", "supportsTools", "reasoningLevels",
    "inputMicroUsdPerMTok", "outputMicroUsdPerMTok", "enabled", "sortOrder", "updatedAt"
  )
VALUES
  (
    'aim_synthetic_dsv41flash_1214', 'synthetic/deepseek-v4.1-flash-1214', 'synthetic',
    'DeepSeek V4.1 Flash 1214 (Synthetic, Beta)', NULL,
    524288, NULL, TRUE, TRUE, ARRAY['LOW', 'MEDIUM', 'HIGH']::"AiReasoningLevel"[],
    0, 0, FALSE, 118, CURRENT_TIMESTAMP
  ),
  (
    'aim_synthetic_dsv41flash_1017', 'synthetic/deepseek-v4.1-flash-1017', 'synthetic',
    'DeepSeek V4.1 Flash 1017 (Synthetic)', NULL,
    524288, NULL, TRUE, TRUE, ARRAY['LOW', 'MEDIUM', 'HIGH']::"AiReasoningLevel"[],
    0, 0, FALSE, 119, CURRENT_TIMESTAMP
  )
ON CONFLICT ("slug") DO NOTHING;
