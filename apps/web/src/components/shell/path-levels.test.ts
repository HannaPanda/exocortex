import { describe, expect, it } from 'vitest';

import { type DocumentTreeNode } from '@exocortex/contracts';

import { pathLevels } from './path-levels';

function node(
  id: string,
  children: DocumentTreeNode[] = [],
  extra: Partial<DocumentTreeNode> = {},
): DocumentTreeNode {
  return { id, title: id, type: 'PAGE', children, ...extra } as unknown as DocumentTreeNode;
}

function detail(id: string, ancestors: string[]) {
  return {
    id,
    breadcrumb: ancestors.map((ancestor) => ({
      id: ancestor,
      title: ancestor,
      icon: null,
      iconColor: null,
    })),
  };
}

describe('pathLevels', () => {
  const tree = [
    node('Projekte', [node('eXocortex', [node('Architektur'), node('Betrieb')]), node('Haus')]),
    node('Rezepte'),
    node('Tabelle', [node('Zeile mit Unterseite', [node('Notiz')])], {
      type: 'COLLECTION',
      rowCount: 40,
    }),
  ];

  it('gives every step the pages beside it, top first, with the step marked', () => {
    const levels = pathLevels(detail('Architektur', ['Projekte', 'eXocortex']), tree);
    expect(
      levels.map((level) => [
        level?.parent?.id ?? null,
        level?.pages.map((page) => page.id),
        level?.currentId,
      ]),
    ).toEqual([
      [null, ['Projekte', 'Rezepte', 'Tabelle'], 'Projekte'],
      ['Projekte', ['eXocortex', 'Haus'], 'eXocortex'],
      ['eXocortex', ['Architektur', 'Betrieb'], 'Architektur'],
    ]);
  });

  it('names how many rows a database holds when the tree left some out', () => {
    const levels = pathLevels(detail('Zeile ohne Unterseite', ['Tabelle']), tree);
    expect(levels[1]?.rowCount).toBe(40);
    expect(levels[1]?.pages.map((page) => page.id)).toEqual(['Zeile mit Unterseite']);
    // An ordinary page has no rows to point at.
    expect(pathLevels(detail('Haus', ['Projekte']), tree)[1]?.rowCount).toBeNull();
  });

  it('leaves a level without a menu when the tree is missing or does not hold its page', () => {
    expect(pathLevels(detail('Architektur', ['Projekte']), undefined)).toEqual([null, null]);
    expect(pathLevels(detail('Fremd', ['Unbekannt']), tree)[1]).toBeNull();
  });
});
