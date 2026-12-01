'use client';

import { type Editor } from '@tiptap/core';
import { type Node as ProseMirrorNode } from '@tiptap/pm/model';
import * as React from 'react';

import { parseMarkdown } from '@exocortex/editor';

import { type PageInsertTarget, usePageInsertTargets } from '@/components/ai/page-insert';

/** A range in the document: equal ends insert, different ends replace. */
export interface InsertRange {
  from: number;
  to: number;
}

function isEmptyParagraph(node: ProseMirrorNode | null | undefined): boolean {
  return node?.type.name === 'paragraph' && node.childCount === 0;
}

/**
 * Where an answer goes in `doc` (issue #308).
 *
 * At the cursor means beside the top-level block the cursor stands in, never
 * inside it: an answer is paragraphs, lists and headings, and splitting a
 * sentence or a list in two to make room would change what was there. An
 * empty line the cursor stands on is taken over, the way typing there would.
 * Without a cursor the answer goes to the end, again taking over an empty
 * last line instead of leaving it above the answer.
 */
export function answerInsertRange(doc: ProseMirrorNode, cursor: number | null): InsertRange {
  if (cursor !== null) {
    const $pos = doc.resolve(Math.min(Math.max(cursor, 0), doc.content.size));
    if ($pos.depth === 0) return { from: $pos.pos, to: $pos.pos };
    const block = $pos.node(1);
    const from = $pos.before(1);
    const to = $pos.after(1);
    return isEmptyParagraph(block) ? { from, to } : { from: to, to };
  }
  const end = doc.content.size;
  const last = doc.lastChild;
  if (isEmptyParagraph(last) && last !== null) return { from: end - last.nodeSize, to: end };
  return { from: end, to: end };
}

/**
 * Places `markdown` into `editor` as page content and reports whether there
 * was anything to place.
 *
 * The Markdown goes through the editor's own parser into nodes of the
 * canonical schema with fresh block ids, so it is formatted content and not
 * text with asterisks in it (ADR-007: Markdown is the way in, never the
 * state). It is one editor transaction, which the collaboration extension
 * turns into one Yjs update of this session, so the undo manager takes it back
 * like any other edit. The selection lands after it and the view scrolls
 * there; the focus stays where the reader is, in the chat.
 */
export function insertMarkdownIntoEditor(
  editor: Editor,
  markdown: string,
  options: { atCursor: boolean },
): boolean {
  // An empty source still parses to the one empty paragraph a document needs.
  if (markdown.trim().length === 0) return false;
  const nodes = parseMarkdown(markdown).document.content ?? [];
  if (nodes.length === 0) return false;
  const range = answerInsertRange(
    editor.state.doc,
    options.atCursor ? editor.state.selection.to : null,
  );
  return editor
    .chain()
    .insertContentAt(range, nodes, { updateSelection: true })
    .scrollIntoView()
    .run();
}

/**
 * Offers this editor to the chat as the place an answer can go (issue #308).
 *
 * Renders nothing. It registers on read-only pages too, as not editable, so
 * the chat can say why its button does nothing there instead of hiding it.
 * The cursor only counts once the reader has been in the text: a page just
 * opened has its selection at the very top, which is where nobody asked for
 * anything.
 */
export function AnswerInsertTarget({
  editor,
  documentId,
  editable,
}: {
  editor: Editor;
  documentId: string;
  editable: boolean;
}) {
  const register = usePageInsertTargets()?.register;
  const touched = React.useRef(false);

  React.useEffect(() => {
    const mark = (): void => {
      touched.current = true;
    };
    editor.on('focus', mark);
    return () => {
      editor.off('focus', mark);
    };
  }, [editor]);

  React.useEffect(() => {
    if (register === undefined) return undefined;
    const target: PageInsertTarget = {
      documentId,
      editable,
      insert: (markdown) =>
        !editor.isDestroyed &&
        editor.isEditable &&
        insertMarkdownIntoEditor(editor, markdown, { atCursor: touched.current }),
    };
    return register(target);
  }, [register, editor, documentId, editable]);

  return null;
}
