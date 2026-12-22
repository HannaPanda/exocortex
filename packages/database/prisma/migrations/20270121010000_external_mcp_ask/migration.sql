-- A writing external tool whose every call a person decides (issue #210).
-- Added and not used here: a new enum value may not be used in the
-- transaction that adds it.
ALTER TYPE "ExternalMcpToolAccess" ADD VALUE 'ASK' BEFORE 'WRITE';
