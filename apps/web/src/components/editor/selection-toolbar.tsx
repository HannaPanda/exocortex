'use client';

import { type ResolvedPos } from '@tiptap/pm/model';
import { type Editor, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import {
  BaselineIcon,
  BoldIcon,
  CodeIcon,
  ItalicIcon,
  LinkIcon,
  MessageSquarePlusIcon,
  MoreHorizontalIcon,
  SmileIcon,
  SparklesIcon,
  StrikethroughIcon,
  SubscriptIcon,
  SuperscriptIcon,
  UnderlineIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  BLOCK_ID_ATTRIBUTE,
  type BlockCatalogEntry,
  isCarryingBlock,
  isValidBlockId,
} from '@exocortex/editor';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  Toolbar,
  ToolbarButton,
  ToolbarSeparator,
} from '@exocortex/ui';

import { useAiSelection } from '@/components/ai/ai-selection';
import { useCommentAnchor } from '@/components/comments/comment-anchor';

import { selectedPassage } from './ai-selection-reporter';
import { BlockActionItems } from './block-actions';
import { ColorMenu } from './color-menu';
import { EmojiMenu } from './emoji-menu';
import { LinkMenu } from './link-menu';
import { currentBlockLabel, TurnIntoMenu, TurnIntoTriggerLabel } from './turn-into-menu';

interface SelectionToolbarProps {
  editor: Editor;
  catalog: readonly BlockCatalogEntry[];
  documentId: string;
  /** Passed through to `LinkMenu`, whose page search reads this workspace's tree. */
  workspaceId: string;
}

/** Marks with a keystroke; their key names are in `editor.selectionToolbar.shortcut`. */
type ShortcutMark = 'bold' | 'italic' | 'underline' | 'strike' | 'subscript';

interface MarkButton {
  /** Also the key of its name in `editor.selectionToolbar.mark`. */
  id: 'bold' | 'italic' | 'underline' | 'strike' | 'code' | 'superscript' | 'subscript';
  /**
   * Key of its keystroke in `editor.selectionToolbar.shortcut`, where the key
   * names are spelled per language (Strg, Ctrl). Absent where the editor has no
   * keystroke for it; see the code entry.
   */
  shortcut?: ShortcutMark;
  icon: React.ComponentType<{ className?: string }>;
  mark: string;
  toggle: (editor: Editor) => void;
}

/**
 * The inline marks, in the order Notion and every word processor puts them.
 * Keyboard shortcuts come from the Tiptap extensions; they are listed here only
 * so the `aria-label` names them.
 */
const MARK_BUTTONS: readonly MarkButton[] = [
  {
    id: 'bold',
    shortcut: 'bold',
    icon: BoldIcon,
    mark: 'bold',
    toggle: (editor) => editor.chain().focus().toggleBold().run(),
  },
  {
    id: 'italic',
    shortcut: 'italic',
    icon: ItalicIcon,
    mark: 'italic',
    toggle: (editor) => editor.chain().focus().toggleItalic().run(),
  },
  {
    id: 'underline',
    shortcut: 'underline',
    icon: UnderlineIcon,
    mark: 'underline',
    toggle: (editor) => editor.chain().focus().toggleUnderline().run(),
  },
  {
    id: 'strike',
    shortcut: 'strike',
    icon: StrikethroughIcon,
    mark: 'strike',
    toggle: (editor) => editor.chain().focus().toggleStrike().run(),
  },
  {
    id: 'code',
    // No shortcut: Strg+E belongs to quick capture (issue #81).
    icon: CodeIcon,
    mark: 'code',
    toggle: (editor) => editor.chain().focus().toggleCode().run(),
  },
  {
    id: 'superscript',
    // No shortcut: Strg+. belongs to the context panel (issue #81).
    icon: SuperscriptIcon,
    mark: 'superscript',
    toggle: (editor) => editor.chain().focus().toggleSuperscript().run(),
  },
  {
    id: 'subscript',
    shortcut: 'subscript',
    icon: SubscriptIcon,
    mark: 'subscript',
    toggle: (editor) => editor.chain().focus().toggleSubscript().run(),
  },
];

