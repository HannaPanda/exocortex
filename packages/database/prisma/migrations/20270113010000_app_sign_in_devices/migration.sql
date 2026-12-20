-- Sign-in for the native apps (issue #434, ADR-138): one device per sign-in,
-- the one-time codes between consent and token request, and the refresh and
-- access tokens of each device. Every secret is stored as a hash only.
-- Generated with `prisma migrate diff` and kept as generated.

-- CreateTable
CREATE TABLE "app_device" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scopes" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedReason" TEXT,

    CONSTRAINT "app_device_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_authorization_code" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "deviceName" TEXT NOT NULL,
    "scopes" TEXT[],
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "deviceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_authorization_code_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_refresh_token" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "rotatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_refresh_token_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_access_token" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_access_token_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "app_device_userId_idx" ON "app_device"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "app_authorization_code_codeHash_key" ON "app_authorization_code"("codeHash");

-- CreateIndex
CREATE INDEX "app_authorization_code_userId_idx" ON "app_authorization_code"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "app_refresh_token_tokenHash_key" ON "app_refresh_token"("tokenHash");

-- CreateIndex
CREATE INDEX "app_refresh_token_deviceId_idx" ON "app_refresh_token"("deviceId");

-- CreateIndex
CREATE UNIQUE INDEX "app_access_token_tokenHash_key" ON "app_access_token"("tokenHash");

-- CreateIndex
CREATE INDEX "app_access_token_deviceId_idx" ON "app_access_token"("deviceId");

-- AddForeignKey
ALTER TABLE "app_device" ADD CONSTRAINT "app_device_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_authorization_code" ADD CONSTRAINT "app_authorization_code_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_refresh_token" ADD CONSTRAINT "app_refresh_token_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "app_device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_access_token" ADD CONSTRAINT "app_access_token_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "app_device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

