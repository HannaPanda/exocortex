-- Deciding approvals, proposals and questions in the native app (issue #438,
-- ADR-140): a switch per device that only the browser sets, the window in
-- which the app hands in its key, the attested key itself (public half
-- only), and the one-time challenges a decision is signed over (their hash
-- only). Written by hand from `prisma migrate diff`, keeping only these
-- tables and columns.

-- AlterTable
ALTER TABLE "app_device" ADD COLUMN     "approvalsEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "approvalsEnabledAt" TIMESTAMP(3),
ADD COLUMN     "keyEnrollmentOpenUntil" TIMESTAMP(3),
ADD COLUMN     "keyEnrollmentChallengeHash" TEXT,
ADD COLUMN     "keyEnrollmentChallengeExpiresAt" TIMESTAMP(3),
ADD COLUMN     "lastDecisionAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "app_device_key" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "publicKey" BYTEA NOT NULL,
    "securityLevel" TEXT NOT NULL,
    "packageName" TEXT NOT NULL,
    "attestationVersion" INTEGER NOT NULL,
    "keyMintVersion" INTEGER NOT NULL,
    "rootTrusted" BOOLEAN NOT NULL,
    "deviceLocked" BOOLEAN,
    "verifiedBootState" TEXT,
    "osPatchLevel" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_device_key_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_decision_challenge" (
    "id" TEXT NOT NULL,
    "challengeHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "attentionItemId" TEXT,
    "changesetId" TEXT,
    "decision" TEXT NOT NULL,
    "optionId" TEXT,
    "note" TEXT,
    "changeIds" TEXT[],
    "changesetHash" TEXT,
    "pages" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_decision_challenge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "app_device_key_deviceId_key" ON "app_device_key"("deviceId");

-- CreateIndex
CREATE UNIQUE INDEX "app_decision_challenge_challengeHash_key" ON "app_decision_challenge"("challengeHash");

-- CreateIndex
CREATE INDEX "app_decision_challenge_deviceId_idx" ON "app_decision_challenge"("deviceId");

-- CreateIndex
CREATE INDEX "app_decision_challenge_expiresAt_idx" ON "app_decision_challenge"("expiresAt");

-- AddForeignKey
ALTER TABLE "app_device_key" ADD CONSTRAINT "app_device_key_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "app_device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_decision_challenge" ADD CONSTRAINT "app_decision_challenge_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "app_device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
