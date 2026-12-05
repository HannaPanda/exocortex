'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { cn } from '@exocortex/ui';

import { usePaletteRequest } from '@/components/palette/palette-requests';
import { useSpellcheckAttributes } from '@/lib/api/preferences-queries';

interface DocumentTitleInputProps {
  initialTitle: string;
  readOnly: boolean;
  onCommit: (title: string) => void;
  /** Whether "Seite umbenennen" from the palette lands here (issue #239). */
  answersPalette?: boolean;
  /** Focuses the field and selects its text once, when it first appears. */
  selectOnMount?: boolean;
}

/**
 * The title field owns its draft value. It is remounted through its `key` when the
 * document changes, so no effect has to copy server state into local state.
 */
export function DocumentTitleInput({
  initialTitle,
  readOnly,
  onCommit,
  answersPalette = true,
  selectOnMount = false,
}: DocumentTitleInputProps) {
  const t = useTranslations('shell.documentTitleInput');
  const spellcheck = useSpellcheckAttributes();
  const [value, setValue] = React.useState(initialTitle);
  const field = React.useRef<HTMLTextAreaElement>(null);

  // "Seite umbenennen" from the palette: the title is edited where it stands.
  usePaletteRequest(
    'rename',
    () => {
      field.current?.focus();
      field.current?.select();
    },
    !readOnly && answersPalette,
  );

  // A row that was just made opens with its name ready to be typed over
  // (issue #239). Once, on mount: a later re-render must not steal the caret.
  const selectedOnce = React.useRef(false);
  React.useEffect(() => {
    if (!selectOnMount || readOnly || selectedOnce.current) return;
    selectedOnce.current = true;
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, [readOnly, selectOnMount]);

  const commit = (): void => {
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed === initialTitle) {
      setValue(initialTitle);
      return;
    }
    onCommit(trimmed);
  };

  return (
    /*
     * A textarea rather than an input, because an input cannot wrap: a long
     * title scrolled sideways inside its own box and had to be read with
     * shift-scroll. The field still behaves like a single-line one -- Enter
     * commits and a pasted line break becomes a space -- it just occupies as
     * many lines as it needs.
     *
     * The height comes from the mirror below it, not from JavaScript: both sit
     * in the same grid cell, the mirror carries the same text and the same
     * wrapping, and the grid row grows to the taller of the two. That keeps the
     * field correct on the very first paint and through every reflow, without a
     * resize effect that would run one frame late.
     */
    <div className="exocortex-page-title mb-5 grid w-full">
      <textarea
        ref={field}
        value={value}
        rows={1}
        aria-label={t('label')}
        data-testid="document-title"
        // The browser's spell check, as the reader set it (issue #294).
        {...spellcheck}
        readOnly={readOnly}
        onChange={(event) => setValue(event.target.value.replace(/[\r\n]+/g, ' '))}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            const title = event.currentTarget;
            title.blur();
            // The keyboard goes on into the page's own text, not back to the
            // top of the document (issue #151): a blur alone left the focus on
            // the body, and the next Tab started again at the skip link.
            editorAfter(title)?.focus();
          }
        }}
        className={cn(
          'col-start-1 row-start-1 m-0 resize-none overflow-hidden p-0',
          'bg-transparent outline-none placeholder:text-muted-foreground',
          // The caret alone is too faint a focus mark on a heading this size.
          'rounded-sm focus-visible:ring-[3px] focus-visible:ring-ring/50',
        )}
        placeholder={t('placeholder')}
      />
      <span aria-hidden className="col-start-1 row-start-1 invisible whitespace-pre-wrap">
        {/* The trailing space reserves room for the caret behind the last
            character, and keeps a title ending in a newline from collapsing. */}
        {`${value} `}
      </span>
    </div>
  );
}

/**
 * The editable text belonging to this title: the nearest one found walking up
 * from the field, so a row opened beside a page finds its own text and not the
 * page's. A database has none, and then the focus simply leaves the field.
 */
function editorAfter(title: HTMLElement): HTMLElement | null {
  for (let scope = title.parentElement; scope !== null; scope = scope.parentElement) {
    const editor = scope.querySelector<HTMLElement>('.ProseMirror[contenteditable="true"]');
    if (editor !== null) return editor;
  }
  return null;
}
