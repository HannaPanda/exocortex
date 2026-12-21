import { describe, expect, it } from 'vitest';

import { aiFilledValueForeignText, collectionOrigin } from './foreign-text';

/**
 * How a value an AI fill wrote is read later (issue #425): by what the model
 * read for its cell, and trusted only by the requester when every file was
 * their own screened upload (ADR-096).
 */
describe('aiFilledValueForeignText', () => {
  const READER = 'reader_000000001';
  const OTHER = 'other_0000000001';

  it('reads a value made from our own text as our own', () => {
    expect(
      aiFilledValueForeignText(
        { materialOrigin: null, materialTrusted: true, requesterId: READER, markedSafe: false },
        READER,
      ),
    ).toBeNull();
  });

  it("trusts a value made from the requester's own screened file, for the requester only", () => {
    const source = {
      materialOrigin: 'attachment',
      materialTrusted: true,
      requesterId: READER,
      markedSafe: false,
    };
    expect(aiFilledValueForeignText(source, READER)).toEqual({
      origin: 'attachment',
      trusted: true,
    });
    expect(aiFilledValueForeignText(source, OTHER)).toEqual({
      origin: 'attachment',
      trusted: false,
    });
  });

  it('keeps a value made from foreign material foreign, whoever reads it', () => {
    expect(
      aiFilledValueForeignText(
        {
          materialOrigin: 'attachment',
          materialTrusted: false,
          requesterId: READER,
          markedSafe: false,
        },
        READER,
      ),
    ).toEqual({ origin: 'attachment', trusted: false });
    expect(
      aiFilledValueForeignText(
        {
          materialOrigin: 'calendar',
          materialTrusted: true,
          requesterId: READER,
          markedSafe: false,
        },
        READER,
      ),
    ).toEqual({ origin: 'calendar', trusted: false });
  });

  it('counts a mark whose cell is gone as a foreign file', () => {
    expect(
      aiFilledValueForeignText(
        { materialOrigin: undefined, materialTrusted: null, requesterId: null, markedSafe: false },
        READER,
      ),
    ).toEqual({ origin: 'attachment', trusted: false });
  });

  it('trusts a value its reader marked as safe, for that reader whatever the material (issue #430)', () => {
    expect(
      aiFilledValueForeignText(
        {
          materialOrigin: 'calendar',
          materialTrusted: false,
          requesterId: OTHER,
          markedSafe: true,
        },
        READER,
      ),
    ).toEqual({ origin: 'calendar', trusted: true });
    expect(
      aiFilledValueForeignText(
        { materialOrigin: undefined, materialTrusted: null, requesterId: null, markedSafe: true },
        READER,
      ),
    ).toEqual({ origin: 'attachment', trusted: true });
    expect(
      aiFilledValueForeignText(
        { materialOrigin: null, materialTrusted: true, requesterId: READER, markedSafe: true },
        READER,
      ),
    ).toBeNull();
  });
});

describe('collectionOrigin', () => {
  it('names the origin of a marked database and nothing for any other', () => {
    expect(collectionOrigin('calendar')).toBe('calendar');
    expect(collectionOrigin(null)).toBeNull();
    expect(collectionOrigin('internal')).toBeNull();
    expect(collectionOrigin('something-else')).toBeNull();
  });
});
