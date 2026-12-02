'use client';

import { GlobeIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { deviceTimeZone } from '@/components/time-zone-sync';
import { useSetUserPreferences, useUserPreferences } from '@/lib/api/preferences-queries';

import { useLatest } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';

/**
 * The zone times are read in (issue #328), from the palette: the one move
 * that matters on the road. Following the device, the command keeps the zone
 * the device is in now for the account; with a zone of its own, it lets the
 * device decide again. Picking another zone out of 400 is the settings
 * dialog's job, which the "Sprache und Uhrzeit" command opens.
 */
export function useTimeZoneCommands(): PaletteCommand[] {
  const t = useTranslations('shell.paletteCommands.timeZone');
  const query = useUserPreferences();
  const save = useSetUserPreferences();
  const latest = useLatest(save);
  const loaded = query.data !== undefined;
  const chosen = query.data?.timeZone ?? null;

  return React.useMemo(() => {
    if (!loaded) return [];
    const device = deviceTimeZone();
    if (device === null) return [];
    const keep = chosen === null;
    return [
      {
        id: keep ? 'command-time-zone-keep' : 'command-time-zone-device',
        group: 'settings' as const,
        label: keep ? t('keep', { zone: device }) : t('device', { zone: device }),
        hint: t('hint'),
        icon: <GlobeIcon className="size-4 text-muted-foreground" />,
        keywords: keywordsOf(t('keywords')),
        run: () => latest.current.mutate({ timeZone: keep ? device : null }),
      },
    ];
  }, [loaded, chosen, t, latest]);
}
