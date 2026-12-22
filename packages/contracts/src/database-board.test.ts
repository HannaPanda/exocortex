import { describe, expect, it } from 'vitest';

import { configWithoutBoardLeftovers, databaseBoardColumnsSchema } from './database-board';

const SORT = { propertyId: 'prop_due_1', direction: 'asc' as const };

describe('databaseBoardColumnsSchema', () => {
  it('takes a limit from one card up and nothing below', () => {
    expect(databaseBoardColumnsSchema.safeParse({ opt: { limit: 1 } }).success).toBe(true);
    expect(databaseBoardColumnsSchema.safeParse({ opt: { limit: 0 } }).success).toBe(false);
  });
});

describe('configWithoutBoardLeftovers', () => {
  it('drops the settings of a deleted option and the order by a deleted column', () => {
    const config = {
      rowHeight: 'tall',
      boardColumns: { gone: { hidden: true }, kept: { limit: 5, sort: SORT } },
    };
    expect(
      configWithoutBoardLeftovers(config, { propertyId: 'prop_due_1', optionIds: ['gone'] }),
    ).toEqual({ rowHeight: 'tall', boardColumns: { kept: { limit: 5 } } });
  });

  it('answers null when nothing named it or the blob does not parse', () => {
    const gone = { propertyId: 'prop_other', optionIds: ['other'] };
    expect(
      configWithoutBoardLeftovers({ boardColumns: { kept: { sort: SORT } } }, gone),
    ).toBeNull();
    expect(configWithoutBoardLeftovers({}, gone)).toBeNull();
    expect(configWithoutBoardLeftovers({ boardColumns: 'x' }, gone)).toBeNull();
    expect(configWithoutBoardLeftovers(null, gone)).toBeNull();
  });
});
