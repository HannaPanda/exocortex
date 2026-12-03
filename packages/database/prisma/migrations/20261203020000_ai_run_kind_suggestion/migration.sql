-- A suggestion a person asked for, such as page symbols (issue #351), is a
-- paid model call and the usage report reads `ai_run` and nothing else, so it
-- is a row of its own kind, written once when the call is over, like a
-- picture (ADR-090). Purely additive.

-- AlterEnum
ALTER TYPE "AiRunKind" ADD VALUE 'SUGGESTION';
