import { describe, expect, it } from 'vitest';

import { type SearchResult } from '@exocortex/contracts';

import { excerptForeignness } from '../tool.js';

import { attachmentHitAddress, opensAt, placeOf, searchTool } from './search.js';

function hit(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    documentId: 'doc1111111',
    workspaceId: 'ws11111111',
    title: 'Listen',
    icon: null,
    iconColor: null,
    type: 'PAGE',
    path: [],
    snippet: '<mark>Quitte</mark> pflücken',
    snippetAttachmentTrust: null,
    section: null,
    blockId: null,
    attachment: null,
    rank: 1,
    archivedAt: null,
    updatedAt: '2026-11-28T00:00:00.000Z',
    ...overrides,
  };
}

describe('exo_search', () => {
  it('names the list point and the section of a keyword hit (issue #280)', () => {
    const line = placeOf(
      hit({
        blockId: 'punktquitte1',
        section: { blockId: 'zweitehead1', path: ['Garten', 'Zweite Liste'] },
      }),
    );

    expect(line).toBe(', Abschnitt: Garten > Zweite Liste (^zweitehead1), Stelle: ^punktquitte1');
  });

  it('names the file for words out of an attachment, and the block that shows it', () => {
    expect(
      placeOf(
        hit({
          blockId: 'pdfblock0001',
          attachment: { attachmentId: 'att1', filename: 'Vertrag.pdf' },
        }),
      ),
    ).toBe(', im Anhang „Vertrag.pdf“ (attachmentId: att1, gezeigt von ^pdfblock0001)');
    expect(placeOf(hit({ attachment: { attachmentId: 'att1', filename: 'Vertrag.pdf' } }))).toBe(
      ', im Anhang „Vertrag.pdf“ (attachmentId: att1)',
    );
  });

  it('names the page of the PDF the words stand on, when it is known (issue #387)', () => {
    expect(
      placeOf(hit({ attachment: { attachmentId: 'att1', filename: 'Buch.pdf', page: 412 } })),
    ).toBe(', im Anhang „Buch.pdf“ (attachmentId: att1, PDF-Seite 412)');
    expect(
      placeOf(hit({ attachment: { attachmentId: 'att1', filename: 'Buch.pdf', page: null } })),
    ).toBe(', im Anhang „Buch.pdf“ (attachmentId: att1)');
  });

  it('says nothing about a hit that is not located', () => {
    expect(placeOf(hit())).toBe('');
  });

  it('hands over the address that opens a PDF on its page (issue #389)', () => {
    const inBook = hit({
      snippet: 'auf <mark>Quitten</mark> folgt',
      attachment: { attachmentId: 'att11111111', filename: 'Buch.pdf', page: 280 },
    });
    expect(attachmentHitAddress(inBook, undefined)).toBe(
      '/arbeitsbereich/ws11111111/seite/doc1111111?datei=att11111111&pdfseite=280&treffer=Quitten',
    );
    expect(opensAt(inBook, 'https://exocortex.example')).toBe(
      ', öffnen: https://exocortex.example/arbeitsbereich/ws11111111/seite/doc1111111?datei=att11111111&pdfseite=280&treffer=Quitten',
    );
    // Without a known page the hit opens the page as before, and says nothing.
    expect(
      opensAt(
        hit({ attachment: { attachmentId: 'att11111111', filename: 'Buch.pdf', page: null } }),
        undefined,
      ),
    ).toBe('');
    expect(opensAt(hit(), undefined)).toBe('');
  });

  it('tells the caller how to read the place it names', () => {
    expect(searchTool.description).toContain('exo_page_block_read');
    expect(searchTool.description).toContain('Listenpunkt');
  });
});

describe('foreign text in snippets (issue #356)', () => {
  it("says nothing while every snippet is a page's own text", () => {
    expect(excerptForeignness([hit(), hit()])).toEqual({});
  });

  it('marks the answer foreign when one snippet comes out of a file not vouched for', () => {
    expect(
      excerptForeignness([
        hit(),
        hit({ snippetAttachmentTrust: { trusted: true, reason: 'own_screened' } }),
        hit({ snippetAttachmentTrust: { trusted: false, reason: 'not_own' } }),
      ]),
    ).toEqual({ untrustedOrigin: 'attachment' });
  });

  it("keeps writing open when every such snippet is the reader's own screened file", () => {
    expect(
      excerptForeignness([
        hit({ snippetAttachmentTrust: { trusted: true, reason: 'own_screened' } }),
      ]),
    ).toEqual({ untrustedOrigin: 'attachment', ownScreenedSource: true });
  });
});
