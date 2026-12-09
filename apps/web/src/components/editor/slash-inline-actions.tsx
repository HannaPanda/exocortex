'use client';

import { type Editor } from '@tiptap/react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  BLOCK_ID_ATTRIBUTE,
  type BlockCatalogEntry,
  type BlockIconName,
  isValidBlockId,
} from '@exocortex/editor';

import { useOptionalCommentAnchor } from '@/components/comments/comment-anchor';

import { ColorMenu } from './color-menu';
import { EmojiMenu } from './emoji-menu';
import { LinkMenu } from './link-menu';

/** The entries, in the selection toolbar's order; each names its words in `editor.slashInline`. */
const INLINE_ACTION_IDS = [
  'bold',
  'italic',
  'underline',
  'strike',
  'code',
  'superscript',
  'subscript',
  'link',
  'color',
  'emoji',
  'comment',
] as const;

type InlineActionId = (typeof INLINE_ACTION_IDS)[number];

const ICONS: Readonly<Record<InlineActionId, BlockIconName>> = {
  bold: 'Bold',
  italic: 'Italic',
  underline: 'Underline',
  strike: 'Strikethrough',
  code: 'Code',
  superscript: 'Superscript',
  subscript: 'Subscript',
  link: 'Link',
  color: 'Baseline',
  emoji: 'Smile',
  comment: 'MessageSquarePlus',
};

/**
 * A mark switched on at the caret is a stored mark: it applies to what is
 * typed next, and the first move of the caret drops it, the way every word
 * processor's bold button behaves with nothing selected.
 */
const MARKS: Readonly<Partial<Record<InlineActionId, (editor: Editor) => boolean>>> = {
  bold: (editor) => editor.chain().focus().toggleBold().run(),
  italic: (editor) => editor.chain().focus().toggleItalic().run(),
  underline: (editor) => editor.chain().focus().toggleUnderline().run(),
  strike: (editor) => editor.chain().focus().toggleStrike().run(),
  code: (editor) => editor.chain().focus().toggleCode().run(),
  superscript: (editor) => editor.chain().focus().toggleSuperscript().run(),
  subscript: (editor) => editor.chain().focus().toggleSubscript().run(),
};

/** The innermost block with an identifier around the caret, and its text. */
function caretBlock(editor: Editor): { blockId: string | null; text: string } {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    const id: unknown = node.attrs[BLOCK_ID_ATTRIBUTE];
    if (isValidBlockId(id)) return { blockId: id, text: node.textContent.trim() };
  }
  return { blockId: null, text: '' };
}

/**
 * The selection toolbar's functions that make sense with nothing marked, as
 * slash menu entries (issue #382).
 *
 * The toolbar only appears over a selection; `/` is already the way in at the
 * caret, so that is where they go rather than into a second way of opening the
 * toolbar. Left out, with the reason: "In anderen Block umwandeln" (the block
 * entries above are exactly that), "An KI schicken" (it hands over a passage,
 * and with nothing marked there is none; the chat knows the open page anyway)
 * and the block actions (on the handle, and moving and deleting have keys).
 *
 * The link, colour and emoji entries open the toolbar's own menus, standing at
 * the caret instead of at a button; `element` renders them once beside the
 * editor. The answer is the whole slash menu, blocks first. The entries share the
 * catalog's shape so the slash menu filters and groups them like blocks, but
 * they never enter the catalog: the turn-into and
 * block menus have no use for a mark.
 */
export function useSlashInlineActions({
  editor,
  workspaceId,
  documentId,
  catalog,
}: {
  editor: Editor;
  workspaceId: string;
  documentId: string;
  /** The blocks, which come first in the menu. */
  catalog: readonly BlockCatalogEntry[];
}): { items: readonly BlockCatalogEntry[]; element: React.ReactNode } {
  const t = useTranslations('editor.slashInline');
  const comments = useOptionalCommentAnchor();
  const compose = comments?.compose;
  const [linkRequest, setLinkRequest] = React.useState(0);
  const [colorRequest, setColorRequest] = React.useState(0);
  const [emojiRequest, setEmojiRequest] = React.useState(0);

  const items = React.useMemo((): BlockCatalogEntry[] => {
    const run = (id: InlineActionId) => (instance: Editor) => {
      const mark = MARKS[id];
      if (mark !== undefined) return mark(instance);
      switch (id) {
        case 'link':
          setLinkRequest((count) => count + 1);
          return true;
        case 'color':
          setColorRequest((count) => count + 1);
          return true;
        case 'emoji':
          setEmojiRequest((count) => count + 1);
          return true;
        case 'comment': {
          if (compose === undefined) return false;
          const { blockId, text } = caretBlock(instance);
          compose({ documentId, blockId, quote: text });
          return true;
        }
        default:
          return false;
      }
    };
    const inline = INLINE_ACTION_IDS.filter((id) => id !== 'comment' || compose !== undefined).map(
      (id): BlockCatalogEntry => ({
        id: `inline-${id}`,
        label: t(`${id}.label`),
        description: t(`${id}.description`),
        keywords: t(`${id}.keywords`).toLowerCase().split(/\s+/).filter(Boolean),
        group: 'inline',
        icon: ICONS[id],
        prompt: 'none',
        turnInto: false,
        run: run(id),
      }),
    );
    return [...catalog, ...inline];
  }, [catalog, compose, documentId, t]);

  const element = (
    <>
      <LinkMenu editor={editor} workspaceId={workspaceId} openRequest={linkRequest} />
      <ColorMenu editor={editor} openRequest={colorRequest} />
      <EmojiMenu editor={editor} openRequest={emojiRequest} />
    </>
  );

  return { items, element };
}
