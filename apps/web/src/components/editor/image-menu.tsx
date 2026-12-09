'use client';

import { type EditorState, NodeSelection } from '@tiptap/pm/state';
import { type Editor, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { CropIcon, SquareIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  IMAGE_ALT_MAX_LENGTH,
  IMAGE_CAPTION_MAX_LENGTH,
  IMAGE_SIZES,
  type ImageAppearanceChange,
  type ImageSize,
  isCarryingBlock,
  resolveImageAppearance,
  updateImageAt,
} from '@exocortex/editor';
import {
  Button,
  Input,
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
  ToolbarInput,
  ToolbarSeparator,
} from '@exocortex/ui';

import { useMountedView } from './code-block-toolbar';
import { attachmentIdOfImage, useOpenImageEdit } from './image-edit-dialog';

/** The four sizes offered, "Original" last: it is what a picture has until one is chosen. */
const SIZE_CHOICES: readonly (ImageSize | 'original')[] = [...IMAGE_SIZES, 'original'];

/** The picture the selection stands on, as a node selection, or `null`. */
function selectedImage(state: EditorState): number | null {
  const { selection } = state;
  return selection instanceof NodeSelection && selection.node.type.name === 'image'
    ? selection.from
    : null;
}

/**
 * The menu at a selected picture (issue #291): its size, a frame, a caption
 * and its text alternative (#368), the way the bar over selected text offers
 * the marks.
 *
 * It shows while a picture is selected, which a click on it does, or the
 * arrow keys when they reach it. From the keyboard, `Tab` on a selected
 * picture goes into the menu, the arrow keys move through it, and `Escape`
 * goes back to the picture. Every change is an ordinary edit of the image's
 * attributes, so it reaches everybody on the page and `Strg + Z` takes it
 * back; the caption is written while it is typed.
 */
export function ImageMenu({ editor }: { editor: Editor }) {
  const t = useTranslations('editor.image');
  const view = useMountedView(editor);
  const toolbarRef = React.useRef<HTMLDivElement>(null);
  const captionRef = React.useRef<HTMLInputElement>(null);
  const altRef = React.useRef<HTMLInputElement>(null);
  const altHintId = React.useId();
  const openEdit = useOpenImageEdit();

  const current = useEditorState({
    editor,
    selector: ({ editor: instance }) => {
      const pos = selectedImage(instance.state);
      if (pos === null) return null;
      const node = instance.state.doc.nodeAt(pos);
      return {
        pos,
        editable: attachmentIdOfImage(node?.attrs.src) !== null,
        alt: typeof node?.attrs.alt === 'string' ? node.attrs.alt : '',
        ...resolveImageAppearance(node?.attrs),
      };
    },
  });

  /**
   * The caption and the text alternative as they are being typed. The stored
   * ones are trimmed, so a field bound to them would swallow the space
   * between two words while they are typed. Taken from the picture whenever
   * another one is selected, or a colleague changes it while this field is
   * not being typed in.
   */
  const [draft, setDraft] = React.useState('');
  const [altDraft, setAltDraft] = React.useState('');
  const storedCaption = current?.caption ?? '';
  const storedAlt = current?.alt ?? '';
  const pos = current?.pos ?? null;
  React.useEffect(() => {
    if (window.document.activeElement !== captionRef.current) setDraft(storedCaption);
  }, [pos, storedCaption]);
  React.useEffect(() => {
    if (window.document.activeElement !== altRef.current) setAltDraft(storedAlt);
  }, [pos, storedAlt]);

  // `Tab` on a selected picture goes into its menu. Registered after
  // ProseMirror's own handler, so anything that already took the key wins.
  React.useEffect(() => {
    if (view === null) return undefined;
    const tab = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      if (event.defaultPrevented || !editor.isEditable) return;
      if (selectedImage(editor.state) === null) return;
      const first = toolbarRef.current?.querySelector<HTMLElement>('button');
      if (first === undefined || first === null) return;
      event.preventDefault();
      first.focus();
    };
    view.dom.addEventListener('keydown', tab);
    return () => view.dom.removeEventListener('keydown', tab);
  }, [view, editor]);

  const change = (next: ImageAppearanceChange): void => {
    const at = selectedImage(editor.state);
    if (at === null) return;
    const { tr } = editor.state;
    if (updateImageAt(tr, at, next)) editor.view.dispatch(tr);
  };

  const backToPicture = (): void => {
    editor.commands.focus();
  };

  return (
    <BubbleMenu
      editor={editor}
      pluginKey="imageMenu"
      // Over the block handle and the caret's line, like the selection toolbar (#363).
      className="z-50"
      options={{ placement: 'top', offset: 8 }}
      shouldShow={({ editor: instance, state }) =>
        instance.isEditable && !isCarryingBlock(state) && selectedImage(state) !== null
      }
    >
      {/* The wrapper holds the ref: `Toolbar` keeps its own for re-registering
          its items once it is in the document. */}
      <div ref={toolbarRef}>
        <Toolbar
          aria-label={t('label')}
          // On a phone the field goes onto a second line instead of past the edge.
          className="max-w-[calc(100vw-2rem)] flex-wrap"
          data-testid="image-menu"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            backToPicture();
          }}
        >
          <ToolbarGroup aria-label={t('size')}>
            {SIZE_CHOICES.map((choice) => {
              const pressed = (current?.size ?? 'original') === choice;
              return (
                <ToolbarButton
                  key={choice}
                  render={
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-pressed={pressed}
                      data-pressed={pressed ? '' : undefined}
                      data-testid={`image-size-${choice}`}
                      className="data-pressed:bg-accent-strong data-pressed:text-foreground"
                      // Keeps the picture selected; see `selection-toolbar.tsx`.
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => change({ size: choice === 'original' ? null : choice })}
                    />
                  }
                >
                  {t(`sizes.${choice}`)}
                </ToolbarButton>
              );
            })}
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarButton
            render={
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={current?.border === true}
                data-pressed={current?.border === true ? '' : undefined}
                data-testid="image-border"
                className="data-pressed:bg-accent-strong data-pressed:text-foreground"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => change({ border: current?.border !== true })}
              />
            }
          >
            <SquareIcon /> {t('border')}
          </ToolbarButton>

          {/* Crop and turn (issue #311): only a picture stored here, because the
              edit is a new attachment beside the original. */}
          {openEdit !== null && current?.editable === true ? (
            <>
              <ToolbarSeparator />
              <ToolbarButton
                render={
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid="image-edit"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      const at = selectedImage(editor.state);
                      if (at !== null) openEdit(at);
                    }}
                  />
                }
              >
                <CropIcon /> {t('edit.open')}
              </ToolbarButton>
            </>
          ) : null}

          <ToolbarSeparator />

          <ToolbarInput
            render={
              <Input
                ref={captionRef}
                aria-label={t('caption')}
                placeholder={t('captionPlaceholder')}
                maxLength={IMAGE_CAPTION_MAX_LENGTH}
                data-testid="image-caption-input"
                className="h-7 w-52"
              />
            }
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              change({ caption: event.target.value });
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              backToPicture();
            }}
          />

          {/* What a screen reader says instead of the picture (#368). Empty is
              a decision too: the picture only decorates and is passed over. */}
          <ToolbarInput
            render={
              <Input
                ref={altRef}
                aria-label={t('alt')}
                aria-describedby={altHintId}
                placeholder={t('altPlaceholder')}
                maxLength={IMAGE_ALT_MAX_LENGTH}
                data-testid="image-alt-input"
                className="h-7 w-60"
              />
            }
            value={altDraft}
            onChange={(event) => {
              setAltDraft(event.target.value);
              change({ alt: event.target.value });
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              backToPicture();
            }}
          />
          <span id={altHintId} className="sr-only">
            {t('altHint')}
          </span>
        </Toolbar>
      </div>
    </BubbleMenu>
  );
}
