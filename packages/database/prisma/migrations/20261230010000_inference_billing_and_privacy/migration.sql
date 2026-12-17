-- Stage 4 of issue #406 (ADR-129): who paid, recorded as the connection
-- itself, and which providers a person allows to see their work.
--
-- * `ai_run` keeps the connection that paid (`connectionId`, already there
--   for the person's pinned connection), its scope as the billing scope
--   (`billingScope`) and why the resolver chose it (`routingReason`). Every
--   kind of row is written with them: runs, pictures, suggestions, the PDF
--   reader, AI columns. They replace `usedOwnKey`, which said only "not the
--   deployment's".
-- * The old rows are filled where the answer is certain and left NULL where it
--   is not, because an invented payer is worse than an unknown one:
--     - `usedOwnKey` true and no pinned connection: before stage 2 only a
--       workspace could bring a key, and no person's run is left that paid
--       with one, so the workspace paid; its OpenRouter connection is named
--       when the run was an OpenRouter run.
--     - `usedOwnKey` true with a pinned connection: the person's own.
--     - `usedOwnKey` false on an OpenRouter or Cline run: the deployment
--       paid. The OpenRouter connection is named for an OpenRouter run; a
--       Cline run may have fallen back to OpenRouter (ADR-083), so which of
--       the deployment's two connections paid stays unknown.
--     - a mock run reached no provider and names no payer.
--   `routingReason` stays NULL on every old row: it was never recorded.
-- * `user.aiProviderAllowlist`: the providers a person allows to see what
--   they ask for. Empty means every provider, as before.
--
-- Written by hand, like every migration here.

ALTER TABLE "ai_run"
  ADD COLUMN "billingScope" "AiConnectionScope",
  ADD COLUMN "routingReason" TEXT;

ALTER TABLE "ai_run"
  -- `INFERENCE_ROUTING_REASONS` in packages/contracts/src/inference-connections.ts.
  ADD CONSTRAINT "ai_run_routing_reason_check" CHECK (
    "routingReason" IS NULL OR "routingReason" IN (
      'policy', 'explicit', 'personal_fallback', 'subscription_fallback'
    )
  );

UPDATE "ai_run"
SET "billingScope" = 'USER'
WHERE "usedOwnKey" AND "connectionId" IS NOT NULL;

UPDATE "ai_run"
SET "billingScope" = 'WORKSPACE'
WHERE "usedOwnKey" AND "connectionId" IS NULL;

UPDATE "ai_run" AS r
SET "connectionId" = c."id"
FROM "ai_provider_connection" AS c
WHERE r."billingScope" = 'WORKSPACE'
  AND r."connectionId" IS NULL
  AND r."provider" = 'openrouter'
  AND c."scope" = 'WORKSPACE'
  AND c."workspaceId" = r."workspaceId"
  AND c."provider" = 'openrouter';

UPDATE "ai_run"
SET "billingScope" = 'SYSTEM'
WHERE NOT "usedOwnKey" AND "provider" IN ('openrouter', 'cline');

UPDATE "ai_run"
SET "connectionId" = 'aic_system_openrouter'
WHERE "billingScope" = 'SYSTEM'
  AND "provider" = 'openrouter'
  AND "connectionId" IS NULL
  AND EXISTS (SELECT 1 FROM "ai_provider_connection" WHERE "id" = 'aic_system_openrouter');

ALTER TABLE "ai_run" DROP COLUMN "usedOwnKey";

-- The personal usage view groups a person's runs by the connection that paid.
CREATE INDEX "ai_run_connectionId_createdAt_idx" ON "ai_run"("connectionId", "createdAt");

ALTER TABLE "user" ADD COLUMN "aiProviderAllowlist" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "user"
  -- `AI_CONNECTION_PROVIDERS`: a person can only allow a provider that exists.
  ADD CONSTRAINT "user_ai_provider_allowlist_check" CHECK (
    "aiProviderAllowlist" <@ ARRAY['openrouter', 'cline', 'synthetic']::TEXT[]
  );
