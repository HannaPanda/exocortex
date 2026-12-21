import { describe, expect, it } from 'vitest';

import {
  type AttachmentTextRow,
  lastPlacedPage,
  projectAttachmentText,
} from './attachment-text-projection';

const row: AttachmentTextRow = {
  createdById: 'user-1',
  filename: 'gross.pdf',
  mimeType: 'application/pdf',
  textStatus: 'READY',
  extractedText: 'x'.repeat(30),
  textExtractedAt: new Date('2026-12-10T08:00:00.000Z'),
  textExtractionError: null,
  textErrorCode: null,
  textMetadata: null,
  textTruncated: true,
  textPageStarts: [0, 10, 20, -1],
  textWaitingSince: null,
  correctedText: null,
  textCorrectedAt: null,
  textCorrectedById: null,
  screening: null,
  fetchedFromUrl: false,
};

describe('where a cut text ends (issue #384)', () => {
  it('names the last placed page', () => {
    expect(lastPlacedPage([0, 10, 20, -1])).toBe(3);
    expect(lastPlacedPage([-1, -1])).toBeNull();
    expect(lastPlacedPage([])).toBeNull();
  });

  it('says it on a truncated machine text and never on a whole one or a correction', () => {
    expect(
      projectAttachmentText('a1', row, 'user-1', { markedSafe: false }).truncatedAfterPage,
    ).toBe(3);
    expect(
      projectAttachmentText('a1', { ...row, textTruncated: false }, 'user-1', { markedSafe: false })
        .truncatedAfterPage,
    ).toBeNull();
    expect(
      projectAttachmentText(
        'a1',
        {
          ...row,
          correctedText: 'von Hand',
          textCorrectedById: 'user-1',
          textCorrectedAt: new Date(),
        },
        'user-1',
        { markedSafe: false },
      ).truncatedAfterPage,
    ).toBeNull();
  });

  it('reports since when a pending file waits for its engine', () => {
    const since = new Date('2026-12-10T07:00:00.000Z');
    const projected = projectAttachmentText(
      'a1',
      { ...row, textStatus: 'PENDING', textWaitingSince: since },
      'user-1',
      { markedSafe: false },
    );
    expect(projected.status).toBe('pending');
    expect(projected.waitingSince).toBe(since.toISOString());
  });
});
