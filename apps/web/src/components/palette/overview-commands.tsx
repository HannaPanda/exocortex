'use client';

import { LayoutDashboardIcon, PinIcon, PinOffIcon, RotateCcwIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type OverviewPin, type OverviewPinTarget } from '@exocortex/contracts';

import { useOverviewPinToggle } from '@/components/shell/overview-pin-menu';
import { type WorkspaceOverviewArrangement } from '@/lib/api/overview-pin-queries';

import { useLatest, usePaletteContribution } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';

const ICON = 'size-4 text-muted-foreground';

/**
 * What the palette offers on a workspace's start page (issue #375): arranging
 * it, going back to the default arrangement once there is something to go
 * back from, pinning a box to it and taking a pinned box off again (issue
 * #432). Listed only while the start page is open, because the arranging
 * mode and the chooser live there.
 */
export function useOverviewCommands({
  arranging,
  onArrange,
  arrangement,
  onPin,
  onUnpin,
  pinTitle,
}: {
  arranging: boolean;
  onArrange: (arranging: boolean) => void;
  arrangement: WorkspaceOverviewArrangement;
  /** Opens the chooser for a new box. */
  onPin: () => void;
  onUnpin: (pin: OverviewPin) => void;
  /** What a pinned box is called on screen, its target's title or "nicht mehr verfügbar". */
  pinTitle: (pin: OverviewPin) => string;
}): void {
  const t = useTranslations('shell.paletteCommands.overview');
  const latest = useLatest({ onArrange, arrangement, onPin, onUnpin });
  const custom = arrangement.custom;
  const pins = arrangement.layout?.pins;
  const commands = React.useMemo<readonly PaletteCommand[]>(
    () => [
      {
        id: 'overview-arrange',
        group: 'view',
        label: arranging ? t('arrangeEnd') : t('arrange'),
        hint: t('hint'),
        icon: <LayoutDashboardIcon className={ICON} />,
        keywords: keywordsOf(t('keywords')),
        run: () => latest.current.onArrange(!arranging),
      },
      {
        id: 'overview-pin',
        group: 'actions',
        label: t('pin'),
        icon: <PinIcon className={ICON} />,
        keywords: keywordsOf(t('pinKeywords')),
        run: () => latest.current.onPin(),
      },
      ...(pins === undefined || pins.length === 0
        ? []
        : [
            {
              id: 'overview-unpin',
              group: 'actions' as const,
              label: t('unpin'),
              placeholder: t('unpinPlaceholder'),
              icon: <PinOffIcon className={ICON} />,
              keywords: keywordsOf(t('unpinKeywords')),
              children: () =>
                pins.map((pin) => ({
                  id: `overview-unpin-${pin.id}`,
                  group: 'actions' as const,
                  label: pinTitle(pin),
                  icon: <PinOffIcon className={ICON} />,
                  keywords: keywordsOf(t('unpinKeywords')),
                  run: () => latest.current.onUnpin(pin),
                })),
            },
          ]),
      ...(custom
        ? [
            {
              id: 'overview-arrange-reset',
              group: 'view' as const,
              label: t('reset'),
              hint: t('hint'),
              icon: <RotateCcwIcon className={ICON} />,
              keywords: keywordsOf(t('resetKeywords')),
              run: () => latest.current.arrangement.reset(),
            },
          ]
        : []),
    ],
    [arranging, custom, pins, pinTitle, t, latest],
  );
  usePaletteContribution('workspace-overview', commands);
}

/**
 * "An Startseite anheften" or "Von Startseite lösen" for what is open: a page
 * from its top bar, a database view from the database (issue #432). Absent
 * without a workspace to pin to.
 */
export function useOverviewPinCommand(
  source: string,
  workspaceId: string | undefined,
  target: OverviewPinTarget | null,
): void {
  const t = useTranslations('shell.paletteCommands.overview');
  const active = workspaceId !== undefined && target !== null;
  const { pinned, toggle } = useOverviewPinToggle(
    workspaceId ?? '',
    target ?? { kind: 'page', documentId: 'unused-target', blockId: null },
    active,
  );
  const run = useLatest(toggle);
  const kind = target?.kind;
  const commands = React.useMemo<PaletteCommand[]>(
    () =>
      !active
        ? []
        : [
            {
              id: `overview-pin-${source}`,
              group: 'page',
              label:
                kind === 'database_view'
                  ? pinned
                    ? t('unpinView')
                    : t('pinView')
                  : pinned
                    ? t('unpinPage')
                    : t('pinPage'),
              icon: pinned ? <PinOffIcon className={ICON} /> : <PinIcon className={ICON} />,
              keywords: keywordsOf(t('pinKeywords')),
              run: () => run.current(),
            },
          ],
    [active, kind, pinned, run, source, t],
  );
  usePaletteContribution(`overview-pin-${source}`, commands);
}
