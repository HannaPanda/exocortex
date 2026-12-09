-- A person connects their own CalDAV calendar (issue #379, ADR-109).
--
-- Until now every calendar account was the deployment's: its password lived in
-- the environment and the row only named the key. A person's own account keeps
-- its password here instead, encrypted like a workspace key, so the reference
-- becomes optional and exactly one of the two has to be present.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "calendar_account" ALTER COLUMN "credentialRef" DROP NOT NULL;
ALTER TABLE "calendar_account" ADD COLUMN "secretCiphertext" TEXT;
ALTER TABLE "calendar_account" ADD COLUMN "secretIv" TEXT;
ALTER TABLE "calendar_account" ADD COLUMN "secretAuthTag" TEXT;
ALTER TABLE "calendar_account" ADD COLUMN "secretKeyVersion" INTEGER;

-- Either the environment reference or the complete encrypted secret, never
-- both and never neither: a row with both would leave it to the reader which
-- one wins, a row with neither could never sync.
ALTER TABLE "calendar_account" ADD CONSTRAINT "calendar_account_credential_shape_check" CHECK (
  (
    "credentialRef" IS NOT NULL
    AND "secretCiphertext" IS NULL AND "secretIv" IS NULL
    AND "secretAuthTag" IS NULL AND "secretKeyVersion" IS NULL
  ) OR (
    "credentialRef" IS NULL
    AND "secretCiphertext" IS NOT NULL AND "secretIv" IS NOT NULL
    AND "secretAuthTag" IS NOT NULL AND "secretKeyVersion" IS NOT NULL
  )
);
