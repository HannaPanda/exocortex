import { describe, expect, it } from 'vitest';

import { type LinkAddressContext, linkAddressFor } from './link-address';

const context: LinkAddressContext = {
  origin: 'https://exocortex.example',
  pathname: '/arbeitsbereich/w1/seite/p1',
  pageHref: (documentId) => `/arbeitsbereich/w1/seite/${documentId}`,
};

describe('linkAddressFor', () => {
  it('copies an external and a mail address as written', () => {
    expect(linkAddressFor({ kind: 'external', url: 'https://example.org/a' }, context)).toBe(
      'https://example.org/a',
    );
    expect(linkAddressFor({ kind: 'mailto', url: 'mailto:a@example.org' }, context)).toBe(
      'mailto:a@example.org',
    );
  });

  it('makes a path inside the application and an attachment absolute', () => {
    expect(linkAddressFor({ kind: 'route', path: '/arbeitsbereich/w1/seite/p2' }, context)).toBe(
      'https://exocortex.example/arbeitsbereich/w1/seite/p2',
    );
    expect(linkAddressFor({ kind: 'attachment', path: '/api/attachments/a1' }, context)).toBe(
      'https://exocortex.example/api/attachments/a1',
    );
  });

  it('places a section link on the open page', () => {
    expect(linkAddressFor({ kind: 'anchor', blockId: 'b7' }, context)).toBe(
      'https://exocortex.example/arbeitsbereich/w1/seite/p1#b7',
    );
  });

  it('copies a page reference as the address of the page it means', () => {
    expect(linkAddressFor({ kind: 'wiki', title: 'Plan', documentId: 'p9' }, context)).toBe(
      'https://exocortex.example/arbeitsbereich/w1/seite/p9',
    );
    // A lookup's single match stands in for a missing identity.
    expect(linkAddressFor({ kind: 'wiki', title: 'Plan' }, context, 'p3')).toBe(
      'https://exocortex.example/arbeitsbereich/w1/seite/p3',
    );
  });

  it('copies a reference nobody could resolve the way it is written', () => {
    expect(linkAddressFor({ kind: 'wiki', title: 'Plan' }, context)).toBe('[[Plan]]');
    expect(linkAddressFor({ kind: 'unknown' }, context)).toBeNull();
  });
});
