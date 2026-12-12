import { describe, expect, it } from 'vitest';

import { normalizeDatabaseName, resolveByIdOrName } from './database-value-resolution';
import {
  createDatabaseRowRequestSchema,
  queryDatabaseRowsRequestSchema,
  updateDatabaseRowValuesRequestSchema,
} from './database-views';

const OPTIONS = [
  { id: 'opt_gesehen_0001', label: 'Gesehen' },
  { id: 'opt_offen_000001', label: 'Offen' },
  { id: 'opt_scifi_000001', label: 'Science  Fiction' },
];

describe('normalizeDatabaseName (issue #383)', () => {
  it('ignores case, surrounding space and runs of inner whitespace', () => {
    expect(normalizeDatabaseName('  Science \t Fiction ')).toBe('science fiction');
  });

  it('keeps everything else, so a different word stays different', () => {
    expect(normalizeDatabaseName('Sci-Fi')).not.toBe(normalizeDatabaseName('Science Fiction'));
  });
});

describe('resolveByIdOrName (issue #383)', () => {
  const label = (option: { label: string }) => option.label;

  it('finds an exact id first', () => {
    expect(resolveByIdOrName(OPTIONS, 'opt_offen_000001', label)).toEqual({
      kind: 'found',
      entry: OPTIONS[1],
    });
  });

  it('finds a label after normalizing it', () => {
    expect(resolveByIdOrName(OPTIONS, 'gesehen', label)).toEqual({
      kind: 'found',
      entry: OPTIONS[0],
    });
    expect(resolveByIdOrName(OPTIONS, 'science fiction', label)).toMatchObject({ kind: 'found' });
  });

  it('never guesses: a near miss is unknown', () => {
    expect(resolveByIdOrName(OPTIONS, 'Gesehn', label)).toEqual({ kind: 'unknown' });
    expect(resolveByIdOrName(OPTIONS, 'Gese', label)).toEqual({ kind: 'unknown' });
    expect(resolveByIdOrName(OPTIONS, '   ', label)).toEqual({ kind: 'unknown' });
  });

  it('refuses a name two entries share and names both', () => {
    const twins = [...OPTIONS, { id: 'opt_offen_000002', label: 'offen' }];
    const result = resolveByIdOrName(twins, 'OFFEN', label);
    expect(result.kind).toBe('ambiguous');
    expect(result.kind === 'ambiguous' && result.candidates.map((entry) => entry.id)).toEqual([
      'opt_offen_000001',
      'opt_offen_000002',
    ]);
  });

  it('an exact id still wins where labels are ambiguous', () => {
    const twins = [...OPTIONS, { id: 'opt_offen_000002', label: 'offen' }];
    expect(resolveByIdOrName(twins, 'opt_offen_000002', label)).toMatchObject({ kind: 'found' });
  });
});

describe('row value requests (issue #383)', () => {
  it('take the list every client sends, unchanged', () => {
    const values = [{ propertyId: 'prop_status_0001', value: 'opt_offen_000001' }];
    expect(updateDatabaseRowValuesRequestSchema.parse({ values }).values).toEqual(values);
  });

  it('take an object from column name to value and turn it into the list', () => {
    const parsed = createDatabaseRowRequestSchema.parse({
      title: 'Film',
      values: { Sehstatus: 'Gesehen', ' Genre ': ['Science Fiction', 'Action'] },
    });
    expect(parsed.values).toEqual([
      { propertyId: 'Sehstatus', value: 'Gesehen' },
      { propertyId: 'Genre', value: ['Science Fiction', 'Action'] },
    ]);
  });

  it('a column may be named in the list too', () => {
    const parsed = updateDatabaseRowValuesRequestSchema.parse({
      values: [{ propertyId: 'Status', value: 'Offen' }],
    });
    expect(parsed.values).toEqual([{ propertyId: 'Status', value: 'Offen' }]);
  });

  it('refuse an empty update in either form', () => {
    expect(updateDatabaseRowValuesRequestSchema.safeParse({ values: [] }).success).toBe(false);
    expect(updateDatabaseRowValuesRequestSchema.safeParse({ values: {} }).success).toBe(false);
    expect(createDatabaseRowRequestSchema.parse({}).values).toEqual([]);
  });

  it('a query may name columns in filters and sorts', () => {
    const parsed = queryDatabaseRowsRequestSchema.parse({
      filters: {
        combinator: 'and',
        conditions: [{ propertyId: 'Status', operator: 'equals', value: 'Offen' }],
      },
      sorts: [{ propertyId: 'Genre', direction: 'asc' }],
    });
    expect(parsed.sorts).toEqual([{ propertyId: 'Genre', direction: 'asc' }]);
  });
});
