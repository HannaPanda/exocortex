import { describe, expect, it } from 'vitest';

import {
  attachmentPlaceOf,
  attachmentPlaceOfHit,
  attachmentPlaceQuery,
  firstMarkedWords,
} from './attachment-place';

const ID = 'att0000000001';

describe('attachment place (issue #389)', () => {
  it('reads the first marked words of a snippet', () => {
    expect(firstMarkedWords('vor <mark>Häuser</mark> und <mark>Haus</mark>')).toBe('Häuser');
    expect(firstMarkedWords('kein Treffer')).toBeNull();
  });

  it('gives a hit with a known PDF page a place, and every other hit none', () => {
    const snippet = 'auf <mark>Seite</mark> drei';
    expect(attachmentPlaceOfHit({ snippet, attachment: { attachmentId: ID, page: 280 } })).toEqual({
      attachmentId: ID,
      page: 280,
      words: 'Seite',
    });
    expect(attachmentPlaceOfHit({ snippet, attachment: { attachmentId: ID, page: null } })).toBe(
      null,
    );
    expect(attachmentPlaceOfHit({ snippet, attachment: { attachmentId: ID } })).toBeNull();
    expect(attachmentPlaceOfHit({ snippet, attachment: null })).toBeNull();
    expect(attachmentPlaceOfHit({ snippet })).toBeNull();
  });

  it('writes an address and reads the same place back', () => {
    const place = { attachmentId: ID, page: 12, words: 'Grüne Wiese & mehr' };
    const query = attachmentPlaceQuery(place);
    expect(query.startsWith('?datei=att0000000001&pdfseite=12&treffer=')).toBe(true);
    expect(attachmentPlaceOf(new URLSearchParams(query))).toEqual(place);
    expect(attachmentPlaceQuery({ ...place, words: null })).toBe(
      '?datei=att0000000001&pdfseite=12',
    );
  });

  it('refuses an address that names no place or names it wrongly', () => {
    expect(attachmentPlaceOf(new URLSearchParams('p=row00000001'))).toBeNull();
    expect(attachmentPlaceOf(new URLSearchParams(`datei=${ID}`))).toBeNull();
    expect(attachmentPlaceOf(new URLSearchParams(`datei=${ID}&pdfseite=0`))).toBeNull();
    expect(attachmentPlaceOf(new URLSearchParams(`datei=${ID}&pdfseite=-1`))).toBeNull();
    expect(attachmentPlaceOf(new URLSearchParams('datei=a"b&pdfseite=2'))).toBeNull();
    expect(attachmentPlaceOf(new URLSearchParams(`datei=${ID}&pdfseite=3&treffer=%20`))).toEqual({
      attachmentId: ID,
      page: 3,
      words: null,
    });
  });
});
