-- A picture an image model drew into a chat (issue #350, ADR-106) names the
-- run that drew it, so the chat shows it under that run's answer and the sweep
-- for unsent chat files leaves it alone. A plain column like `propertyId`:
-- the picture belongs to its conversation, not to the run row. Purely additive.

-- AlterTable
ALTER TABLE "attachment" ADD COLUMN "generatedByRunId" TEXT;

-- CreateIndex
CREATE INDEX "attachment_generatedByRunId_idx" ON "attachment"("generatedByRunId");
