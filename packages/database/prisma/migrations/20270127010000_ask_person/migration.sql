-- Whether an MCP client asks its person before a call no snapshot undoes
-- (issue #445, ADR-151). Off for every credential that exists.
ALTER TABLE "api_token" ADD COLUMN "askPerson" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "oauth_consent" ADD COLUMN "askPerson" BOOLEAN NOT NULL DEFAULT false;
