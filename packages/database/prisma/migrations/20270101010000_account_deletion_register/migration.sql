-- The register of deleted accounts that survives a restore (issue #150
-- stage 3, ADR-132): a SHA-256 of each deleted account's id and when it was
-- deleted. The backup copies it into every snapshot, and after a restore
-- `pnpm account-deletions:reapply` deletes those accounts again.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TABLE "account_deletion_register" (
    "accountHash" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "account_deletion_register_pkey" PRIMARY KEY ("accountHash")
);

-- The deletions finished before the register existed. The hash is the one
-- `accountDeletionRegisterHash` computes in packages/database.
INSERT INTO "account_deletion_register" ("accountHash", "deletedAt")
SELECT encode(sha256(convert_to('exocortex-account-deletion:' || "userId", 'UTF8')), 'hex'),
       coalesce("finishedAt", "requestedAt")
FROM "account_deletion"
WHERE "status" = 'DONE'
ON CONFLICT ("accountHash") DO NOTHING;
