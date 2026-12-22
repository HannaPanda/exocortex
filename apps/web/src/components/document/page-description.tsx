'use client';

import { EyeIcon, EyeOffIcon, TextIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { DOCUMENT_DESCRIPTION_MAX } from '@exocortex/contracts';
import { Button, cn, DropdownMenuItem, Textarea } from '@exocortex/ui';

import { useLatest } from '@/components/palette/contributions';
import { useDocument, useUpdateDocument } from '@/lib/api/document-queries';

/**
 * What a page or a database is for (issues #341, #451): a line of text under
 * its title. It is shown whenever one is written and not folded away, so a page
 * nobody described shows nothing at all; "Beschreibung hinzufügen" opens the
 * editor in its place.
 */
export interface PageDescriptionState {
  description: string | null;
  hidden: boolean;
  editing: boolean;
  /** Opens the editor, and unfolds a hidden description to do so. */
  startEditing: () => void;
  /** Folds a written description away, or shows it again. */
  toggleHidden: () => void;
}

export function usePageDescription(
  workspaceId: string,
  documentId: string,
): PageDescriptionState & {
  save: (next: string) => void;
  stopEditing: () => void;
} {
  const document = useDocument(documentId);
  const update = useUpdateDocument(workspaceId);
  // Named by page, so an open editor never follows its reader to the next one.
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const editing = editingId === documentId;
  const description = document.data?.description ?? null;
  const hidden = document.data?.descriptionHidden === true;
  const latest = useLatest({ description, hidden, update });

  const startEditing = React.useCallback(() => {
    const { hidden: isHidden, update: mutation } = latest.current;
    if (isHidden) {
      mutation.mutate({ documentId, request: { descriptionHidden: false } });
    }
    setEditingId(documentId);
  }, [documentId, latest]);
  const toggleHidden = React.useCallback(() => {
    const { hidden: isHidden, update: mutation } = latest.current;
    mutation.mutate({ documentId, request: { descriptionHidden: !isHidden } });
  }, [documentId, latest]);
  const save = React.useCallback(
    (next: string) => {
      const { description: current, update: mutation } = latest.current;
      if (next !== (current ?? '')) {
        mutation.mutate({
          documentId,
          request: { description: next === '' ? null : next },
        });
      }
      setEditingId(null);
    },
    [documentId, latest],
  );
  const stopEditing = React.useCallback(() => setEditingId(null), []);

  return { description, hidden, editing, startEditing, toggleHidden, save, stopEditing };
}

/** The description under the title, or its editor while it is being written. */
export function PageDescription({
  state,
  editable = false,
  className,
}: {
  state: ReturnType<typeof usePageDescription>;
  /** Whether a click on the text opens the editor. */
  editable?: boolean;
  className?: string;
}) {
  const t = useTranslations('document.description');
  const { description, hidden, editing } = state;
  if (editing) {
    return (
      <DescriptionEditor
        initial={description ?? ''}
        state={state}
        label={t('label')}
        className={className}
      />
    );
  }
  if (description === null || hidden) return null;
  const text = 'text-sm break-words whitespace-pre-line text-muted-foreground';
  if (!editable) {
    return (
      <p className={cn(text, className)} data-testid="page-description">
        {description}
      </p>
    );
  }
  return (
    <button
      type="button"
      onClick={state.startEditing}
      aria-description={t('edit')}
      className={cn(
        text,
        'block w-full cursor-text rounded-sm text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        className,
      )}
      data-testid="page-description"
    >
      {description}
    </button>
  );
}

function DescriptionEditor({
  initial,
  state,
  label,
  className,
}: {
  initial: string;
  state: ReturnType<typeof usePageDescription>;
  label: string;
  className: string | undefined;
}) {
  const t = useTranslations('document.description');
  const [value, setValue] = React.useState(initial);
  const cancelled = React.useRef(false);
  return (
    <div className={className}>
      <Textarea
        autoFocus
        rows={2}
        aria-label={label}
        aria-description={t('editHint')}
        maxLength={DOCUMENT_DESCRIPTION_MAX}
        value={value}
        placeholder={t('placeholder')}
        className="min-h-0 text-sm"
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => {
          if (cancelled.current) return;
          state.save(value.trim());
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            cancelled.current = true;
            state.stopEditing();
          }
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            cancelled.current = true;
            state.save(value.trim());
          }
        }}
        data-testid="page-description-input"
      />
      <p className="pt-1 text-xs text-muted-foreground">{t('editHint')}</p>
    </div>
  );
}

/**
 * "Beschreibung hinzufügen" beside the other things a bare page can still be
 * given, revealed like them; a folded one is brought back from here.
 */
export function PageDescriptionAddButton({ state }: { state: PageDescriptionState }) {
  const t = useTranslations('document.description');
  const folded = state.description !== null;
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={folded ? state.toggleHidden : state.startEditing}
      data-testid="add-description"
      className="text-muted-foreground opacity-0 transition-opacity group-hover/page:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
    >
      <TextIcon /> {t(folded ? 'show' : 'add')}
    </Button>
  );
}

/** The database's own entries in the menu beside the view tabs. */
export function PageDescriptionMenuItems({ state }: { state: PageDescriptionState }) {
  const t = useTranslations('document.description');
  const written = state.description !== null;
  return (
    <>
      <DropdownMenuItem onClick={state.startEditing} data-testid="page-description-edit">
        <TextIcon /> {t(written ? 'edit' : 'add')}
      </DropdownMenuItem>
      {written ? (
        <DropdownMenuItem onClick={state.toggleHidden} data-testid="page-description-toggle">
          {state.hidden ? <EyeIcon /> : <EyeOffIcon />} {t(state.hidden ? 'show' : 'hide')}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}
