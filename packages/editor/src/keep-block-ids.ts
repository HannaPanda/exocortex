import { BLOCK_ID_ATTRIBUTE, createBlockId, isValidBlockId } from './block-id';
import { type ProseMirrorDocument, type ProseMirrorNode } from './contract';
import { blockIdOf, blockPlainText } from './document-diff';
import { getExocortexSchema } from './schema';

/**
 * Identifiers across a rewrite through Markdown (issue #452).
 *
 * Markdown carries no block identifiers, so blocks read back from it all get
 * new ones. A text patch rewrites the top-level block its text stands in, and
 * for a list that is every item: links, transclusions and comments pointing at
 * an item nobody changed lost their target. These functions give the rewritten
 * blocks the identifiers of the blocks they are.
 *
 * Where that cannot be told, a block keeps its new identifier. A comment that
 * lost its block says so; one attached to the wrong block does not.
 */

/**
 * What a block says, as a string: no identifiers, and neither the order of its
 * attributes nor an absent one spelled as `null`. Taken from a node that went
 * through the schema, because a page read from its Yjs state carries defaults
 * (a heading's `collapsed`, a link's `rel`) that the Markdown parser leaves out.
 */
function signatureOf(node: ProseMirrorNode): string {
  return JSON.stringify(getExocortexSchema().nodeFromJSON(node).toJSON(), (key, value: unknown) => {
    if (key === BLOCK_ID_ATTRIBUTE || value === null) return undefined;
    if (typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
  });
}

/** Type and words alone, for a block whose attributes Markdown cannot carry. */
function wordingOf(node: ProseMirrorNode): string | null {
  const text = blockPlainText(node).trim();
  return text.length === 0 ? null : `${node.type}:${text}`;
}

function withId(node: ProseMirrorNode, id: string): ProseMirrorNode {
  return { ...node, attrs: { ...node.attrs, [BLOCK_ID_ATTRIBUTE]: id } };
}

/**
 * For every block of `after`, the index of the block in `before` it still is.
 *
 * In four steps, each only for what the one before left over: the unchanged
 * blocks at both ends; unchanged blocks anywhere, so a reordered list keeps
 * its identifiers; blocks with the same words; and last, between two matched
 * neighbours, the blocks that were reworded. That last step goes by position,
 * so it is only taken when as many blocks stand there as before.
 */
function matchBlocks(
  before: readonly ProseMirrorNode[],
  after: readonly ProseMirrorNode[],
): (number | null)[] {
  const matches: (number | null)[] = after.map(() => null);
  const taken = new Set<number>();
  const match = (index: number, old: number): void => {
    matches[index] = old;
    taken.add(old);
  };

  const matchByKey = (was: readonly (string | null)[], now: readonly (string | null)[]): void => {
    const free = new Map<string, number[]>();
    was.forEach((key, old) => {
      if (key === null || taken.has(old)) return;
      free.set(key, [...(free.get(key) ?? []), old]);
    });
    now.forEach((key, index) => {
      if (key === null || matches[index] !== null) return;
      const old = free.get(key)?.shift();
      if (old !== undefined) match(index, old);
    });
  };

  const was = before.map(signatureOf);
  const now = after.map(signatureOf);
  const shorter = Math.min(was.length, now.length);
  let head = 0;
  while (head < shorter && was[head] === now[head]) {
    match(head, head);
    head += 1;
  }
  for (let tail = 1; tail <= shorter - head; tail += 1) {
    if (was[was.length - tail] !== now[now.length - tail]) break;
    match(now.length - tail, was.length - tail);
  }
  matchByKey(was, now);
  matchByKey(before.map(wordingOf), after.map(wordingOf));

  for (let start = 0; start < after.length; start += 1) {
    if (matches[start] !== null) continue;
    let end = start;
    while (end < after.length && matches[end] === null) end += 1;
    const from = start === 0 ? 0 : (matches[start - 1] as number) + 1;
    const to = end === after.length ? before.length : (matches[end] as number);
    if (to - from === end - start) {
      for (let offset = 0; offset < end - start; offset += 1) {
        const old = from + offset;
        if (!taken.has(old) && before[old]?.type === after[start + offset]?.type) {
          match(start + offset, old);
        }
      }
    }
    start = end;
  }
  return matches;
}

/**
 * The matches without the blocks that changed places, keeping as many as
 * possible: the longest run of matches that stands in the old order.
 */
function inOldOrder(matches: readonly (number | null)[]): (number | null)[] {
  const best: { length: number; previous: number }[] = [];
  let last = -1;
  matches.forEach((old, index) => {
    best.push({ length: old === null ? 0 : 1, previous: -1 });
    if (old === null) return;
    const own = best[index] as { length: number; previous: number };
    for (let earlier = 0; earlier < index; earlier += 1) {
      const at = matches[earlier] ?? null;
      const length = best[earlier]?.length ?? 0;
      if (at === null || at >= old || length < own.length) continue;
      own.length = length + 1;
      own.previous = earlier;
    }
    if (last === -1 || own.length > (best[last]?.length ?? 0)) last = index;
  });
  const kept: (number | null)[] = matches.map(() => null);
  for (let index = last; index !== -1; index = best[index]?.previous ?? -1) {
    kept[index] = matches[index] ?? null;
  }
  return kept;
}

/** The identifiers the author wrote into the Markdown themselves, as `^id`. */
function writtenIds(document: ProseMirrorDocument, markdown: string): Set<string> {
  const named = new Set([...markdown.matchAll(/\^([a-z0-9]{8,32})/g)].map((found) => found[1]));
  const ids = new Set<string>();
  const visit = (node: ProseMirrorNode): void => {
    const id = blockIdOf(node);
    if (id !== null && named.has(id)) ids.add(id);
    for (const child of node.content ?? []) visit(child);
  };
  for (const node of document.content ?? []) visit(node);
  return ids;
}

/**
 * `document`, read back from `markdown`, with the identifiers of the blocks in
 * `before` it still consists of. Each one is used at most once, and one the
 * author wrote into the Markdown always wins.
 *
 * A top-level block that changed places gets a new one. The journal records a
 * write by those blocks and not by their order (ADR-094), so under its old
 * identifier the move would be invisible, and an AI run that only reordered
 * paragraphs could not be taken back.
 */
export function keepBlockIds(
  before: readonly ProseMirrorNode[],
  document: ProseMirrorDocument,
  markdown: string,
): ProseMirrorDocument {
  const written = writtenIds(document, markdown);
  const keep = (
    old: readonly ProseMirrorNode[],
    nodes: readonly ProseMirrorNode[],
  ): ProseMirrorNode[] => {
    const found = matchBlocks(old, nodes);
    const matches = old === before ? inOldOrder(found) : found;
    return nodes.map((node, index) => {
      const at = matches[index] ?? null;
      if (at === null) return node;
      const was = old[at] as ProseMirrorNode;
      const id: unknown = was.attrs?.[BLOCK_ID_ATTRIBUTE];
      const own = blockIdOf(node);
      const keepsOwn = !isValidBlockId(id) || written.has(id) || (own !== null && written.has(own));
      const named = keepsOwn ? node : withId(node, id);
      return named.content === undefined
        ? named
        : { ...named, content: keep(was.content ?? [], named.content) };
    });
  };
  return { ...document, content: keep(before, document.content ?? []) };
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
