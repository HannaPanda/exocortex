import { describe, expect, it } from 'vitest';

import { type DocumentTreeNode, type SearchResult } from '@exocortex/contracts';

import {
  databaseIds,
  matchesQuery,
  type PlaceRules,
  rankPlaces,
  searchPlaces,
  treePlaces,
} from './move-places';

function node(
  id: string,
  children: DocumentTreeNode[] = [],
  type: DocumentTreeNode['type'] = 'PAGE',
): DocumentTreeNode {
  return {
    id,
    title: id,
    type,
    icon: null,
    iconColor: null,
    children,
  } as unknown as DocumentTreeNode;
}

function hit(id: string, path: string[], type: SearchResult['type'] = 'PAGE'): SearchResult {
  return {
    documentId: id,
    title: id,
    type,
    icon: null,
    iconColor: null,
    path: path.map((title) => ({ id: title, title })),
  } as unknown as SearchResult;
}

const RULES: PlaceRules = { movingId: 'Moving', untitled: 'Unbenannt', databases: true };

const TREE = [
  node('Projekte', [node('eXocortex', [node('Architektur')]), node('Moving', [node('Below')])]),
  node('Tabelle', [node('Zeile', [node('Unterseite')])], 'COLLECTION'),
  node('Buch', [node('Kapitel')], 'PROJECT'),
];

describe('treePlaces', () => {
  it('lists pages, databases and what hangs under a row, each with its way down', () => {
    expect(treePlaces(TREE, RULES).map((place) => [place.id, place.path, place.isRow])).toEqual([
      ['Projekte', '', false],
      ['eXocortex', 'Projekte', false],
      ['Architektur', 'Projekte › eXocortex', false],
      ['Tabelle', '', false],
      ['Zeile', 'Tabelle', true],
      ['Unterseite', 'Tabelle › Zeile', false],
    ]);
  });

  it('offers no database to something that cannot become a row, its pages still', () => {
    const ids = treePlaces(TREE, { ...RULES, databases: false }).map((place) => place.id);
    expect(ids).not.toContain('Tabelle');
    expect(ids).toContain('Unterseite');
  });
});

describe('searchPlaces', () => {
  const known = {
    ids: new Set(treePlaces(TREE, RULES).map((place) => place.id)),
    databases: databaseIds(TREE),
  };

  it('adds the row the tree leaves out and names it one', () => {
    const found = searchPlaces([hit('Linsensuppe', ['Tabelle'])], 'linsen', RULES, known);
    expect(found).toMatchObject([{ id: 'Linsensuppe', path: 'Tabelle', isRow: true }]);
  });

  it('drops a hit by meaning, a known place, a project and the moving branch', () => {
    const hits = [
      hit('Eintopf', ['Tabelle']),
      hit('Architektur', ['Projekte', 'eXocortex']),
      hit('Architekturbuch', [], 'PROJECT'),
      hit('Moving', ['Projekte']),
      hit('Architektur alt', ['Projekte', 'Moving']),
    ];
    expect(searchPlaces(hits, 'architektur', RULES, known)).toEqual([]);
  });
});

describe('rankPlaces', () => {
  it('puts the title itself first, then its beginning, then inside it, then the path', () => {
    const places = treePlaces(
      [
        node('Rezepte', [node('Suppen')]),
        node('Alte Rezepte'),
        node('Rezepte 2025'),
        node('Ordner', [node('rezepte')]),
      ],
      RULES,
    );
    expect(rankPlaces(places, ' Rezepte ').map((place) => place.id)).toEqual([
      'Rezepte',
      'rezepte',
      'Rezepte 2025',
      'Alte Rezepte',
      'Suppen',
    ]);
  });
});

describe('matchesQuery', () => {
  it('needs every word somewhere in the title or the path', () => {
    expect(matchesQuery('projekte arch', 'Architektur', 'Projekte › eXocortex')).toBe(true);
    expect(matchesQuery('projekte küche', 'Architektur', 'Projekte')).toBe(false);
    expect(matchesQuery('  ', 'anything')).toBe(true);
  });

  it('finds an umlaut written as two characters', () => {
    expect(matchesQuery('küche', 'Küche'.normalize('NFD'))).toBe(true);
  });
});
