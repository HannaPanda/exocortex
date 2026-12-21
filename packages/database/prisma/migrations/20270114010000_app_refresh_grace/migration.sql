-- Hardening of the native apps' sign-in (issue #437, ADR-138 addendum): a
-- refresh token knows the one it was issued from, whether its one grace
-- answer was given and whether a sibling retired it; an access token knows
-- the refresh token of its pair. No foreign keys, as with `deviceId` on the
-- codes. Generated with `prisma migrate diff` and kept as generated.

-- AlterTable
ALTER TABLE "app_access_token" ADD COLUMN     "refreshTokenId" TEXT;

-- AlterTable
ALTER TABLE "app_refresh_token" ADD COLUMN     "graceIssuedAt" TIMESTAMP(3),
ADD COLUMN     "parentId" TEXT,
ADD COLUMN     "supersededAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "app_access_token_refreshTokenId_idx" ON "app_access_token"("refreshTokenId");

-- CreateIndex
CREATE INDEX "app_refresh_token_parentId_idx" ON "app_refresh_token"("parentId");
