import { describe, expect, it } from 'vitest';

import { searchHitHref } from './document-href';

const base = {
  workspaceId: 'ws11111111',
  documentId: 'doc1111111',
  snippet: '<mark>Quitte</mark>',
};

describe('searchHitHref (issue #389)', () => {
  it('opens a hit in a PDF at its page', () => {
    expect(
      searchHitHref({
        ...base,
        type: 'PAGE',
        attachment: { attachmentId: 'att11111111', page: 7 },
      }),
    ).toBe(
      '/arbeitsbereich/ws11111111/seite/doc1111111?datei=att11111111&pdfseite=7&treffer=Quitte',
    );
  });

  it('opens every other hit at its page as before', () => {
    expect(searchHitHref({ ...base, type: 'PAGE', attachment: null })).toBe(
      '/arbeitsbereich/ws11111111/seite/doc1111111',
    );
    expect(
      searchHitHref({
        ...base,
        type: 'PAGE',
        attachment: { attachmentId: 'att11111111', page: null },
      }),
    ).toBe('/arbeitsbereich/ws11111111/seite/doc1111111');
    expect(
      searchHitHref({
        ...base,
        type: 'PROJECT',
        attachment: { attachmentId: 'att11111111', page: 2 },
      }),
    ).toBe('/arbeitsbereich/ws11111111/projekt/doc1111111');
  });
});
