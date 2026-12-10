import { describe, expect, it } from 'vitest';

import { GERMAN_EDITOR_WORDS } from './editor-words';
import { describeCorrectionAndTruncation, describeStatus } from './media-describe';
import { type MediaDocumentInfo } from './media-info';

const info: MediaDocumentInfo = {
  status: 'ready',
  metadata: null,
  error: null,
  errorCode: null,
  filename: 'gross.pdf',
  extractable: true,
  correction: null,
  truncated: false,
};
const words = GERMAN_EDITOR_WORDS.media;

describe('what the file bar says about a waiting or cut PDF (issue #384)', () => {
  it('says a file waits for the text engine rather than being read', () => {
    expect(describeStatus({ ...info, status: 'pending' }, words)).toBe('Text wird ausgelesen …');
    expect(
      describeStatus(
        { ...info, status: 'pending', waitingSince: '2026-12-10T07:00:00.000Z' },
        words,
      ),
    ).toBe('Wartet auf Texterkennung');
  });

  it('names the page a cut text ends on', () => {
    expect(describeCorrectionAndTruncation({ ...info, truncated: true }, words)).toEqual([
      'Gekürzt',
    ]);
    expect(
      describeCorrectionAndTruncation({ ...info, truncated: true, truncatedAfterPage: 812 }, words),
    ).toEqual(['PDF zu groß, Text endet nach Seite 812']);
  });
});
