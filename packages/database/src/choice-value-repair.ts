import { resolveByIdOrName } from '@exocortex/contracts';

/**
 * What a stored SELECT or MULTI_SELECT value needs (issue #383).
 *
 * Before the write path resolved labels, a label written into a choice cell
 * was stored as it was: the browser shows such a cell empty, a query shows
 * the text. This decides, for one stored value, whether every entry is an
 * option id of its column already, which entries can be turned into one
 * because they read as exactly one option's label, and which cannot. Pure, so
 * the repair script and its tests share it; nothing is ever dropped, an entry
 * that cannot be resolved stays where it is and is reported.
 */

export interface RepairOption {
  id: string;
  label: string;
}

export interface StoredChoiceValue {
  type: 'SELECT' | 'MULTI_SELECT';
  textValue: string | null;
  jsonValue: unknown;
}

export type ChoiceRepairPlan =
  | { status: 'valid' }
  | {
      status: 'repairable' | 'partly' | 'unresolvable';
      /** Entries that became an option id (an empty SELECT text counts: it becomes null). */
      resolved: number;
      /** Entries that read as several options. */
      ambiguous: number;
      /** Entries that read as no option, a deleted option's id among them. */
      unknown: number;
      /** The value to store, for `repairable` and `partly`; null for `unresolvable`. */
      next: { textValue: string | null } | { jsonValue: string[] } | null;
    };

type EntryOutcome =
  | { kind: 'valid'; id: string }
  | { kind: 'resolved'; id: string }
  | { kind: 'ambiguous' | 'unknown'; raw: string };

function entryOutcome(options: readonly RepairOption[], raw: string): EntryOutcome {
  if (options.some((option) => option.id === raw)) return { kind: 'valid', id: raw };
  const found = resolveByIdOrName(options, raw, (option) => option.label);
  if (found.kind === 'found') return { kind: 'resolved', id: found.entry.id };
  return { kind: found.kind, raw };
}

interface RepairCounts {
  resolved: number;
  ambiguous: number;
  unknown: number;
}

function planOf(outcomes: readonly EntryOutcome[]): RepairCounts {
  return {
    resolved: outcomes.filter((entry) => entry.kind === 'resolved').length,
    ambiguous: outcomes.filter((entry) => entry.kind === 'ambiguous').length,
    unknown: outcomes.filter((entry) => entry.kind === 'unknown').length,
  };
}

export function planChoiceRepair(
  stored: StoredChoiceValue,
  options: readonly RepairOption[],
): ChoiceRepairPlan {
  if (stored.type === 'SELECT') {
    if (stored.textValue === null) return { status: 'valid' };
    if (stored.textValue.trim().length === 0) {
      return {
        status: 'repairable',
        resolved: 1,
        ambiguous: 0,
        unknown: 0,
        next: { textValue: null },
      };
    }
    const outcome = entryOutcome(options, stored.textValue);
    if (outcome.kind === 'valid') return { status: 'valid' };
    const counts = planOf([outcome]);
    return outcome.kind === 'resolved'
      ? { status: 'repairable', ...counts, next: { textValue: outcome.id } }
      : { status: 'unresolvable', ...counts, next: null };
  }

  if (stored.jsonValue === null || stored.jsonValue === undefined) return { status: 'valid' };
  if (!Array.isArray(stored.jsonValue)) {
    return { status: 'unresolvable', resolved: 0, ambiguous: 0, unknown: 1, next: null };
  }
  const outcomes = stored.jsonValue.map((entry): EntryOutcome =>
    typeof entry === 'string'
      ? entryOutcome(options, entry)
      : { kind: 'unknown', raw: String(entry) },
  );
  const counts = planOf(outcomes);
  if (counts.resolved === 0 && counts.ambiguous === 0 && counts.unknown === 0) {
    return { status: 'valid' };
  }
  if (counts.resolved === 0) return { status: 'unresolvable', ...counts, next: null };
  // Resolved entries become ids, each id once; what cannot be resolved stays
  // as it was, because dropping it would be deleting data nobody looked at.
  const next: string[] = [];
  for (const outcome of outcomes) {
    const value =
      outcome.kind === 'valid' || outcome.kind === 'resolved' ? outcome.id : outcome.raw;
    if (!next.includes(value)) next.push(value);
  }
  return {
    status: counts.ambiguous + counts.unknown === 0 ? 'repairable' : 'partly',
    ...counts,
    next: { jsonValue: next },
  };
}
