import { describe, expect, it } from 'vitest';

import {
  databaseUniqueIdConfigRequestSchema,
  formatUniqueId,
  parseUniqueIdPropertyConfig,
  parseUniqueIdQuery,
  parseUniqueIdValue,
} from './database-views';

describe('UNIQUE_ID values (issue #339)', () => {
  it('reads as the prefix and the number, or the number alone', () => {
    expect(formatUniqueId('DA', 123)).toBe('DA-123');
    expect(formatUniqueId(null, 7)).toBe('7');
    expect(formatUniqueId('', 7)).toBe('7');
  });

  it('takes a written value as a number or as the id with the column prefix', () => {
    expect(parseUniqueIdValue('DA', 12)).toBe(12);
    expect(parseUniqueIdValue('DA', 'DA-123')).toBe(123);
    expect(parseUniqueIdValue('DA', 'da 123')).toBe(123);
    expect(parseUniqueIdValue('DA', '123')).toBe(123);
    expect(parseUniqueIdValue(null, '9')).toBe(9);
    expect(parseUniqueIdValue('DA', 'XY-123')).toBeNull();
    expect(parseUniqueIdValue('DA', 1.5)).toBeNull();
    expect(parseUniqueIdValue('DA', -1)).toBeNull();
    expect(parseUniqueIdValue('DA', true)).toBeNull();
  });

  it('reads a search for an id, and nothing else', () => {
    expect(parseUniqueIdQuery('DA-123')).toEqual({ prefix: 'da', value: 123 });
    expect(parseUniqueIdQuery(' da 123 ')).toEqual({ prefix: 'da', value: 123 });
    expect(parseUniqueIdQuery('DA123')).toEqual({ prefix: 'da', value: 123 });
    expect(parseUniqueIdQuery('123')).toEqual({ prefix: '', value: 123 });
    expect(parseUniqueIdQuery('Rechnung vom Mai')).toBeNull();
    expect(parseUniqueIdQuery('DA-')).toBeNull();
  });

  it('keeps only a prefix in the stored config and refuses a dash', () => {
    expect(parseUniqueIdPropertyConfig({ prefix: 'DA' })).toEqual({ prefix: 'DA' });
    expect(parseUniqueIdPropertyConfig({ prefix: '' })).toEqual({ prefix: null });
    expect(parseUniqueIdPropertyConfig(null)).toEqual({ prefix: null });
    expect(databaseUniqueIdConfigRequestSchema.safeParse({ prefix: 'D-A' }).success).toBe(false);
    expect(databaseUniqueIdConfigRequestSchema.safeParse({ startAt: 5 }).success).toBe(true);
    expect(databaseUniqueIdConfigRequestSchema.safeParse({ other: 1 }).success).toBe(false);
  });
});

describe('a UNIQUE_ID config request', () => {
  it('leaves the prefix out when the request does', () => {
    expect(databaseUniqueIdConfigRequestSchema.parse({ startAt: 3 })).toEqual({ startAt: 3 });
  });
});
