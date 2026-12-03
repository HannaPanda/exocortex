'use client';

import { CalendarClockIcon, FocusIcon, SparklesIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { MOTION_LEVELS } from '@exocortex/contracts';

import {
  useMotionPreference,
  useOverviewUpcomingPreference,
  useTypingFocusPreference,
} from '@/lib/api/preferences-queries';

import { useLatest } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';

/**
 * Choosing how much the interface moves (issue #299): one command for each
 * level the account is not on, and one switching the focus mode the other
 * way, and one showing or hiding the start page's "Demnächst fällig" (issue
 * #353). Offered everywhere, because the choice is the person's and not the
 * open page's.
 */
export function useMotionCommands(): PaletteCommand[] {
  const t = useTranslations('shell.paletteCommands.motion');
  const preference = useMotionPreference();
  const latest = useLatest(preference);
  const current = preference.level;
  const focus = useTypingFocusPreference();
  const latestFocus = useLatest(focus);
  const focusOn = focus.enabled;
  const upcoming = useOverviewUpcomingPreference();
  const latestUpcoming = useLatest(upcoming);
  const upcomingOn = upcoming.enabled;

  return React.useMemo(
    () => [
      ...MOTION_LEVELS.filter((level) => level !== current).map((level) => ({
        id: `command-motion-${level}`,
        group: 'settings' as const,
        label: level === 'off' ? t('off') : level === 'subtle' ? t('subtle') : t('more'),
        hint: t('hint'),
        icon: <SparklesIcon className="size-4 text-muted-foreground" />,
        keywords: keywordsOf(t('keywords')),
        run: () => latest.current.change(level),
      })),
      {
        id: 'command-typing-focus',
        group: 'settings' as const,
        label: focusOn ? t('focusOff') : t('focusOn'),
        hint: t('hint'),
        icon: <FocusIcon className="size-4 text-muted-foreground" />,
        keywords: keywordsOf(t('focusKeywords')),
        run: () => latestFocus.current.change(!focusOn),
      },
      {
        id: 'command-overview-upcoming',
        group: 'settings' as const,
        label: upcomingOn ? t('upcomingOff') : t('upcomingOn'),
        hint: t('hint'),
        icon: <CalendarClockIcon className="size-4 text-muted-foreground" />,
        keywords: keywordsOf(t('upcomingKeywords')),
        run: () => latestUpcoming.current.change(!upcomingOn),
      },
    ],
    [current, focusOn, upcomingOn, t, latest, latestFocus, latestUpcoming],
  );
}
