'use client';

import { PaletteIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { ACCENT_COLOURS, type AccentColour } from '@exocortex/contracts';

import { useAccentPreference } from '@/lib/api/accent-preference';

import { useLatest } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';

/**
 * Choosing the accent colour the interface draws in (issue #371): one
 * command for each colour the account is not on. Offered everywhere, because
 * the choice is the person's and not the open page's.
 */
export function useAccentCommands(): PaletteCommand[] {
  const t = useTranslations('shell.paletteCommands.accent');
  const preference = useAccentPreference();
  const latest = useLatest(preference);
  const current = preference.accent;

  return React.useMemo(() => {
    const nameOf = (accent: AccentColour) =>
      accent === 'amber'
        ? t('amber')
        : accent === 'red'
          ? t('red')
          : accent === 'violet'
            ? t('violet')
            : t('blue');
    return ACCENT_COLOURS.filter((accent) => accent !== current).map((accent) => ({
      id: `command-accent-${accent}`,
      group: 'settings' as const,
      label: t('label', { name: nameOf(accent) }),
      hint: t('hint'),
      icon: (
        <span data-accent={accent} className="flex size-4 items-center justify-center" aria-hidden>
          <PaletteIcon className="size-4 text-primary-text" />
        </span>
      ),
      keywords: keywordsOf(`${t('keywords')} ${nameOf(accent)}`),
      run: () => latest.current.change(accent),
    }));
  }, [current, t, latest]);
}
