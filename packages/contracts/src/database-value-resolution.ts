import { z } from 'zod';

/**
 * How a database write or query names a column and a choice (issue #383).
 *
 * Inside, a column is its id and a SELECT or MULTI_SELECT value is the id of
 * one of the column's options; that model does not change. At the boundary a
 * caller may name either by what it is called instead, because a model that
 * has to carry a table of opaque ids from one call to the next writes the
 * wrong one sooner or later, and before this a label written into a SELECT
 * cell was stored as it was: a write that succeeded, a value no browser shows.
 *
 * The rule is deterministic and narrow on purpose:
 * - an exact id of this column (or of this database's columns) wins;
 * - otherwise the name, compared after `normalizeDatabaseName`, has to match
 *   exactly one candidate;
 * - two or more matches are refused with the candidates, never resolved by
 *   picking one; no match is refused with everything there is to choose from.
 * No fuzzy matching, no model, and never a new option created on the way.
 */

/** A column or an option as a request may name it: its id or its name. */
export const databaseNameOrIdSchema = z.string().trim().min(1).max(200);

/**
 * A name as it is compared: Unicode-normalized, surrounding space dropped,
 * inner runs of whitespace as one space, lower case. "  Science  fiction" and
 * "science fiction" are the same option; "Sci-Fi" is not.
 */
export function normalizeDatabaseName(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export type NameResolution<T> =
  { kind: 'found'; entry: T } | { kind: 'ambiguous'; candidates: T[] } | { kind: 'unknown' };

/**
 * Finds `input` among `entries` by exact id first, then by normalized name.
 * Pure, so the API, the repair script and the tests share one rule.
 */
export function resolveByIdOrName<T extends { id: string }>(
  entries: readonly T[],
  input: string,
  nameOf: (entry: T) => string,
): NameResolution<T> {
  const byId = entries.find((entry) => entry.id === input);
  if (byId !== undefined) return { kind: 'found', entry: byId };
  const wanted = normalizeDatabaseName(input);
  if (wanted.length === 0) return { kind: 'unknown' };
  const matches = entries.filter((entry) => normalizeDatabaseName(nameOf(entry)) === wanted);
  if (matches.length === 1 && matches[0] !== undefined) return { kind: 'found', entry: matches[0] };
  if (matches.length > 1) return { kind: 'ambiguous', candidates: matches };
  return { kind: 'unknown' };
}

/** One option as an error names it, so the caller can correct the call. */
export interface DatabaseOptionCandidate {
  id: string;
  label: string;
}

/** One column as an error names it. */
export interface DatabasePropertyCandidate {
  id: string;
  name: string;
  type: string;
}

/**
 * `details` of `database_option_unknown` and `database_option_ambiguous`:
 * which column, what was asked for, and the options to choose from (all of
 * them when nothing matched, the matching ones when several did).
 */
export interface DatabaseOptionErrorDetails {
  propertyId: string;
  propertyName: string;
  value: string;
  options: DatabaseOptionCandidate[];
}

/**
 * `details` of `database_property_unknown` and `database_property_ambiguous`:
 * what was asked for and the columns to choose from.
 */
export interface DatabasePropertyErrorDetails {
  property: string;
  properties: DatabasePropertyCandidate[];
}

/** The options as a sentence a model can act on: `"Offen" (id: …), …`. */
export function describeOptionCandidates(options: readonly DatabaseOptionCandidate[]): string {
  if (options.length === 0) return 'this column has no options yet';
  return options.map((option) => `"${option.label}" (id: ${option.id})`).join(', ');
}

/** The columns as a sentence a model can act on. */
export function describePropertyCandidates(
  properties: readonly DatabasePropertyCandidate[],
): string {
  return properties
    .map((property) => `"${property.name}" (${property.type}, id: ${property.id})`)
    .join(', ');
}
