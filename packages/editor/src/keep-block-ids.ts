import { BLOCK_ID_ATTRIBUTE, createBlockId, isValidBlockId } from './block-id';
import { type ProseMirrorDocument, type ProseMirrorNode } from './contract';

/**
 * Identifiers across a rewrite through Markdown (issue #452).
 *
 * Markdown carries no block identifiers, so blocks read back from it all get
 * new ones. A text patch rewrites the top-level block its text stands in, and
 * for a list that is every item: links, transclusions and comments pointing at
 * an item nobody changed lost their target. These functions give the rewritten
 * blocks the identifiers of the blocks they are.
 */

/**
 * What a block says, as a string: no identifiers, and neither the order of its
 * attributes nor an absent one spelled as `null`, which differ between a page
 * read from its Yjs state and the same page read from Markdown.
 */
function signatureOf(node: ProseMirrorNode): string {
  return JSON.stringify(node, (key, value: unknown) => {
    if (key === BLOCK_ID_ATTRIBUTE || value === null) return undefined;
    if (typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
  });
}

function withId(node: ProseMirrorNode, id: string): ProseMirrorNode {
  return { ...node, attrs: { ...node.attrs, [BLOCK_ID_ATTRIBUTE]: id } };
}

/** Whether two blocks are the same one, given that they stand in the same place. */
function adopt(before: ProseMirrorNode, after: ProseMirrorNode): ProseMirrorNode {
  const id: unknown = before.attrs?.[BLOCK_ID_ATTRIBUTE];
  const node = isValidBlockId(id) ? withId(after, id) : after;
  if (after.content === undefined) return node;
  return { ...node, content: keepBlockIds(before.content ?? [], after.content) };
}

/**
 * `after` with the identifiers of the blocks in `before` it still consists of.
 *
 * An unchanged block is recognized by what it says, in order, so blocks added
 * or removed beside it do not shift its identifier onto a neighbour. What is
 * left between two unchanged blocks is matched by position and type: that is
 * the block whose text was replaced. Every identifier is used at most once,
 * and a block without a counterpart keeps the new one it was read with.
 */
export function keepBlockIds(
  before: readonly ProseMirrorNode[],
  after: readonly ProseMirrorNode[],
): ProseMirrorNode[] {
  const was = before.map(signatureOf);
  const now = after.map(signatureOf);
  const kept: ProseMirrorNode[] = [];

  /** Pairs two stretches in which nothing matched exactly. */
  const pairByPosition = (from: number, to: number, start: number, end: number): void => {
    for (let index = start; index < end; index += 1) {
      const node = after[index] as ProseMirrorNode;
      const at = from + index - start;
      const old = at < to ? before[at] : undefined;
      kept.push(old !== undefined && old.type === node.type ? adopt(old, node) : node);
    }
  };

  // From both ends first: a patch changes one place, and the usual list is
  // matched completely without searching it.
  let head = 0;
  while (head < was.length && head < now.length && was[head] === now[head]) head += 1;
  let tail = 0;
  while (
    tail < was.length - head &&
    tail < now.length - head &&
    was[was.length - 1 - tail] === now[now.length - 1 - tail]
  ) {
    tail += 1;
  }

  pairByPosition(0, head, 0, head);
  let oldAt = head;
  let newAt = head;
  const oldEnd = was.length - tail;
  const newEnd = now.length - tail;
  for (let index = head; index < newEnd; index += 1) {
    const found = was.indexOf(now[index] as string, oldAt);
    if (found === -1 || found >= oldEnd) continue;
    pairByPosition(oldAt, found, newAt, index);
    pairByPosition(found, found + 1, index, index + 1);
    oldAt = found + 1;
    newAt = index + 1;
  }
  pairByPosition(oldAt, oldEnd, newAt, newEnd);
  pairByPosition(oldEnd, was.length, newEnd, now.length);
  return kept;
}

/**
 * The document with a new identifier wherever one is already `taken`.
 *
 * Identifiers are kept against the stored page and applied to the living one
 * too, where somebody may have moved one of these blocks elsewhere meanwhile.
 */
export function withoutTakenBlockIds(
  document: ProseMirrorDocument,
  taken: ReadonlySet<string>,
): ProseMirrorDocument {
  const visit = (node: ProseMirrorNode): ProseMirrorNode => {
    const id: unknown = node.attrs?.[BLOCK_ID_ATTRIBUTE];
    const own = typeof id === 'string' && taken.has(id) ? withId(node, createBlockId()) : node;
    return own.content === undefined ? own : { ...own, content: own.content.map(visit) };
  };
  return { ...document, content: (document.content ?? []).map(visit) };
}
