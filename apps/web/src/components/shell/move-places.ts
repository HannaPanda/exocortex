import { type DocumentTreeNode, type DocumentType, type SearchResult } from '@exocortex/contracts';

/**
 * Where a page can go, worked out in the browser (issues #337 and #455). Pure,
 * so what the picker offers and in which order is tested without a screen.
 */

/** A page or database a page can move into, with the way down to it. */
export interface MovePlace {
  id: string;
  title: string;
  icon: DocumentTreeNode['icon'];
  iconColor: DocumentTreeNode['iconColor'];
  type: DocumentType;
  path: string;
  /** It is a row of the database its path ends in. */
  isRow: boolean;
}

export interface PlaceRules {
  /** The page being moved; it and everything under it are no places. */
  movingId: string;
  untitled: string;
  /** Whether a database is a place too: only a page can become its row. */
  databases: boolean;
}

/** `Rezepte` typed on one device and imported from another compare alike. */
function fold(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase('de').replace(/\s+/g, ' ').trim();
}

/** A case-insensitive match of every word against title and path. */
export function matchesQuery(query: string, ...texts: string[]): boolean {
  const haystack = fold(texts.join(' '));
  return fold(query)
    .split(' ')
    .every((word) => haystack.includes(word));
}

const JOIN = ' › ';

/**
 * Every place in a tree. A project is left out with all it holds, because its
 * children are files. A database's rows are pages, so what hangs under one is
 * a place; the tree carries only the rows that hold pages of their own
 * (issue #221), and `searchPlaces` finds the others.
 */
export function treePlaces(
  nodes: readonly DocumentTreeNode[],
  rules: PlaceRules,
  parent: { path: readonly string[]; type: DocumentType | null } = { path: [], type: null },
): MovePlace[] {
  const out: MovePlace[] = [];
  for (const node of nodes) {
    if (node.id === rules.movingId || node.type === 'PROJECT') continue;
    const title = node.title.trim() === '' ? rules.untitled : node.title;
    if (node.type === 'PAGE' || rules.databases) {
      out.push({
        id: node.id,
        title,
        icon: node.icon,
        iconColor: node.iconColor,
        type: node.type,
        path: parent.path.join(JOIN),
        isRow: parent.type === 'COLLECTION',
      });
    }
    out.push(
      ...treePlaces(node.children, rules, { path: [...parent.path, title], type: node.type }),
    );
  }
  return out;
}

/** The ids of every database in a tree, to tell a found row from a page. */
export function databaseIds(nodes: readonly DocumentTreeNode[]): Set<string> {
  const ids = new Set<string>();
  const walk = (list: readonly DocumentTreeNode[]): void => {
    for (const node of list) {
      if (node.type === 'COLLECTION') ids.add(node.id);
      walk(node.children);
    }
  };
  walk(nodes);
  return ids;
}

/**
 * The places only the search knows: rows without pages of their own. The
 * search also answers by meaning and by text, so a hit counts only when the
 * typed words stand in its title or path, as for every other place here.
 */
export function searchPlaces(
  results: readonly SearchResult[],
  query: string,
  rules: PlaceRules,
  known: { ids: ReadonlySet<string>; databases: ReadonlySet<string> },
): MovePlace[] {
  const out: MovePlace[] = [];
  for (const hit of results) {
    if (hit.type === 'PROJECT' || (hit.type === 'COLLECTION' && !rules.databases)) continue;
    if (known.ids.has(hit.documentId) || hit.documentId === rules.movingId) continue;
    if (hit.path.some((entry) => entry.id === rules.movingId)) continue;
    const title = hit.title.trim() === '' ? rules.untitled : hit.title;
    const path = hit.path.map((entry) => entry.title.trim() || rules.untitled).join(JOIN);
    if (!matchesQuery(query, title, path)) continue;
    out.push({
      id: hit.documentId,
      title,
      icon: hit.icon,
      iconColor: hit.iconColor,
      type: hit.type,
      path,
      isRow: known.databases.has(hit.path.at(-1)?.id ?? ''),
    });
  }
  return out;
}

/** 0 the title itself, 1 its beginning, 2 inside it, 3 only the path. */
function closeness(place: MovePlace, needle: string): number {
  const title = fold(place.title);
  if (title === needle) return 0;
  if (title.startsWith(needle)) return 1;
  return matchesQuery(needle, place.title) ? 2 : 3;
}

/**
 * The places a query names, the closest title first; within one closeness the
 * order of the tree stays. Without a query that is the tree's order.
 */
export function rankPlaces(places: readonly MovePlace[], query: string): MovePlace[] {
  const needle = fold(query);
  if (needle === '') return [...places];
  return places
    .filter((place) => matchesQuery(needle, place.title, place.path))
    .map((place) => ({ place, rank: closeness(place, needle) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ place }) => place);
}
