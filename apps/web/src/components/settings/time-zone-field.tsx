'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@exocortex/ui';

import { TimeZonePicker } from '@/components/time-zone-picker';
import { deviceTimeZone } from '@/components/time-zone-sync';
import { useSetUserPreferences, useUserPreferences } from '@/lib/api/preferences-queries';

const DEVICE = 'device';
const OWN = 'own';

/** A device's zone only changes when it travels; nothing to listen to. */
const noSubscription = () => () => {};

/**
 * The zone this account reads times in (issue #328): the device's, which is
 * the default and the behaviour before, or one of its own.
 *
 * Two steps rather than one list with a "device" row in it: the device's zone
 * is an answer that moves with the device, a chosen one stays put, and a list
 * of 400 zones would hide that difference in its first row. Choosing "own"
 * starts from the device's zone, so the first answer is already right for
 * somebody who only wants their zone to stop following a laptop on travel.
 * Saving refreshes the session, and `TimeZoneSync` moves every open tab of
 * the account to the new zone.
 */
export function TimeZoneField({ onFailed }: { onFailed: () => void }) {
  const t = useTranslations('settings.language');
  const query = useUserPreferences();
  const save = useSetUserPreferences();
  const device = React.useSyncExternalStore(
    noSubscription,
    () => deviceTimeZone() ?? '',
    () => '',
  );
  const chosen = query.data?.timeZone ?? null;
  const mode = chosen === null ? DEVICE : OWN;

  const store = (timeZone: string | null) => {
    save.mutate({ timeZone }, { onError: onFailed });
  };

  const labelOf = (value: string) =>
    value === DEVICE ? t('timeZoneDevice', { zone: device }) : t('timeZoneOwn');

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="time-zone-mode">{t('timeZoneLegend')}</Label>
      <Select
        value={mode}
        disabled={save.isPending}
        onValueChange={(value) => {
          if (value === DEVICE && chosen !== null) store(null);
          if (value === OWN && chosen === null) store(device === '' ? 'UTC' : device);
        }}
      >
        <SelectTrigger id="time-zone-mode" className="w-full sm:w-72" data-testid="time-zone-mode">
          <SelectValue>{() => labelOf(mode)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={DEVICE}>{labelOf(DEVICE)}</SelectItem>
          <SelectItem value={OWN}>{labelOf(OWN)}</SelectItem>
        </SelectContent>
      </Select>
      {chosen === null ? null : (
        <TimeZonePicker
          id="time-zone"
          data-testid="time-zone"
          aria-label={t('timeZonePickerLabel')}
          aria-describedby="time-zone-hint"
          className="w-full sm:w-72"
          value={chosen}
          onChange={(value) => {
            if (value !== chosen) store(value);
          }}
        />
      )}
      <p id="time-zone-hint" className="max-w-measure text-xs text-muted-foreground">
        {t('timeZoneHint')}
      </p>
    </div>
  );
}
