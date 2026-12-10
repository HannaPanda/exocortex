-- Large uploads straight into the storage (issue #272).
--
-- A file of several gigabytes goes from the client to the storage in parts,
-- through pre-signed addresses, and never through the API. The row below is
-- what the application knows about such an upload while it is on its way; the
-- attachment row is only created once every part has arrived.
--
-- `attachment.byteSize` becomes a double: an `integer` ends at 2 GiB, and a
-- `bigint` would reach the code as a JS `bigint` that no JSON answer can
-- carry. A double is exact for whole numbers up to 2^53.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "attachment" ALTER COLUMN "byteSize" TYPE DOUBLE PRECISION;

CREATE TYPE "AttachmentLargeUploadStatus" AS ENUM ('OPEN', 'COMPLETED', 'ABORTED');

CREATE TABLE "attachment_large_upload" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "propertyId" TEXT,
    "createdById" TEXT NOT NULL,
    "apiTokenId" TEXT,
    "filename" TEXT NOT NULL,
    "declaredMimeType" TEXT,
    "byteSize" DOUBLE PRECISION NOT NULL,
    "partSize" INTEGER NOT NULL,
    "partCount" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "s3UploadId" TEXT NOT NULL,
    "partsSecretHash" TEXT NOT NULL,
    "status" "AttachmentLargeUploadStatus" NOT NULL DEFAULT 'OPEN',
    "failureCode" TEXT,
    "attachmentId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attachment_large_upload_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "attachment_large_upload_storageKey_key" ON "attachment_large_upload"("storageKey");
CREATE UNIQUE INDEX "attachment_large_upload_partsSecretHash_key" ON "attachment_large_upload"("partsSecretHash");
CREATE INDEX "attachment_large_upload_status_expiresAt_idx" ON "attachment_large_upload"("status", "expiresAt");
CREATE INDEX "attachment_large_upload_createdById_status_idx" ON "attachment_large_upload"("createdById", "status");

ALTER TABLE "attachment_large_upload" ADD CONSTRAINT "attachment_large_upload_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attachment_large_upload" ADD CONSTRAINT "attachment_large_upload_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attachment_large_upload" ADD CONSTRAINT "attachment_large_upload_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attachment_large_upload" ADD CONSTRAINT "attachment_large_upload_apiTokenId_fkey" FOREIGN KEY ("apiTokenId") REFERENCES "api_token"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attachment_large_upload" ADD CONSTRAINT "attachment_large_upload_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES "attachment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