/**
 * The innermost addressable block a position sits in.
 *
 * Walked from the inside out rather than taken from `collectBlockIdsInRange`,
 * which returns ancestors first: a comment on a sentence inside a list belongs
 * to that list *item*, not to the whole list. `null` when nothing on the path
 * carries an identifier yet, which makes the comment a page-wide one.
 */
function innermostBlockId(position: ResolvedPos): string | null {
  for (let depth = position.depth; depth > 0; depth -= 1) {
    const id: unknown = position.node(depth).attrs[BLOCK_ID_ATTRIBUTE];
    if (isValidBlockId(id)) return id;
  }
  return null;
}

/**
 * Formatting bar that appears over a selection.
 *
 * This is the discoverable half of the editor: every mark the schema supports is
 * reachable here without knowing a shortcut. It deliberately does not appear for
 * an empty selection (nothing to format), inside a code block (no marks apply) or
 * while the document is read-only.
 */
export function SelectionToolbar({
  editor,
  catalog,
  documentId,
  workspaceId,
}: SelectionToolbarProps) {
  const t = useTranslations('editor.selectionToolbar');
  const { handOver } = useAiSelection();
  const { compose } = useCommentAnchor();

  /** Label plus keystroke, or the label alone where there is no keystroke. */
  const markButtonName = (button: MarkButton): string =>
    button.shortcut === undefined
      ? t(`mark.${button.id}`)
      : t('withShortcut', {
          label: t(`mark.${button.id}`),
          shortcut: t(`shortcut.${button.shortcut}`),
        });

  /**
   * Opens a comment thread on the selected passage.
   *
   * The anchor is the *first* block the selection touches, not the range: a
   * comment addresses a place, and a block identifier is the only address that
   * survives the sentence being rewritten (issue #18). The selected text
   * travels as the quote so the thread still reads sensibly once the block is
   * gone.
   */
  const commentOnSelection = (): void => {
    const { from, to, $from } = editor.state.selection;
    const text = editor.state.doc.textBetween(from, to, '\n', ' ').trim();
    compose({ documentId, blockId: innermostBlockId($from), quote: text });
  };

  /**
   * Hands the selected passage to the AI panel. It is not sent here: it becomes
   * a chip above the composer, and only the next submitted message carries it.
   */
  const sendSelectionToAi = (): void => {
    const passage = selectedPassage(editor, documentId);
    if (passage !== null) handOver(passage);
  };

  /*
   * `useEditor` does not re-render on every transaction in Tiptap 3, so the
   * pressed states are subscribed explicitly. One selector for the whole bar keeps
   * it to a single re-render per selection change instead of one per button.
   */
  const toolbarRef = React.useRef<HTMLDivElement>(null);
  const glideOptions = React.useMemo(
    () => ({
      placement: 'top' as const,
      offset: 8,
      onShow: () => toolbarRef.current?.removeAttribute('data-glide'),
      onHide: () => toolbarRef.current?.removeAttribute('data-glide'),
      onUpdate: () => {
        const element = toolbarRef.current;
        if (element === null || element.hasAttribute('data-glide')) return;
        // After the frame that painted the first position.
        requestAnimationFrame(() => {
          if (element.isConnected) element.setAttribute('data-glide', '');
        });
      },
    }),
    [],
  );

  const active = useEditorState({
    editor,
    selector: ({ editor: instance }) => ({
      blockLabel: currentBlockLabel(instance, catalog),
      link: instance.isActive('link'),
      marks: Object.fromEntries(
        MARK_BUTTONS.map((button) => [button.id, instance.isActive(button.mark)]),
      ),
    }),
  });

  return (
    <BubbleMenu
      ref={toolbarRef}
      editor={editor}
      options={glideOptions}
      // Glides to its new place while the selection grows or shrinks under
      // Shift + arrow (issue #299), but only once it has been placed: the
      // first position after showing is taken at once, or the bar would fly
      // in from wherever it last stood. Stillness drops the glide.
      // `z-50` is the floating stage every popover and menu stands on: the
      // bar floats over the margin, where the block handle (`z-index: 10`,
      // set by the drag-handle plugin) and the caret's line are drawn into
      // the same parent, and neither may show through it (issue #363).
      className="z-50 data-[glide]:transition-[left,top]"
      shouldShow={({ editor: instance, state, from, to }) => {
        if (!instance.isEditable) return false;
        if (from === to) return false;
        // A block being carried is selected too, but the toolbar would take its drop.
        if (isCarryingBlock(state)) return false;
        if (instance.isActive('codeBlock')) return false;
        // An image or a divider is a node selection, not a text run.
        return state.doc.textBetween(from, to, ' ').trim().length > 0;
      }}
    >
      <Toolbar aria-label={t('label')} data-testid="selection-toolbar">
        <TurnIntoMenu
          editor={editor}
          catalog={catalog}
          trigger={
            <ToolbarButton
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t('turnInto', { block: active.blockLabel })}
                  data-testid="turn-into-trigger"
                />
              }
            >
              <TurnIntoTriggerLabel label={active.blockLabel} />
            </ToolbarButton>
          }
        />

        <ToolbarSeparator />

        {MARK_BUTTONS.map((button) => (
          <ToolbarButton
            key={button.id}
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={markButtonName(button)}
                // The accessible name never shows on screen; a pointer user needs the
                // tooltip to learn which icon does what, and the shortcut with it.
                title={markButtonName(button)}
                aria-pressed={active.marks[button.id] === true}
                data-pressed={active.marks[button.id] === true ? '' : undefined}
                data-testid={`mark-${button.id}`}
                className="data-pressed:bg-accent-strong data-pressed:text-foreground"
                // Without this the button takes the focus on mousedown and ProseMirror
                // drops the selection, so the command runs against nothing.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => button.toggle(editor)}
              />
            }
          >
            <button.icon />
          </ToolbarButton>
        ))}

        <ToolbarSeparator />

        {/* These three open a popover or a menu, where the trigger owns the click. */}
        <LinkMenu
          editor={editor}
          workspaceId={workspaceId}
          trigger={
            <ToolbarButton
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('link')}
                  title={t('link')}
                  aria-pressed={active.link}
                  data-pressed={active.link ? '' : undefined}
                  data-testid="mark-link"
                  className="data-pressed:bg-accent-strong data-pressed:text-foreground"
                />
              }
            >
              <LinkIcon />
            </ToolbarButton>
          }
        />

        <ColorMenu
          editor={editor}
          trigger={
            <ToolbarButton
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('color')}
                  title={t('textColor')}
                  data-testid="color-trigger"
                />
              }
            >
              <BaselineIcon />
            </ToolbarButton>
          }
        />

        <EmojiMenu
          editor={editor}
          trigger={
            <ToolbarButton
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('emoji')}
                  title={t('emoji')}
                  data-testid="emoji-trigger"
                />
              }
            >
              <SmileIcon />
            </ToolbarButton>
          }
        />

        <ToolbarSeparator />

        <ToolbarButton
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('comment')}
              title={t('comment')}
              data-testid="selection-to-comment"
              // Same reason as the mark buttons: taking the focus on mousedown drops
              // the ProseMirror selection, and the quote would be empty.
              onMouseDown={(event) => event.preventDefault()}
              onClick={commentOnSelection}
            />
          }
        >
          <MessageSquarePlusIcon />
        </ToolbarButton>

        <ToolbarButton
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('sendToAi')}
              title={t('sendToAi')}
              data-testid="selection-to-ai"
              // Same reason as the mark buttons: focus on mousedown would drop the
              // ProseMirror selection, and there would be nothing left to hand over.
              onMouseDown={(event) => event.preventDefault()}
              onClick={sendSelectionToAi}
            />
          }
        >
          <SparklesIcon />
        </ToolbarButton>

        <ToolbarSeparator />

        {/* The block actions are also on the gutter handle, but that one only
            appears on hover; here they are always reachable, including by
            keyboard. */}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <ToolbarButton
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('blockActions')}
                    title={t('blockActions')}
                    data-testid="block-actions-trigger"
                  />
                }
              >
                <MoreHorizontalIcon />
              </ToolbarButton>
            }
          />
          <DropdownMenuContent align="end">
            <BlockActionItems editor={editor} catalog={catalog} target={null} />
          </DropdownMenuContent>
        </DropdownMenu>
      </Toolbar>
    </BubbleMenu>
  );
}
