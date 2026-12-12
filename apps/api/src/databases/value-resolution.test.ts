import { describe, expect, it } from 'vitest';

import {
  buildDerivedSchema,
  buildPropertyMap,
  type DatabasePropertyRef,
  type DatabaseQueryScope,
} from '@exocortex/database';

import { AppError } from '../common/app-error';

import {
  type ChoiceOption,
  type ChoiceOptions,
  optionsOfRow,
  resolveQueryFilters,
  resolveQuerySorts,
  resolveWriteValues,
} from './value-resolution';

const DB = 'collection_000001';
const PROPERTIES: DatabasePropertyRef[] = [
  { id: 'prop_status_00001', type: 'SELECT', name: 'Sehstatus', documentId: DB },
  { id: 'prop_genre_000001', type: 'MULTI_SELECT', name: 'Genre', documentId: DB },
  { id: 'prop_notes_000001', type: 'TEXT', name: 'Notiz', documentId: DB },
];
const SCOPE: DatabaseQueryScope = {
  properties: buildPropertyMap(PROPERTIES),
  schema: buildDerivedSchema(PROPERTIES),
};

function option(id: string, propertyId: string, label: string): ChoiceOption {
  return { id, propertyId, label };
}

const OPTIONS: ChoiceOptions = new Map([
  [
    'prop_status_00001',
    [
      option('opt_seen_0000001', 'prop_status_00001', 'Gesehen'),
      option('opt_open_0000001', 'prop_status_00001', 'Offen'),
    ],
  ],
  [
    'prop_genre_000001',
    [
      option('opt_scifi_000001', 'prop_genre_000001', 'Science Fiction'),
      option('opt_action_00001', 'prop_genre_000001', 'Action'),
      option('opt_drama_000001', 'prop_genre_000001', 'Drama'),
      option('opt_drama_000002', 'prop_genre_000001', 'drama'),
    ],
  ],
]);

