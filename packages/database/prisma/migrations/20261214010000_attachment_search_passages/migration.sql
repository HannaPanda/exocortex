-- The whole text of a long attachment becomes searchable (issue #387, ADR-112).
--
-- The page's search projection keeps the first 200,000 characters of
-- attachment text, because one `tsvector` holds at most one megabyte. The rest
-- of each file is cut into passages of about 20,000 characters, each with a
-- vector of its own, and a hit in one of them finds the page.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TABLE "attachment_search_passage" (
    "attachmentId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "documentId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "startChar" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "blockId" TEXT,
    "searchVector" tsvector GENERATED ALWAYS AS (to_tsvector('simple', "text")) STORED,

    CONSTRAINT "attachment_search_passage_pkey" PRIMARY KEY ("attachmentId", "ordinal")
);

CREATE INDEX "attachment_search_passage_documentId_idx" ON "attachment_search_passage"("documentId");

CREATE INDEX "attachment_search_passage_searchVector_idx"
  ON "attachment_search_passage" USING GIN ("searchVector");

ALTER TABLE "attachment_search_passage" ADD CONSTRAINT "attachment_search_passage_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES "attachment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "attachment_search_passage" ADD CONSTRAINT "attachment_search_passage_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
