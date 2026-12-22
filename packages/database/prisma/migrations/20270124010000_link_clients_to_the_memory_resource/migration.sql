-- Every client that may use the whole MCP surface may use the memory endpoint
-- too (ADR-147). One that registers now is linked to both resources; one that
-- registered before 2026-12-22 is linked to the whole surface only, and a client
-- that finds the memory endpoint's own metadata after its hourly token expired
-- would be answered `invalid_target` until somebody added it again.
--
-- The deployment's origin is read off the row that is already there, never
-- written here. The memory resource is created when it is missing, because the
-- API seeds it only at its first start after this migration; the seed inserts
-- and never overwrites, so it finds this row and leaves it. A fresh database has
-- neither row and nothing to link.

INSERT INTO "oauth_resource" ("id", "identifier", "name", "allowedScopes", "createdAt", "updatedAt")
SELECT md5(whole."identifier" || '/memory'), whole."identifier" || '/memory',
       'eXocortex memory', whole."allowedScopes", now(), now()
  FROM "oauth_resource" whole
 WHERE whole."identifier" LIKE '%/api/mcp'
ON CONFLICT ("identifier") DO NOTHING;

INSERT INTO "oauth_client_resource" ("id", "clientId", "resourceId", "createdAt")
SELECT md5(link."clientId" || ' ' || link."resourceId" || '/memory'),
       link."clientId", link."resourceId" || '/memory', now()
  FROM "oauth_client_resource" link
 WHERE link."resourceId" LIKE '%/api/mcp'
ON CONFLICT ("clientId", "resourceId") DO NOTHING;
