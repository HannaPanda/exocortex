import { describe, expect, it } from 'vitest';

import { parseDocumentAddress } from '@exocortex/contracts';

import { formatLinkedPagesSection, type LinkedPage } from './linked-pages';

/**
 * Issue #276, ADR-105: what the run is told about the page addresses in the
 * person's messages. Resolution is in `open-page.integration.test.ts`.
 */
const ORIGIN = 'https://exocortex.app';

function address(text: string) {
  const parsed = parseDocumentAddress(text, ORIGIN);
  if (parsed === null) throw new Error(text);
  return { ...parsed, text };
}

const readable: LinkedPage = {
  address: address(`${ORIGIN}/geteilt/pagepagepagepagepagepage#abcd1234ef`),
  status: 'readable',
  page: {
    id: 'pagepagepagepagepagepage',
    title: 'Ideenliste',
    type: 'PAGE',
    archived: false,
    ancestorTitles: ['Projekte'],
    pathElided: false,
    share: { scope: 'PAGE_ONLY', permission: 'READ' },
  },
};

describe('formatLinkedPagesSection', () => {
  it('says nothing when no message names a page', () => {
    expect(formatLinkedPagesSection([], { toolsAvailable: true })).toBeNull();
  });

  it('names the page, its id, its grant and the block, and how to read it', () => {
    const text = formatLinkedPagesSection([readable], { toolsAvailable: true }) ?? '';
    expect(text).toContain('## Seiten aus den Nachrichten');
    expect(text).toContain('„Ideenliste“');
    expect(text).toContain('documentId: `pagepagepagepagepagepage`');
    expect(text).toContain('Pfad: Projekte');
    expect(text).toContain('nur lesen');
    expect(text).toContain('`abcd1234ef`');
    expect(text).toContain('exo_page_read');
    expect(text).toContain('keine Webseite');
  });

  it('says the same for a missing and a forbidden page, and names no title', () => {
    const text =
      formatLinkedPagesSection(
        [
          { address: address(`${ORIGIN}/geteilt/gonegonegonegonegonegone`), status: 'unreachable' },
          {
            address: address(`${ORIGIN}/arbeitsbereich/wswswswswsws/seite/elsewhereelsewhere`),
            status: 'other_workspace',
          },
        ],
        { toolsAvailable: true },
      ) ?? '';
    expect(text).toContain('nennt keine Seite, die du lesen kannst');
    expect(text).toContain('anderen Arbeitsbereich');
  });

  it('tells a run without tools that it cannot read them', () => {
    const text = formatLinkedPagesSection([readable], { toolsAvailable: false }) ?? '';
    expect(text).toContain('Werkzeuge sind aus');
    expect(text).not.toContain('exo_page_read');
    expect(text).not.toContain('exo_page_block_read');
  });
});
