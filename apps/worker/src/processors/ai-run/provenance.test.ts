import { describe, expect, it } from 'vitest';

import { RunProvenance } from './provenance';

const ok = { isError: false, refused: false, text: 'x' };

describe('RunProvenance (issue #397)', () => {
  it('numbers the foreign sources and names them on every later change', () => {
    const provenance = new RunProvenance();
    expect(provenance.observe('exo_page_write', ok)).toEqual({});
    expect(
      provenance.observe('exo_web_fetch', {
        ...ok,
        untrustedOrigin: 'web',
        source: { url: 'https://example.com/' },
      }),
    ).toEqual({ source: { index: 1, origin: 'web', url: 'https://example.com/' } });
    expect(provenance.observe('exo_page_read', ok)).toEqual({});
    expect(
      provenance.observe('exo_attachment_read_text', {
        ...ok,
        ownScreenedSource: true,
        source: { attachmentId: 'file123456', fromPage: 2, toPage: 3 },
      }),
    ).toEqual({
      source: {
        index: 2,
        origin: 'attachment',
        attachmentId: 'file123456',
        fromPage: 2,
        toPage: 3,
      },
    });
    expect(provenance.observe('exo_page_write', ok)).toEqual({ afterSources: [1, 2] });
    expect(provenance.observe('exo_page_create', ok)).toEqual({ afterSources: [1, 2] });
  });

  it('counts nothing that was refused or failed', () => {
    const provenance = new RunProvenance();
    provenance.observe('exo_web_fetch', { ...ok, isError: true, untrustedOrigin: 'web' });
    expect(provenance.observe('exo_page_write', ok)).toEqual({});
    provenance.observe('exo_web_fetch', { ...ok, untrustedOrigin: 'web' });
    expect(provenance.observe('exo_page_write', { ...ok, refused: true })).toEqual({});
  });

  it('keeps an odd address from costing the event', () => {
    const provenance = new RunProvenance();
    const long = `https://example.com/${'a'.repeat(5000)}`;
    const { source } = provenance.observe('exo_web_fetch', {
      ...ok,
      untrustedOrigin: 'web',
      source: { url: long, urls: Array.from({ length: 30 }, () => long) },
    });
    expect(source?.url).toHaveLength(2048);
    expect(source?.urls).toHaveLength(10);
  });
});
