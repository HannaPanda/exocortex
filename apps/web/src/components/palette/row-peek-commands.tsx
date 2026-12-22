'use client';

import {
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  ExternalLinkIcon,
  FolderInputIcon,
  LinkIcon,
  PanelRightCloseIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { useLatest, usePaletteContribution } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';

const ICON = 'size-4 text-muted-foreground';
const NONE: readonly PaletteCommand[] = [];

/**
 * What the palette offers while a row is open beside its database (issue
 * #239): closing the side panel, and opening the row as the whole page; and
 * stepping to the previous or the next row of the view (issue #332), offered
 * only where there is one.
 */
export function useRowPeekCommands({
  open,
  pageHref,
  close,
  hasPrevious,
  hasNext,
  step,
}: {
  open: boolean;
  pageHref: string | null;
  close: () => void;
  hasPrevious: boolean;
  hasNext: boolean;
  step: (direction: 'previous' | 'next') => void;
}): void {
  const t = useTranslations('shell.paletteCommands.rowPeek');
  const latest = useLatest(close);
  const latestStep = useLatest(step);

  const commands = React.useMemo((): readonly PaletteCommand[] => {
    if (!open || pageHref === null) return NONE;
    const steps: PaletteCommand[] = [];
    if (hasPrevious) {
      steps.push({
        id: 'row-peek-previous',
        group: 'page',
        label: t('previous'),
        hint: 'Alt+K',
        icon: <ChevronUpIcon className={ICON} />,
        keywords: keywordsOf(t('previousKeywords')),
        run: () => latestStep.current('previous'),
      });
    }
    if (hasNext) {
      steps.push({
        id: 'row-peek-next',
        group: 'page',
        label: t('next'),
        hint: 'Alt+J',
        icon: <ChevronDownIcon className={ICON} />,
        keywords: keywordsOf(t('nextKeywords')),
        run: () => latestStep.current('next'),
      });
    }
    return [
      ...steps,
      {
        id: 'row-peek-open-page',
        group: 'page',
        label: t('openAsPage'),
        icon: <ExternalLinkIcon className={ICON} />,
        keywords: keywordsOf(t('openAsPageKeywords')),
        href: pageHref,
      },
      {
        id: 'row-peek-close',
        group: 'page',
        label: t('close'),
        hint: 'Esc',
        icon: <PanelRightCloseIcon className={ICON} />,
        keywords: keywordsOf(t('closeKeywords')),
        run: () => latest.current(),
      },
    ];
  }, [hasNext, hasPrevious, latest, latestStep, open, pageHref, t]);

  usePaletteContribution('row-peek', commands);
}

export interface RowPeekRowHandlers {
  copyLink: () => void;
  properties: () => void;
  duplicate: () => void;
  move: () => void;
  trash: () => void;
}

/**
 * The open row's menu as commands (issue #330): "Offene Zeile in den
 * Papierkorb" and its neighbours, each naming the row in its label, so they
 * cannot be mistaken for the page's own commands, which act on the database.
 * `writable` is false for a row somebody may only read, or one in the trash.
 */
export function useRowPeekRowCommands({
  enabled,
  writable,
  handlers,
}: {
  enabled: boolean;
  writable: boolean;
  handlers: RowPeekRowHandlers;
}): void {
  const t = useTranslations('shell.paletteCommands.rowPeek');
  const latest = useLatest(handlers);

  const commands = React.useMemo((): readonly PaletteCommand[] => {
    if (!enabled) return NONE;
    const list: PaletteCommand[] = [
      {
        id: 'row-peek-copy-link',
        group: 'page',
        label: t('copyLink'),
        icon: <LinkIcon className={ICON} />,
        keywords: keywordsOf(t('copyLinkKeywords')),
        run: () => latest.current.copyLink(),
      },
      {
        id: 'row-peek-properties',
        group: 'page',
        label: t('properties'),
        icon: <SlidersHorizontalIcon className={ICON} />,
        keywords: keywordsOf(t('propertiesKeywords')),
        run: () => latest.current.properties(),
      },
    ];
    if (!writable) return list;
    list.push(
      {
        id: 'row-peek-duplicate',
        group: 'page',
        label: t('duplicate'),
        icon: <CopyIcon className={ICON} />,
        keywords: keywordsOf(t('duplicateKeywords')),
        run: () => latest.current.duplicate(),
      },
      {
        id: 'row-peek-move',
        group: 'page',
        label: t('move'),
        icon: <FolderInputIcon className={ICON} />,
        keywords: keywordsOf(t('moveKeywords')),
        run: () => latest.current.move(),
      },
      {
        id: 'row-peek-trash',
        group: 'page',
        label: t('trash'),
        icon: <Trash2Icon className={ICON} />,
        keywords: keywordsOf(t('trashKeywords')),
        run: () => latest.current.trash(),
      },
    );
    return list;
  }, [enabled, latest, t, writable]);

  usePaletteContribution('row-peek-row', commands);
}