function refusal(run: () => unknown): AppError {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('resolveWriteValues (issue #383)', () => {
  it('keeps ids as they are, so every id-based client is unchanged', () => {
    expect(
      resolveWriteValues(SCOPE, OPTIONS, [
        { propertyId: 'prop_status_00001', value: 'opt_seen_0000001' },
        { propertyId: 'prop_genre_000001', value: ['opt_action_00001'] },
      ]),
    ).toEqual([
      { propertyId: 'prop_status_00001', value: 'opt_seen_0000001' },
      { propertyId: 'prop_genre_000001', value: ['opt_action_00001'] },
    ]);
  });

  it('resolves column names and option labels to ids', () => {
    expect(
      resolveWriteValues(SCOPE, OPTIONS, [
        { propertyId: 'sehstatus', value: ' gesehen ' },
        { propertyId: 'Genre', value: ['Science  Fiction', 'Action', 'opt_action_00001'] },
      ]),
    ).toEqual([
      { propertyId: 'prop_status_00001', value: 'opt_seen_0000001' },
      // each option once, in the order named
      { propertyId: 'prop_genre_000001', value: ['opt_scifi_000001', 'opt_action_00001'] },
    ]);
  });

  it('takes a single MULTI_SELECT option as a list of one', () => {
    expect(resolveWriteValues(SCOPE, OPTIONS, [{ propertyId: 'Genre', value: 'Action' }])).toEqual([
      { propertyId: 'prop_genre_000001', value: ['opt_action_00001'] },
    ]);
  });

  it('clears a choice with null or an empty string, and an empty list stays empty', () => {
    expect(
      resolveWriteValues(SCOPE, OPTIONS, [
        { propertyId: 'Sehstatus', value: '' },
        { propertyId: 'Genre', value: [] },
      ]),
    ).toEqual([
      { propertyId: 'prop_status_00001', value: null },
      { propertyId: 'prop_genre_000001', value: [] },
    ]);
    expect(resolveWriteValues(SCOPE, OPTIONS, [{ propertyId: 'Sehstatus', value: null }])).toEqual([
      { propertyId: 'prop_status_00001', value: null },
    ]);
  });

  it('refuses a label that is not an option, naming every option', () => {
    const error = refusal(() =>
      resolveWriteValues(SCOPE, OPTIONS, [{ propertyId: 'Sehstatus', value: 'Gesehn' }]),
    );
    expect(error.code).toBe('database_option_unknown');
    expect(error.details).toEqual({
      propertyId: 'prop_status_00001',
      propertyName: 'Sehstatus',
      value: 'Gesehn',
      options: [
        { id: 'opt_seen_0000001', label: 'Gesehen' },
        { id: 'opt_open_0000001', label: 'Offen' },
      ],
    });
    expect(error.message).toContain('"Gesehen" (id: opt_seen_0000001)');
  });

  it('refuses an option id of another column', () => {
    const error = refusal(() =>
      resolveWriteValues(SCOPE, OPTIONS, [{ propertyId: 'Sehstatus', value: 'opt_action_00001' }]),
    );
    expect(error.code).toBe('database_option_unknown');
  });

  it('refuses a label two options share, naming both', () => {
    const error = refusal(() =>
      resolveWriteValues(SCOPE, OPTIONS, [{ propertyId: 'Genre', value: ['DRAMA'] }]),
    );
    expect(error.code).toBe('database_option_ambiguous');
    expect((error.details as { options: unknown[] }).options).toEqual([
      { id: 'opt_drama_000001', label: 'Drama' },
      { id: 'opt_drama_000002', label: 'drama' },
    ]);
  });

  it('refuses an unknown column, naming the columns', () => {
    const error = refusal(() =>
      resolveWriteValues(SCOPE, OPTIONS, [{ propertyId: 'Status', value: 'Offen' }]),
    );
    expect(error.code).toBe('database_property_unknown');
    expect((error.details as { properties: unknown[] }).properties).toHaveLength(3);
  });

  it('refuses a column name two columns share', () => {
    const twins: DatabasePropertyRef[] = [
      ...PROPERTIES,
      { id: 'prop_status_00002', type: 'TEXT', name: 'sehstatus', documentId: DB },
    ];
    const scope = { properties: buildPropertyMap(twins), schema: buildDerivedSchema(twins) };
    const error = refusal(() =>
      resolveWriteValues(scope, OPTIONS, [{ propertyId: 'Sehstatus', value: 'Offen' }]),
    );
    expect(error.code).toBe('database_property_ambiguous');
  });

  it('refuses a column named twice, and a wrong shape', () => {
    expect(
      refusal(() =>
        resolveWriteValues(SCOPE, OPTIONS, [
          { propertyId: 'Sehstatus', value: 'Offen' },
          { propertyId: 'prop_status_00001', value: 'Gesehen' },
        ]),
      ).code,
    ).toBe('validation_failed');
    expect(
      refusal(() => resolveWriteValues(SCOPE, OPTIONS, [{ propertyId: 'Sehstatus', value: 3 }]))
        .code,
    ).toBe('validation_failed');
  });

  it('never reads a text value as an option', () => {
    expect(resolveWriteValues(SCOPE, OPTIONS, [{ propertyId: 'Notiz', value: 'Gesehen' }])).toEqual(
      [{ propertyId: 'prop_notes_000001', value: 'Gesehen' }],
    );
  });
});

describe('query filters and sorts (issue #383)', () => {
  it('resolve names and labels, nested groups included', () => {
    expect(
      resolveQueryFilters(SCOPE, OPTIONS, {
        combinator: 'and',
        conditions: [
          { propertyId: 'Sehstatus', operator: 'equals', value: 'offen' },
          {
            combinator: 'or',
            conditions: [{ propertyId: 'Genre', operator: 'contains', value: 'Action' }],
          },
          { propertyId: 'Notiz', operator: 'contains', value: 'Gesehen' },
          { propertyId: 'Sehstatus', operator: 'is_empty' },
        ],
      }),
    ).toEqual({
      combinator: 'and',
      conditions: [
        { propertyId: 'prop_status_00001', operator: 'equals', value: 'opt_open_0000001' },
        {
          combinator: 'or',
          conditions: [
            { propertyId: 'prop_genre_000001', operator: 'contains', value: 'opt_action_00001' },
          ],
        },
        { propertyId: 'prop_notes_000001', operator: 'contains', value: 'Gesehen' },
        { propertyId: 'prop_status_00001', operator: 'is_empty' },
      ],
    });
  });

  it('refuse an unknown label instead of matching nothing', () => {
    expect(
      refusal(() =>
        resolveQueryFilters(SCOPE, OPTIONS, {
          combinator: 'and',
          conditions: [{ propertyId: 'Sehstatus', operator: 'equals', value: 'Später' }],
        }),
      ).code,
    ).toBe('database_option_unknown');
  });

  it('sort by name, and "title" stays the row name', () => {
    expect(
      resolveQuerySorts(SCOPE, [
        { propertyId: 'title', direction: 'asc' },
        { propertyId: 'genre', direction: 'desc' },
      ]),
    ).toEqual([
      { propertyId: 'title', direction: 'asc' },
      { propertyId: 'prop_genre_000001', direction: 'desc' },
    ]);
  });
});

describe('optionsOfRow (issue #383)', () => {
  it('names the options a row chose, and leaves out what names no option', () => {
    expect(
      optionsOfRow(
        [
          { propertyId: 'prop_status_00001', value: 'Gesehen' },
          { propertyId: 'prop_genre_000001', value: ['opt_action_00001', 'opt_scifi_000001'] },
        ],
        SCOPE,
        OPTIONS,
      ),
    ).toEqual({
      options: [
        { id: 'opt_action_00001', propertyId: 'prop_genre_000001', label: 'Action' },
        { id: 'opt_scifi_000001', propertyId: 'prop_genre_000001', label: 'Science Fiction' },
      ],
    });
  });

  it('is absent for a database without a choice column', () => {
    expect(optionsOfRow([{ propertyId: 'prop_notes_000001', value: 'x' }], SCOPE, OPTIONS)).toEqual(
      {},
    );
  });
});
