-- A grant belongs to its page, and so to the workspace the page is in (issue
-- #421). Moving a page into another workspace used to leave the copy of the
-- workspace every grant on it carries behind, so the listings filed the grant
-- under the workspace the page had left. The move now takes its grants along;
-- this brings the grants of pages moved before that into line, links and
-- personal grants alike, live or withdrawn.
-- Data only, no schema change. Idempotent: once every grant names its page's
-- workspace, a second run matches nothing. Written by hand, like every
-- migration here.

UPDATE "document_share" AS s
SET "workspaceId" = d."workspaceId"
FROM "document" AS d
WHERE s."documentId" = d."id"
  AND s."workspaceId" <> d."workspaceId";
