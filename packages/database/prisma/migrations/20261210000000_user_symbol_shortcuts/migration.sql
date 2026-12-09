-- Short codes like `(/)` and `(x)` that the editor turns into symbols while
-- they are typed (issue #380): whether this person wants that.
--
-- On for everybody: the codes are rare in prose, Strg + Z right after a
-- replacement brings the brackets back, and the switch is in the editor
-- settings. Purely additive.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

ALTER TABLE "user" ADD COLUMN "symbolShortcuts" BOOLEAN NOT NULL DEFAULT true;
