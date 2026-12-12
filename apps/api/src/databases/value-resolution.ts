import {
  DATABASE_TITLE_COLUMN_KEY,
  type DatabaseFilterCondition,
  type DatabaseFilterGroup,
  type DatabaseOptionCandidate,
  type DatabaseOptionErrorDetails,
  type DatabasePropertyErrorDetails,
  type DatabaseRowOption,
  type DatabaseRowPropertyValue,
  type DatabaseSort,
  describeOptionCandidates,
  describePropertyCandidates,
  resolveByIdOrName,
} from '@exocortex/contracts';
import type { DatabasePropertyRef, DatabaseQueryScope, PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';

/**
 * The boundary between what a caller names and what is stored (issue #383):
 * a column by id or name, a SELECT or MULTI_SELECT value by option id or
 * label, each resolved within this one database to exactly one id or refused
 * with the candidates. The rule itself is `resolveByIdOrName` in the
 * contracts; this file applies it to writes, query filters and sorts, and
 * names the options a row's values point at on the way out.
 */

export interface ChoiceOption {
  id: string;
  propertyId: string;
  label: string;
}

/** The options of every choice column of one database, in their order. */
export type ChoiceOptions = ReadonlyMap<string, readonly ChoiceOption[]>;

const CHOICE_TYPES = new Set(['SELECT', 'MULTI_SELECT']);

export function isChoiceProperty(property: DatabasePropertyRef): boolean {
  return CHOICE_TYPES.has(property.type);
}

export async function loadChoiceOptions(
  prisma: PrismaClient,
  scope: DatabaseQueryScope,
): Promise<ChoiceOptions> {
  const propertyIds = [...scope.properties.values()]
    .filter(isChoiceProperty)
    .map((property) => property.id);
  const byProperty = new Map<string, ChoiceOption[]>();
  if (propertyIds.length === 0) return byProperty;
  const rows = await prisma.databasePropertyOption.findMany({
    where: { propertyId: { in: propertyIds } },
    select: { id: true, propertyId: true, label: true },
    orderBy: [{ propertyId: 'asc' }, { orderKey: 'asc' }],
  });
  for (const row of rows) {
    const list = byProperty.get(row.propertyId) ?? [];
    list.push(row);
    byProperty.set(row.propertyId, list);
  }
  return byProperty;
}

function propertyName(property: DatabasePropertyRef): string {
  return property.name ?? property.id;
}

function propertyCandidates(
  properties: readonly DatabasePropertyRef[],
): DatabasePropertyErrorDetails['properties'] {
  return properties.map((property) => ({
    id: property.id,
    name: propertyName(property),
    type: property.type,
  }));
}

/** A column of this database by its id or its name, or a refusal naming the columns. */
export function resolveProperty(scope: DatabaseQueryScope, input: string): DatabasePropertyRef {
  const properties = [...scope.properties.values()];
  const found = resolveByIdOrName(properties, input, propertyName);
  if (found.kind === 'found') return found.entry;
  const candidates = propertyCandidates(found.kind === 'ambiguous' ? found.candidates : properties);
  const details: DatabasePropertyErrorDetails = { property: input, properties: candidates };
  if (found.kind === 'ambiguous') {
    throw new AppError(
      'database_property_ambiguous',
      `Several columns of this database are called "${input}"; name one by its id: ${describePropertyCandidates(candidates)}`,
      details,
    );
  }
  throw new AppError(
    'database_property_unknown',
    `This database has no column "${input}". Columns: ${describePropertyCandidates(candidates)}`,
    details,
  );
}

function optionCandidates(options: readonly ChoiceOption[]): DatabaseOptionCandidate[] {
  return options.map((option) => ({ id: option.id, label: option.label }));
}

/** One option of one choice column by id or label, or a refusal naming the options. */
export function resolveOption(
  property: DatabasePropertyRef,
  options: ChoiceOptions,
  input: string,
): string {
  const own = options.get(property.id) ?? [];
  const found = resolveByIdOrName(own, input, (option) => option.label);
  if (found.kind === 'found') return found.entry.id;
  const candidates = optionCandidates(found.kind === 'ambiguous' ? found.candidates : own);
  const details: DatabaseOptionErrorDetails = {
    propertyId: property.id,
    propertyName: propertyName(property),
    value: input,
    options: candidates,
  };
  if (found.kind === 'ambiguous') {
    throw new AppError(
      'database_option_ambiguous',
      `Several options of column "${propertyName(property)}" read "${input}"; name one by its id: ${describeOptionCandidates(candidates)}`,
      details,
    );
  }
  throw new AppError(
    'database_option_unknown',
    `Column "${propertyName(property)}" has no option "${input}". Options: ${describeOptionCandidates(candidates)}. A new option is added with exo_database_option_create, never by writing it.`,
    details,
  );
}

/**
 * A choice value as the ids it is stored as. SELECT takes one option (an
 * empty string clears it, as `null` does); MULTI_SELECT takes a list, or a
 * single option as a list of one, and keeps each option once, in order.
 */
function resolveChoiceValue(
  property: DatabasePropertyRef,
  options: ChoiceOptions,
  value: DatabaseRowPropertyValue['value'],
): DatabaseRowPropertyValue['value'] {
  if (value === null) return null;
  if (property.type === 'SELECT') {
    if (typeof value !== 'string') {
      throw AppError.validation(
        `Column "${propertyName(property)}" is a SELECT and takes one option id or label`,
      );
    }
    return value.trim().length === 0 ? null : resolveOption(property, options, value);
  }
  const list = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(list)) {
    throw AppError.validation(
      `Column "${propertyName(property)}" is a MULTI_SELECT and takes a list of option ids or labels`,
    );
  }
  return [...new Set(list.map((entry) => resolveOption(property, options, entry)))];
}

