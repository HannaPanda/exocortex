'use client';

import { SparklesIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type DocumentIconColor,
  type DocumentType,
  type PageIconSuggestionFailure,
} from '@exocortex/contracts';
import { Button, buttonVariants, cn } from '@exocortex/ui';

import { useSuggestPageIcons } from '@/lib/api/document-queries';

import { DocumentIcon, documentIconName, useDocumentIconLabel } from './document-icon';

type SuggestionState =
  | { kind: 'idle' }
  | { kind: 'suggested'; icons: string[] }
  | { kind: 'failed'; reason: PageIconSuggestionFailure | 'error' };

/**
 * "Aus dem Inhalt vorschlagen" in the symbol picker (issue #351).
 *
 * One button, then a row of the symbols a small model found for the page.
 * Nothing changes until one is clicked, and a click goes through the same
 * selection as every other cell of the picker. A drawn symbol takes the colour
 * armed above the grid, an emoji brings its own. Every failure is said in one
 * line below the button, so a deployment without a reachable model answers
 * with a sentence instead of a button that does nothing.
 */
export function PageIconSuggestions({
  documentId,
  type,
  color,
  selected,
  onPickIcon,
  onPickEmoji,
}: {
  documentId: string;
  type: DocumentType;
  color: DocumentIconColor | null;
  selected: string | null;
  /** A Lucide name, without the `lucide:` prefix. */
  onPickIcon: (name: string) => void;
  onPickEmoji: (char: string) => void;
}) {
  const t = useTranslations('document.iconPicker');
  const iconLabel = useDocumentIconLabel();
  const suggest = useSuggestPageIcons();
  const [state, setState] = React.useState<SuggestionState>({ kind: 'idle' });

  const run = async (): Promise<void> => {
    try {
      const response = await suggest.mutateAsync({ documentId });
      setState(
        response.suggestion.outcome === 'suggested'
          ? { kind: 'suggested', icons: response.suggestion.icons }
          : { kind: 'failed', reason: response.suggestion.reason },
      );
    } catch {
      setState({ kind: 'failed', reason: 'error' });
    }
  };

  const pending = suggest.isPending;

  return (
    <div className="mt-2" data-testid="page-icon-suggestions">
      <Button
        variant="ghost"
        size="sm"
        data-testid="page-icon-suggest"
        className="w-full justify-start text-muted-foreground"
        disabled={pending}
        aria-busy={pending}
        onClick={() => void run()}
      >
        <SparklesIcon /> {pending ? t('suggesting') : t('suggest')}
      </Button>

      {state.kind === 'suggested' ? (
        <div className="mt-1 flex flex-wrap gap-0.5" role="group" aria-label={t('suggestedGroup')}>
          {state.icons.map((icon) => {
            const name = documentIconName(icon);
            const label = name === null ? icon : iconLabel(name);
            return (
              <button
                key={icon}
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={selected === icon}
                data-testid={`page-icon-suggested-${icon}`}
                onClick={() => (name === null ? onPickEmoji(icon) : onPickIcon(name))}
                className={cn(
                  buttonVariants({ variant: 'ghost', size: 'icon-sm' }),
                  selected === icon && 'bg-accent-strong',
                )}
              >
                <DocumentIcon icon={icon} iconColor={name === null ? null : color} type={type} />
              </button>
            );
          })}
        </div>
      ) : null}

      <p
        aria-live="polite"
        data-testid="page-icon-suggest-note"
        className={cn(
          'px-1 text-xs',
          state.kind === 'failed' ? 'text-destructive-text' : 'text-muted-foreground',
          state.kind === 'idle' && 'sr-only',
        )}
      >
        {state.kind === 'failed'
          ? t(`suggestFailed.${state.reason}`)
          : state.kind === 'suggested'
            ? t('suggestedHint')
            : ''}
      </p>
    </div>
  );
}
