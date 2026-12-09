'use client';

import { LayoutDashboardIcon, RotateCcwIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type OverviewLayoutPreference } from '@/lib/api/overview-layout-preference';

import { useLatest, usePaletteContribution } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';

const ICON = 'size-4 text-muted-foreground';

/**
 * What the palette offers on a workspace's start page (issue #375): arranging
 * it, and going back to the default arrangement once there is something to
 * go back from. Listed only while the start page is open, because the
 * arranging mode lives there.
 */
export function useOverviewCommands({
  arranging,
  onArrange,
  preference,
}: {
  arranging: boolean;
  onArrange: (arranging: boolean) => void;
  preference: OverviewLayoutPreference;
}): void {
  const t = useTranslations('shell.paletteCommands.overview');
  const latest = useLatest({ onArrange, preference });
  const custom = preference.custom;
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
      ...(custom
        ? [
            {
              id: 'overview-arrange-reset',
              group: 'view' as const,
              label: t('reset'),
              hint: t('hint'),
              icon: <RotateCcwIcon className={ICON} />,
              keywords: keywordsOf(t('resetKeywords')),
              run: () => latest.current.preference.change(null),
            },
          ]
        : []),
    ],
    [arranging, custom, t, latest],
  );
  usePaletteContribution('workspace-overview', commands);
}
