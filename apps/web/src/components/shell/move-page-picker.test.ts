import { describe, expect, it } from 'vitest';

import { type DocumentTreeNode } from '@exocortex/contracts';

import { matchesQuery, moveCandidates } from './move-page-picker';

function node(
  id: string,
  children: DocumentTreeNode[] = [],
  type: DocumentTreeNode['type'] = 'PAGE',
): DocumentTreeNode {
  return { id, title: id, type, children } as unknown as DocumentTreeNode;
}

describe('moveCandidates', () => {
  const tree = [
    node('Projekte', [node('eXocortex', [node('Architektur')]), node('Moving', [node('Below')])]),
    node('Tabelle', [node('Zeile')], 'COLLECTION'),
  ];

  it('lists every page with its way down, never the page itself or what hangs under it', () => {
    const found = moveCandidates(tree, 'Moving', 'Unbenannt');
    expect(found.map((candidate) => [candidate.node.id, candidate.path])).toEqual([
      ['Projekte', ''],
      ['eXocortex', 'Projekte'],
      ['Architektur', 'Projekte › eXocortex'],
    ]);
  });

  it('leaves databases and their rows out, since a row is no place', () => {
    const ids = moveCandidates(tree, 'none', 'Unbenannt').map((candidate) => candidate.node.id);
    expect(ids).not.toContain('Tabelle');
    expect(ids).not.toContain('Zeile');
  });
});

describe('matchesQuery', () => {
  it('needs every word somewhere in the title or the path', () => {
    expect(matchesQuery('projekte arch', 'Architektur', 'Projekte › eXocortex')).toBe(true);
    expect(matchesQuery('projekte küche', 'Architektur', 'Projekte')).toBe(false);
    expect(matchesQuery('  ', 'anything')).toBe(true);
  });
});
