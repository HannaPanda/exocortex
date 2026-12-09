import { type DocumentDetail, type DocumentTreeNode } from '@exocortex/contracts';

/**
 * One level of the path above a page: what hangs beside the step on it
 * (issue #373).
 *
 * The answer comes out of the sidebar's tree (`rows: 'count'`), so opening the
 * menu costs no request. That tree leaves the rows of a database out unless
 * they have sub-pages of their own (ADR-011, issue #221), so a level under a
 * database lists what the tree holds and says how many rows it holds in all,
 * which the menu turns into a way to the table itself.
 */
export interface PathLevel {
  /** The page this level hangs under, `null` for the top of the workspace. */
  parent: DocumentTreeNode | null;
  /** The pages on this level, in the tree's order. */
  pages: readonly DocumentTreeNode[];
  /** The page of the path on this level: the open page or one of its ancestors. */
  currentId: string;
  /**
   * Set when `parent` is a database whose rows the tree left out: how many
   * rows it holds, those listed in `pages` included.
   */
  rowCount: number | null;
}

/** From this many pages on, a level is searched rather than scrolled. */
export const SEARCH_FROM = 12;

/**
 * The levels of the path, top first: the first is the workspace's top level,
 * the one after it the pages under the first step, and the last the level of
 * the open page itself. A level whose page above it the tree does not hold
 * (it has not loaded, or the page is not in it) is `null`, and its separator
 * stays a plain one.
 */
export function pathLevels(
  detail: Pick<DocumentDetail, 'id' | 'breadcrumb'>,
  tree: readonly DocumentTreeNode[] | undefined,
): (PathLevel | null)[] {
  const path = [...detail.breadcrumb.map((entry) => entry.id), detail.id];
  if (tree === undefined) return path.map(() => null);

  const byId = new Map<string, DocumentTreeNode>();
  const index = (nodes: readonly DocumentTreeNode[]): void => {
    for (const node of nodes) {
      byId.set(node.id, node);
      index(node.children);
    }
  };
  index(tree);

  return path.map((currentId, level) => {
    if (level === 0) return { parent: null, pages: tree, currentId, rowCount: null };
    const parent = byId.get(path[level - 1] ?? '');
    if (parent === undefined) return null;
    const rowCount =
      parent.rowCount !== undefined && parent.rowCount > parent.children.length
        ? parent.rowCount
        : null;
    return { parent, pages: parent.children, currentId, rowCount };
  });
}
