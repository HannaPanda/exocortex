import { describe, expect, it } from 'vitest';

import { accountDeletionRegisterHash } from '@exocortex/database';

import { parseDeletionRegister } from './reapply';

const hash = accountDeletionRegisterHash('user-1');

describe('accountDeletionRegisterHash (issue #150 stage 3)', () => {
  it('is the hex SHA-256 the migration computes in SQL, never the id', () => {
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain('user-1');
    expect(accountDeletionRegisterHash('user-1')).toBe(hash);
    expect(accountDeletionRegisterHash('user-2')).not.toBe(hash);
  });
});

describe('parseDeletionRegister', () => {
  it('reads one entry per line and skips blank lines and comments', () => {
    const entries = parseDeletionRegister(
      `# exocortex deletion register\n${hash}\t2026-12-17T10:00:00Z\n\n`,
    );

    expect(entries).toEqual([{ accountHash: hash, deletedAt: new Date('2026-12-17T10:00:00Z') }]);
  });

  it('keeps the earliest time of a hash named twice', () => {
    const entries = parseDeletionRegister(
      `${hash}\t2026-12-18T10:00:00Z\n${hash}\t2026-12-17T10:00:00Z\r\n`,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.deletedAt).toEqual(new Date('2026-12-17T10:00:00Z'));
  });

  it('refuses a file it cannot read whole, naming the line', () => {
    expect(() => parseDeletionRegister(`${hash}\t2026-12-17T10:00:00Z\nuser-1\tgestern\n`)).toThrow(
      /Line 2/,
    );
    expect(() => parseDeletionRegister(`${hash}\tkein-datum\n`)).toThrow(/Line 1/);
  });

  it('reads an empty register as no entries', () => {
    expect(parseDeletionRegister('')).toEqual([]);
  });
});