/**
 * Every value of a write with its column and, for a choice column, its value
 * as ids. Refuses the whole write on the first value it cannot resolve,
 * before anything is stored, and refuses a column named twice.
 */
export function resolveWriteValues(
  scope: DatabaseQueryScope,
  options: ChoiceOptions,
  values: readonly DatabaseRowPropertyValue[],
): DatabaseRowPropertyValue[] {
  const seen = new Set<string>();
  return values.map((entry) => {
    const property = resolveProperty(scope, entry.propertyId);
    if (seen.has(property.id)) {
      throw AppError.validation(
        `Column "${propertyName(property)}" is named more than once in this write`,
        { reason: `column ${property.id} named twice` },
      );
    }
    seen.add(property.id);
    return {
      propertyId: property.id,
      value: isChoiceProperty(property)
        ? resolveChoiceValue(property, options, entry.value)
        : entry.value,
    };
  });
}

function resolveCondition(
  scope: DatabaseQueryScope,
  options: ChoiceOptions,
  condition: DatabaseFilterCondition,
): DatabaseFilterCondition {
  const property = resolveProperty(scope, condition.propertyId);
  const resolved: DatabaseFilterCondition = { ...condition, propertyId: property.id };
  if (!isChoiceProperty(property) || condition.value === undefined) return resolved;
  const value = condition.value;
  if (typeof value === 'string')
    return { ...resolved, value: resolveOption(property, options, value) };
  if (Array.isArray(value)) {
    return { ...resolved, value: value.map((entry) => resolveOption(property, options, entry)) };
  }
  return resolved;
}

/** A query's own filters with every column and choice value as its id. */
export function resolveQueryFilters(
  scope: DatabaseQueryScope,
  options: ChoiceOptions,
  group: DatabaseFilterGroup,
): DatabaseFilterGroup {
  return {
    combinator: group.combinator,
    conditions: group.conditions.map((entry) =>
      'combinator' in entry
        ? resolveQueryFilters(scope, options, entry)
        : resolveCondition(scope, options, entry),
    ),
  };
}

/** A query's own sorts by column id; "title" stays the row's name. */
export function resolveQuerySorts(
  scope: DatabaseQueryScope,
  sorts: readonly DatabaseSort[],
): DatabaseSort[] {
  return sorts.map((sort) =>
    sort.propertyId === DATABASE_TITLE_COLUMN_KEY
      ? sort
      : { ...sort, propertyId: resolveProperty(scope, sort.propertyId).id },
  );
}

/**
 * The `options` of one row: each option its choice values name, once, in
 * the order the cells name them. Left out for a database without a choice
 * column, so those rows answer as before.
 */
export function optionsOfRow(
  values: readonly DatabaseRowPropertyValue[],
  scope: DatabaseQueryScope,
  options: ChoiceOptions,
): { options?: DatabaseRowOption[] } {
  let hasChoiceColumn = false;
  const named: DatabaseRowOption[] = [];
  const seen = new Set<string>();
  for (const entry of values) {
    const property = scope.properties.get(entry.propertyId);
    if (property === undefined || !isChoiceProperty(property)) continue;
    hasChoiceColumn = true;
    const ids =
      typeof entry.value === 'string'
        ? [entry.value]
        : Array.isArray(entry.value)
          ? entry.value
          : [];
    const own = options.get(property.id) ?? [];
    for (const id of ids) {
      const option = own.find((candidate) => candidate.id === id);
      if (option === undefined || seen.has(id)) continue;
      seen.add(id);
      named.push({ id: option.id, propertyId: option.propertyId, label: option.label });
    }
  }
  return hasChoiceColumn ? { options: named } : {};
}
