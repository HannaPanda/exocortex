'use client';

import { EyeIcon, EyeOffIcon, TextIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { DATABASE_DESCRIPTION_MAX } from '@exocortex/contracts';
import { DropdownMenuItem, Textarea } from '@exocortex/ui';

import { useLatest } from '@/components/palette/contributions';
import { useDocument, useUpdateDocument } from '@/lib/api/document-queries';

/**
 * What a database is for (issue #341): a line of text under its title, above
 * the views. It is shown whenever one is written and not folded away, so a
 * database nobody described shows nothing at all; "Beschreibung hinzufügen"
 * opens the editor in its place.
 */
export interface DatabaseDescriptionState {
  description: string | null;
  hidden: boolean;
  editing: boolean;
  /** Opens the editor, and unfolds a hidden description to do so. */
  startEditing: () => void;
  /** Folds a written description away, or shows it again. */
  toggleHidden: () => void;
}

export function useDatabaseDescription(
  workspaceId: string,
  documentId: string,
): DatabaseDescriptionState & {
  save: (next: string) => void;
  stopEditing: () => void;
} {
  const document = useDocument(documentId);
  const update = useUpdateDocument(workspaceId);
  const [editing, setEditing] = React.useState(false);
  const description = document.data?.databaseDescription ?? null;
  const hidden = document.data?.databaseDescriptionHidden === true;
  const latest = useLatest({ description, hidden, update });

  const startEditing = React.useCallback(() => {
    const { hidden: isHidden, update: mutation } = latest.current;
    if (isHidden) {
      mutation.mutate({ documentId, request: { databaseDescriptionHidden: false } });
    }
    setEditing(true);
  }, [documentId, latest]);
  const toggleHidden = React.useCallback(() => {
    const { hidden: isHidden, update: mutation } = latest.current;
    mutation.mutate({ documentId, request: { databaseDescriptionHidden: !isHidden } });
  }, [documentId, latest]);
  const save = React.useCallback(
    (next: string) => {
      const { description: current, update: mutation } = latest.current;
      if (next !== (current ?? '')) {
        mutation.mutate({
          documentId,
          request: { databaseDescription: next === '' ? null : next },
        });
      }
      setEditing(false);
    },
    [documentId, latest],
  );
  const stopEditing = React.useCallback(() => setEditing(false), []);

  return { description, hidden, editing, startEditing, toggleHidden, save, stopEditing };
}

/** The description under the title, or its editor while it is being written. */
export function DatabaseDescription({
  state,
}: {
  state: ReturnType<typeof useDatabaseDescription>;
}) {
  const t = useTranslations('database.description');
  const { description, hidden, editing } = state;
  if (editing) {
    return <DescriptionEditor initial={description ?? ''} state={state} label={t('label')} />;
  }
  if (description === null || hidden) return null;
  return (
    <p
      className="px-3 pt-2 text-sm whitespace-pre-line text-muted-foreground"
      data-testid="database-description"
    >
      {description}
    </p>
  );
}

function DescriptionEditor({
  initial,
  state,
  label,
}: {
  initial: string;
  state: ReturnType<typeof useDatabaseDescription>;
  label: string;
}) {
  const t = useTranslations('database.description');
  const [value, setValue] = React.useState(initial);
  const cancelled = React.useRef(false);
  return (
    <div className="px-3 pt-2">
      <Textarea
        autoFocus
        rows={2}
        aria-label={label}
        aria-description={t('editHint')}
        maxLength={DATABASE_DESCRIPTION_MAX}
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
        data-testid="database-description-input"
      />
      <p className="pt-1 text-xs text-muted-foreground">{t('editHint')}</p>
    </div>
  );
}

/** The database's own entries in the menu beside the view tabs. */
export function DatabaseDescriptionMenuItems({ state }: { state: DatabaseDescriptionState }) {
  const t = useTranslations('database.description');
  const written = state.description !== null;
  return (
    <>
      <DropdownMenuItem onClick={state.startEditing} data-testid="database-description-edit">
        <TextIcon /> {t(written ? 'edit' : 'add')}
      </DropdownMenuItem>
      {written ? (
        <DropdownMenuItem onClick={state.toggleHidden} data-testid="database-description-toggle">
          {state.hidden ? <EyeIcon /> : <EyeOffIcon />} {t(state.hidden ? 'show' : 'hide')}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}
