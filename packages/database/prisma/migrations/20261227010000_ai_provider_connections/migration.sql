-- Provider connections with an owner (issue #406, stage 1, ADR-129).
--
-- `workspace_credential` (issue #52, ADR-023) could hold exactly one kind of
-- credential: a workspace's own OpenRouter key. Issue #406 needs three owners
-- (a person, a workspace, the deployment), several personal connections per
-- person, a status that stops waiting jobs, and the purposes a connection is
-- released for. One table holds all of them, so "which credential may this
-- call use" is answered in one place, and the workspace keys move into it
-- instead of living beside it.
--
-- Behaviour does not change with this migration:
-- * every row of `workspace_credential` becomes a WORKSPACE connection for
--   OpenRouter, with its ciphertext copied unchanged. It was encrypted with
--   the purpose `AI_OPENROUTER` as additional data, which the copy records as
--   `secretBinding = LEGACY_PURPOSE`; it is re-encrypted under the new binding
--   the next time its owner stores it. The migration cannot re-encrypt: the
--   database never holds the encryption key.
-- * the deployment's two keys become SYSTEM connections that name their
--   environment variable, released for every purpose, as they are today.
--
-- Written by hand, like every migration here.

CREATE TYPE "AiConnectionScope" AS ENUM ('USER', 'WORKSPACE', 'SYSTEM');
CREATE TYPE "AiConnectionStatus" AS ENUM ('ACTIVE', 'DISABLED', 'REVOKED');
CREATE TYPE "AiConnectionSecretBinding" AS ENUM ('LEGACY_PURPOSE', 'CONNECTION');

CREATE TABLE "ai_provider_connection" (
  "id"               TEXT NOT NULL,
  "scope"            "AiConnectionScope" NOT NULL,
  "ownerUserId"      TEXT,
  "workspaceId"      TEXT,
  "provider"         TEXT NOT NULL,
  "label"            TEXT NOT NULL,
  "credentialRef"    TEXT,
  "secretCiphertext" TEXT,
  "secretIv"         TEXT,
  "secretAuthTag"    TEXT,
  "secretKeyVersion" INTEGER,
  "secretBinding"    "AiConnectionSecretBinding",
  "hint"             TEXT NOT NULL DEFAULT '',
  "status"           "AiConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
  "purposes"         TEXT[],
  "createdById"      TEXT,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMP(3) NOT NULL,
  "lastUsedAt"       TIMESTAMP(3),
  "statusChangedAt"  TIMESTAMP(3),

  CONSTRAINT "ai_provider_connection_pkey" PRIMARY KEY ("id"),

  -- Exactly one owner, and the one the scope names. A person's connection
  -- never carries a workspace, so no workspace role can ever reach it.
  CONSTRAINT "ai_provider_connection_owner_check" CHECK (
    ("scope" = 'USER' AND "ownerUserId" IS NOT NULL AND "workspaceId" IS NULL)
    OR ("scope" = 'WORKSPACE' AND "workspaceId" IS NOT NULL AND "ownerUserId" IS NULL)
    OR ("scope" = 'SYSTEM' AND "ownerUserId" IS NULL AND "workspaceId" IS NULL)
  ),

  -- Exactly one of an environment reference and a stored secret, and the
  -- secret only whole.
  CONSTRAINT "ai_provider_connection_credential_check" CHECK (
    (
      "credentialRef" IS NOT NULL
      AND "secretCiphertext" IS NULL AND "secretIv" IS NULL AND "secretAuthTag" IS NULL
      AND "secretKeyVersion" IS NULL AND "secretBinding" IS NULL
    )
    OR (
      "credentialRef" IS NULL
      AND "secretCiphertext" IS NOT NULL AND "secretIv" IS NOT NULL AND "secretAuthTag" IS NOT NULL
      AND "secretKeyVersion" IS NOT NULL AND "secretBinding" IS NOT NULL
    )
  ),

  -- Only the deployment names an environment variable, and only the one that
  -- belongs to the provider: a row must never be able to send an unrelated
  -- secret of this host to a provider as a bearer token.
  CONSTRAINT "ai_provider_connection_credential_ref_check" CHECK (
    "credentialRef" IS NULL
    OR (
      "scope" = 'SYSTEM'
      AND (
        ("provider" = 'openrouter' AND "credentialRef" = 'OPENROUTER_API_KEY')
        OR ("provider" = 'cline' AND "credentialRef" = 'CLINE_API_KEY')
      )
    )
  ),

  -- The old binding exists only for the workspace keys carried over below.
  CONSTRAINT "ai_provider_connection_legacy_binding_check" CHECK (
    "secretBinding" IS DISTINCT FROM 'LEGACY_PURPOSE'
    OR ("scope" = 'WORKSPACE' AND "provider" = 'openrouter')
  ),

  -- `AI_CONNECTION_PROVIDERS` and `INFERENCE_PURPOSES` in
  -- packages/contracts/src/inference-connections.ts. A new entry is a
  -- migration, on purpose.
  CONSTRAINT "ai_provider_connection_provider_check" CHECK ("provider" IN ('openrouter', 'cline')),
  CONSTRAINT "ai_provider_connection_purposes_check" CHECK (
    "purposes" IS NOT NULL
    AND "purposes" <@ ARRAY[
      'chat', 'image', 'title', 'icon', 'search_answer', 'compaction', 'fill',
      'automation', 'checkpoint', 'memory', 'overview', 'decision', 'embedding',
      'extraction'
    ]::TEXT[]
  ),
  CONSTRAINT "ai_provider_connection_label_check" CHECK (length("label") BETWEEN 1 AND 120)
);

CREATE INDEX "ai_provider_connection_ownerUserId_idx" ON "ai_provider_connection" ("ownerUserId");
CREATE INDEX "ai_provider_connection_workspaceId_idx" ON "ai_provider_connection" ("workspaceId");

-- One connection per workspace and provider, as `workspace_credential` had one
-- per workspace and purpose: replacing a key is an update of this row, so a
-- workspace never has two and no way to say which one paid. A person may have
-- several; the resolver refuses to guess between them.
CREATE UNIQUE INDEX "ai_provider_connection_workspace_provider_key"
  ON "ai_provider_connection" ("workspaceId", "provider")
  WHERE "scope" = 'WORKSPACE';
CREATE UNIQUE INDEX "ai_provider_connection_system_provider_key"
  ON "ai_provider_connection" ("provider")
  WHERE "scope" = 'SYSTEM';

ALTER TABLE "ai_provider_connection"
  ADD CONSTRAINT "ai_provider_connection_ownerUserId_fkey"
  FOREIGN KEY ("ownerUserId") REFERENCES "user" ("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_provider_connection"
  ADD CONSTRAINT "ai_provider_connection_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspace" ("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_provider_connection"
  ADD CONSTRAINT "ai_provider_connection_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "user" ("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- The deployment's keys, released for every purpose: that is what they pay
-- for today. Fixed ids, so a later migration can name them.
INSERT INTO "ai_provider_connection"
  ("id", "scope", "provider", "label", "credentialRef", "purposes", "updatedAt")
VALUES
  (
    'aic_system_openrouter', 'SYSTEM', 'openrouter', 'OpenRouter (Server)', 'OPENROUTER_API_KEY',
    ARRAY[
      'chat', 'image', 'title', 'icon', 'search_answer', 'compaction', 'fill',
      'automation', 'checkpoint', 'memory', 'overview', 'decision', 'embedding',
      'extraction'
    ]::TEXT[],
    CURRENT_TIMESTAMP
  ),
  (
    'aic_system_cline', 'SYSTEM', 'cline', 'Cline (Server)', 'CLINE_API_KEY',
    ARRAY[
      'chat', 'image', 'title', 'icon', 'search_answer', 'compaction', 'fill',
      'automation', 'checkpoint', 'memory', 'overview', 'decision', 'embedding',
      'extraction'
    ]::TEXT[],
    CURRENT_TIMESTAMP
  );

-- The workspace keys, carried over with their ids, their ciphertext and their
-- dates. Released for the purposes a workspace key paid for under ADR-090:
-- `WORKSPACE_CONNECTION_PURPOSES`.
INSERT INTO "ai_provider_connection"
  (
    "id", "scope", "workspaceId", "provider", "label",
    "secretCiphertext", "secretIv", "secretAuthTag", "secretKeyVersion", "secretBinding",
    "hint", "purposes", "createdById", "createdAt", "updatedAt", "lastUsedAt"
  )
SELECT
  "id", 'WORKSPACE', "workspaceId", 'openrouter', 'OpenRouter',
  "ciphertext", "iv", "authTag", "keyVersion", 'LEGACY_PURPOSE',
  "hint",
  ARRAY['chat', 'image', 'title', 'icon', 'search_answer', 'compaction', 'fill']::TEXT[],
  "createdById", "createdAt", "updatedAt", "lastUsedAt"
FROM "workspace_credential"
WHERE "purpose" = 'AI_OPENROUTER';

-- The old table goes in the same migration: a deleted key must not linger in
-- a table nothing reads any more.
DROP TABLE "workspace_credential";
DROP TYPE "WorkspaceCredentialPurpose";
