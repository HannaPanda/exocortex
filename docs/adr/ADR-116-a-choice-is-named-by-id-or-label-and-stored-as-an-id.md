# ADR-116: a choice is named by id or label and stored as an id

- Status: accepted
- Date: 2026-12-12

## Context

A SELECT value is the id of one of its column's options, a MULTI_SELECT value
a list of them (the options are rows of their own so that renaming one never
rewrites a cell). The write path never checked that: `toColumnData` stored any
string in a SELECT cell and any list in a MULTI_SELECT cell. An agent that
wrote the label `Gesehen` instead of the option's id got a success, a query
that showed `Gesehen`, and a cell the browser shows empty (issue #383). On the
live deployment 64 cells looked like that. To avoid it, agents kept tables of
column and option ids in their instructions and read every row back after
writing it.

## Decision

**The canonical model does not change.** A cell stores option ids, a write
and a filter are compiled against column ids, and a saved view stores ids.

**At the boundary, a column and a choice may be named.** Every row write
(`POST .../rows`, `PATCH .../values`, `PATCH .../rows/values`, so the three
MCP tools and every other client) and the filters and sorts of a query
request take a column by id or by name and a choice by option id or label;
the write also takes `values` as an object from column to value besides the
old list. One rule resolves them (`resolveByIdOrName` in
`packages/contracts/src/database-value-resolution.ts`):

- an exact id of this database's column, or of this column's option, wins;
- otherwise the name is compared after `normalizeDatabaseName` (NFC, outer
  space dropped, inner whitespace as one space, lower case) and has to match
  exactly one candidate;
- several matches are refused with the candidates
  (`database_property_ambiguous`, `database_option_ambiguous`), no match with
  everything there is (`database_property_unknown`,
  `database_option_unknown`); `details` carries the column, the input and the
  candidates, and the message names them, so an agent can correct the call;
- no fuzzy matching, no model, and never an option created by writing it.

A text column's value is never read as an option. A SELECT takes `null` or
`""` to clear; a MULTI_SELECT takes a single option as a list of one and keeps
each option once. A column named twice in one write is refused.

**A refused write changes nothing.** Every value is resolved and converted
before the transaction opens, for a batch every row too, and a new row's
values are checked before the row is created, so a refused value never
leaves a row without it.

**An answer carries ids and labels.** `values` keeps the ids (unchanged for
every client); a row additionally carries `options`, the options its choice
values name with their labels, absent for a database without a choice column.
The MCP tools write column names and labels in their text, and the write
tools list the written cells as stored, so no read-back is needed.

**Deleting an option clears the cells that chose it**, in the same
transaction: a leftover id would show as an empty cell, and a client sending
the cell back would now be refused.

**Old data is repaired by a script, not by a migration**:
`pnpm db:repair-choice-values` counts by default, `--apply` turns only entries
that read as exactly one option's label into its id (an empty SELECT text into
null), keeps everything else as it is and reports it, and updates each cell
only if it still holds the value it read. It is idempotent.

## Consequences

- A client that wrote labels and relied on them being stored as text is now
  refused or has them resolved; nothing in the repository did.
- Option labels are unique per column only by exact spelling, so two options
  differing in case or spacing cannot be named by label; they can still be
  named by id.
- A query filter on a SELECT with a label no option has is refused instead of
  matching nothing.
