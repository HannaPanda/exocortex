import {
  ADDRESSABLE_BLOCK_TYPES,
  BLOCK_ID_ATTRIBUTE,
  createBlockId,
  isValidBlockId,
} from './block-id';
import { type ProseMirrorDocument, type ProseMirrorNode } from './contract';

/**
 * Copying one page's content into another page (issue #79, ADR-039).
 *
 * The one thing a copy may not keep is identity. Block ids are stable
 * addresses (ADR-003): comment anchors, the reference index and the source map
 * all resolve a block by its id, and two pages carrying the same id turn every
 * one of those into a question with two answers. So the structure is copied
 * and the addresses are new.
 *
 * What a copy *does* keep is every reference outwards -- links, mentions,
 * embedded databases. Those name something that exists once and is not being
 * copied, and rewriting them would be inventing content the template did not
 * contain. The files are the exception (issue #414): the ids collected here are
 * what the caller copies, and `renameAttachments` then points the page at its
 * own.
 */

const ADDRESSABLE = new Set<string>(ADDRESSABLE_BLOCK_TYPES);

/** How an attachment is referenced from a media node: by its download URL. */
const ATTACHMENT_URL_PATTERN = /\/api\/attachments\/([A-Za-z0-9_-]+)\/download/g;

export interface DocumentCopy {
  document: ProseMirrorDocument;
  /** Attachments the copy points at, in its blocks and in its links. */
  attachmentIds: string[];
  /** Databases the copy embeds. Both pages then show the same one. */
  embeddedDatabaseIds: string[];
}

export function copyDocumentForNewPage(source: ProseMirrorDocument): DocumentCopy {
  const attachmentIds = new Set<string>();
  const embeddedDatabaseIds = new Set<string>();

  const collect = (attrs: Record<string, unknown>): void => {
    for (const value of Object.values(attrs)) {
      if (typeof value !== 'string') continue;
      for (const match of value.matchAll(ATTACHMENT_URL_PATTERN)) {
        const id = match[1];
        if (id !== undefined) attachmentIds.add(id);
      }
    }
  };

  const copyNode = (node: ProseMirrorNode): ProseMirrorNode => {
    for (const mark of node.marks ?? []) collect(mark.attrs ?? {});
    const attrs = node.attrs === undefined ? undefined : { ...node.attrs };

    if (attrs !== undefined) {
      if (ADDRESSABLE.has(node.type)) attrs[BLOCK_ID_ATTRIBUTE] = createBlockId();
      if (node.type === 'databaseEmbed' && typeof attrs.documentId === 'string') {
        if (attrs.documentId.length > 0) embeddedDatabaseIds.add(attrs.documentId);
      }
      collect(attrs);
    } else if (ADDRESSABLE.has(node.type)) {
      // A block that arrived without attributes still needs an address.
      return {
        ...node,
        attrs: { [BLOCK_ID_ATTRIBUTE]: createBlockId() },
        ...(node.content === undefined ? {} : { content: node.content.map(copyNode) }),
      };
    }

    return {
      ...node,
      ...(attrs === undefined ? {} : { attrs }),
      ...(node.marks === undefined ? {} : { marks: node.marks.map((mark) => ({ ...mark })) }),
      ...(node.content === undefined ? {} : { content: node.content.map(copyNode) }),
    };
  };

  const copied = copyNode(source) as ProseMirrorDocument;
  return {
    document: copied,
    attachmentIds: [...attachmentIds],
    embeddedDatabaseIds: [...embeddedDatabaseIds],
  };
}

/**
 * The page with every attachment named in `ids` replaced by its counterpart,
 * wherever its address stands: a picture, a file block, a link. Everything
 * else, block ids included, stays as it is.
 */
export function renameAttachments(
  document: ProseMirrorDocument,
  ids: ReadonlyMap<string, string>,
): ProseMirrorDocument {
  if (ids.size === 0) return document;
  const attrsOf = (attrs: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(attrs).map(([name, value]) => [
        name,
        typeof value === 'string' ? renameAttachmentsInText(value, ids) : value,
      ]),
    );
  const rename = (node: ProseMirrorNode): ProseMirrorNode => ({
    ...node,
    ...(node.attrs === undefined ? {} : { attrs: attrsOf(node.attrs) }),
    ...(node.marks === undefined
      ? {}
      : {
          marks: node.marks.map((mark) =>
            mark.attrs === undefined ? mark : { ...mark, attrs: attrsOf(mark.attrs) },
          ),
        }),
    ...(node.content === undefined ? {} : { content: node.content.map(rename) }),
  });
  return rename(document) as ProseMirrorDocument;
}

/** The same on one string that may hold attachment addresses. */
export function renameAttachmentsInText(text: string, ids: ReadonlyMap<string, string>): string {
  return text.replace(ATTACHMENT_URL_PATTERN, (address, id: string) => {
    const renamed = ids.get(id);
    return renamed === undefined ? address : address.replace(id, renamed);
  });
}

/**
 * For each attachment a page shows, the block that shows it (issue #280).
 *
 * The search projection carries an attachment's text behind the page's own
 * (issue #101), and a word found in a PDF is best located at the PDF block on
 * the page rather than nowhere. The innermost addressable block wins, and the
 * first one when a file is shown twice. A file that no block shows is simply
 * absent: the hit then names the attachment and no block, never a wrong one.
 */
export function blocksShowingAttachments(document: ProseMirrorDocument): Map<string, string> {
  const shown = new Map<string, string>();
  const walk = (node: ProseMirrorNode, nearest: string | null): void => {
    const own: unknown = node.attrs?.[BLOCK_ID_ATTRIBUTE];
    const blockId = isValidBlockId(own) ? own : nearest;
    for (const value of Object.values(node.attrs ?? {})) {
      if (typeof value !== 'string' || blockId === null) continue;
      for (const match of value.matchAll(ATTACHMENT_URL_PATTERN)) {
        const id = match[1];
        if (id !== undefined && !shown.has(id)) shown.set(id, blockId);
      }
    }
    for (const child of node.content ?? []) walk(child, blockId);
  };
  walk(document, null);
  return shown;
}
