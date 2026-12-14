-- The tool domain `databases` is split in three (issue #401): `databases`
-- keeps the entries of a database, `databaseStructure` takes how one is built
-- and `calendars` the person's calendar accounts. A stored list that named
-- `databases` allowed all of them, so it is widened to name all three: no
-- agent profile and no eval case loses a tool it had, and none gains one it
-- did not have (ADR-071). Lists that already name a new domain are left as
-- they are; null (every domain) is untouched.
UPDATE "agent_profile"
SET "toolDomains" = "toolDomains" || '["databaseStructure","calendars"]'::jsonb
WHERE jsonb_typeof("toolDomains") = 'array'
  AND "toolDomains" @> '["databases"]'::jsonb
  AND NOT "toolDomains" @> '["databaseStructure"]'::jsonb
  AND NOT "toolDomains" @> '["calendars"]'::jsonb;

UPDATE "eval_case"
SET "toolDomains" = "toolDomains" || '["databaseStructure","calendars"]'::jsonb
WHERE jsonb_typeof("toolDomains") = 'array'
  AND "toolDomains" @> '["databases"]'::jsonb
  AND NOT "toolDomains" @> '["databaseStructure"]'::jsonb
  AND NOT "toolDomains" @> '["calendars"]'::jsonb;
