import { describe, expect, it } from 'vitest';

import { findDocumentAddresses, parseDocumentAddress } from './document-address';

const ORIGIN = 'https://exocortex.app';
const WS = 'vi26cktojtuqb2grzj11i5fs';
const DOC = 'cx6fk0cu8mwyq2hd3k1lp0ab';

describe('parseDocumentAddress', () => {
  it('reads a workspace page address on this origin', () => {
    expect(parseDocumentAddress(`${ORIGIN}/arbeitsbereich/${WS}/seite/${DOC}`, ORIGIN)).toEqual({
      documentId: DOC,
      workspaceId: WS,
      view: 'page',
      blockId: null,
      path: `/arbeitsbereich/${WS}/seite/${DOC}`,
    });
  });

  it('reads a shared address, which names no workspace', () => {
    expect(parseDocumentAddress(`  ${ORIGIN}/geteilt/${DOC}\n`, ORIGIN)).toMatchObject({
      documentId: DOC,
      workspaceId: null,
      view: 'shared',
      path: `/geteilt/${DOC}`,
    });
  });

  it('reads a project address', () => {
    expect(
      parseDocumentAddress(`${ORIGIN}/arbeitsbereich/${WS}/projekt/${DOC}`, ORIGIN)?.view,
    ).toBe('project');
  });

  it('keeps a block fragment and drops a query', () => {
    const address = parseDocumentAddress(
      `${ORIGIN}/arbeitsbereich/${WS}/seite/${DOC}?einstellungen=editor#abcd1234ef`,
      ORIGIN,
    );
    expect(address?.blockId).toBe('abcd1234ef');
    expect(address?.path).toBe(`/arbeitsbereich/${WS}/seite/${DOC}`);
  });

  it('ignores a fragment that is no block id', () => {
    expect(
      parseDocumentAddress(`${ORIGIN}/arbeitsbereich/${WS}/seite/${DOC}#Überschrift`, ORIGIN)
        ?.blockId,
    ).toBeNull();
  });

  it('accepts an in-app path without an origin', () => {
    expect(parseDocumentAddress(`/geteilt/${DOC}`, null)?.documentId).toBe(DOC);
  });

  it('refuses the same path on another origin', () => {
    expect(
      parseDocumentAddress(`https://evil.example/arbeitsbereich/${WS}/seite/${DOC}`, ORIGIN),
    ).toBeNull();
    expect(parseDocumentAddress(`${ORIGIN}/geteilt/${DOC}`, null)).toBeNull();
    expect(parseDocumentAddress(`//exocortex.app/geteilt/${DOC}`, ORIGIN)).toBeNull();
  });

  it('refuses addresses that are not a page', () => {
    for (const path of [
      `/arbeitsbereich/${WS}`,
      `/arbeitsbereich/${WS}/karte`,
      `/arbeitsbereich/${WS}/auftraege/${DOC}`,
      `/arbeitsbereich/${WS}/seite/${DOC}/mehr`,
      `/geteilt`,
      `/freigabe/${DOC}`,
      `/geteilt/kurz`,
      `/geteilt/${DOC} und mehr`,
      'kein link',
      '',
    ]) {
      expect(parseDocumentAddress(path, ORIGIN), path).toBeNull();
    }
  });
});

describe('findDocumentAddresses', () => {
  it('finds addresses between words, in links and before punctuation', () => {
    const text = [
      `Lies bitte ${ORIGIN}/arbeitsbereich/${WS}/seite/${DOC}.`,
      `Und [die andere](${ORIGIN}/geteilt/aaaaaaaaaaaaaaaaaaaaaaaa), auch /geteilt/bbbbbbbbbbbbbbbbbbbbbbbb!`,
    ].join('\n');
    expect(
      findDocumentAddresses(text, ORIGIN).map((found) => [found.documentId, found.text]),
    ).toEqual([
      [DOC, `${ORIGIN}/arbeitsbereich/${WS}/seite/${DOC}`],
      ['aaaaaaaaaaaaaaaaaaaaaaaa', `${ORIGIN}/geteilt/aaaaaaaaaaaaaaaaaaaaaaaa`],
      ['bbbbbbbbbbbbbbbbbbbbbbbb', '/geteilt/bbbbbbbbbbbbbbbbbbbbbbbb'],
    ]);
  });

  it('names each page once and leaves foreign origins alone', () => {
    const text = `${ORIGIN}/geteilt/${DOC} ${ORIGIN}/geteilt/${DOC} https://example.org/geteilt/${DOC}`;
    expect(findDocumentAddresses(text, ORIGIN)).toHaveLength(1);
  });

  it('keeps a page and one of its sections apart', () => {
    const text = `${ORIGIN}/geteilt/${DOC} ${ORIGIN}/geteilt/${DOC}#abcd1234ef`;
    expect(findDocumentAddresses(text, ORIGIN).map((found) => found.blockId)).toEqual([
      null,
      'abcd1234ef',
    ]);
  });

  it('does not read a path inside a foreign URL as ours', () => {
    expect(findDocumentAddresses(`https://example.org/geteilt/${DOC}`, ORIGIN)).toEqual([]);
  });

  it('stops at the limit', () => {
    const text = Array.from(
      { length: 5 },
      (_, index) => `/geteilt/${String(index).repeat(10)}`,
    ).join(' ');
    expect(findDocumentAddresses(text, ORIGIN, 3)).toHaveLength(3);
  });
});
