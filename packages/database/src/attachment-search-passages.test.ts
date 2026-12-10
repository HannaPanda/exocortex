import { describe, expect, it } from 'vitest';

import {
  ATTACHMENT_PASSAGE_CHARS,
  ATTACHMENT_PASSAGE_OVERLAP_CHARS,
  attachmentPassageHash,
  cutAttachmentPassages,
  pageAtOffset,
} from './attachment-search-passages';

/** A long text of numbered words, so every cut can be checked against it. */
function words(count: number): string {
  return Array.from({ length: count }, (_, index) => `wort${index}`).join(' ');
}

describe('cutAttachmentPassages', () => {
  it('covers the whole text from where the projection ends, and nothing before it', () => {
    const text = words(30_000);
    const passages = cutAttachmentPassages(text, 1_000);

    expect(passages[0]?.startChar).toBe(1_000);
    const last = passages.at(-1);
    expect((last?.startChar ?? 0) + (last?.text.length ?? 0)).toBe(text.length);
    for (const passage of passages) {
      expect(passage.text).toBe(
        text.slice(passage.startChar, passage.startChar + passage.text.length),
      );
      expect(passage.text.length).toBeLessThanOrEqual(ATTACHMENT_PASSAGE_CHARS);
    }
    expect(passages.map((passage) => passage.ordinal)).toEqual(passages.map((_, index) => index));
  });

  it('never splits a word, and overlaps so a phrase across a cut still matches', () => {
    const text = words(30_000);
    const passages = cutAttachmentPassages(text, 0);
    expect(passages.length).toBeGreaterThan(2);

    for (let index = 1; index < passages.length; index += 1) {
      const previous = passages[index - 1];
      const passage = passages[index];
      if (previous === undefined || passage === undefined) continue;
      const end = previous.startChar + previous.text.length;
      // Ends on whitespace and starts at the beginning of a word.
      expect(text.charAt(end)).toBe(' ');
      expect(text.charAt(passage.startChar - 1)).toBe(' ');
      expect(end - passage.startChar).toBeGreaterThanOrEqual(ATTACHMENT_PASSAGE_OVERLAP_CHARS);
    }
  });

  it('cuts a text without any whitespace too, without splitting a surrogate pair', () => {
    const text = '😀'.repeat(ATTACHMENT_PASSAGE_CHARS);
    const passages = cutAttachmentPassages(text, 0);
    expect(passages.length).toBeGreaterThan(1);
    for (const passage of passages) {
      // A lone surrogate at either end would mean a pair was cut in two.
      expect(passage.text.charCodeAt(0)).not.toBe(0xde00);
      expect(passage.text.charCodeAt(passage.text.length - 1)).not.toBe(0xd83d);
    }
    const last = passages.at(-1);
    expect((last?.startChar ?? 0) + (last?.text.length ?? 0)).toBe(text.length);
  });

  it('gives no passages when the projection holds the whole text', () => {
    expect(cutAttachmentPassages('kurz', 4)).toEqual([]);
    expect(cutAttachmentPassages('', 0)).toEqual([]);
  });
});

describe('pageAtOffset', () => {
  it('names the last placed page starting at or before the offset', () => {
    const starts = [0, 100, -1, 300];
    expect(pageAtOffset(starts, 0)).toBe(1);
    expect(pageAtOffset(starts, 150)).toBe(2);
    // Page 3 could not be placed, so its text counts to page 2.
    expect(pageAtOffset(starts, 299)).toBe(2);
    expect(pageAtOffset(starts, 5_000)).toBe(4);
  });

  it('knows no page for a file without pages', () => {
    expect(pageAtOffset([], 10)).toBeNull();
  });
});

describe('attachmentPassageHash', () => {
  it('changes with the text and with where the passages start', () => {
    const base = attachmentPassageHash({ text: 'abc', fromChar: 0 });
    expect(attachmentPassageHash({ text: 'abc', fromChar: 0 })).toBe(base);
    expect(attachmentPassageHash({ text: 'abd', fromChar: 0 })).not.toBe(base);
    expect(attachmentPassageHash({ text: 'abc', fromChar: 1 })).not.toBe(base);
  });
});
