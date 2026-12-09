'use client';

import { BellIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type DatabaseDateReminder,
  type DatabaseProperty,
  DATE_REMINDER_DEFAULTS,
} from '@exocortex/contracts';
import {
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@exocortex/ui';

import {
  useDatabaseDateReminders,
  useRemoveDatabaseDateReminder,
  useSetDatabaseDateReminder,
} from '@/lib/api/date-reminder-queries';

/** The lead times offered for a date with a time of day, in minutes. */
const LEAD_CHOICES = [0, 5, 10, 15, 30, 60, 120, 1440] as const;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

/**
 * The reader's own reminder on one column, and the bell its header shows
 * while there is one (issue #372). One request per database, shared by every
 * DATE header through the query cache; none for a read-only header.
 */
export function useColumnReminder(
  documentId: string,
  property: DatabaseProperty,
  readOnly: boolean,
): { reminder: DatabaseDateReminder | null; marker: React.ReactNode } {
  const reminders = useDatabaseDateReminders(documentId, property.type === 'DATE' && !readOnly);
  const reminder = reminders.data?.find((entry) => entry.propertyId === property.id) ?? null;
  return {
    reminder,
    marker: reminder === null ? null : <DateReminderMarker propertyId={property.id} />,
  };
}

/** Opened from the column's menu, like the column's other settings. */
export function DateReminderPopover({
  open,
  onOpenChange,
  ...editor
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  documentId: string;
  property: DatabaseProperty;
  reminder: DatabaseDateReminder | null;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {/* Opened programmatically from the column's menu, never clicked
          directly: a plain span anchor, so `nativeButton={false}`. */}
      <PopoverTrigger render={<span />} nativeButton={false} />
      <PopoverContent align="start" className="w-72">
        <DateReminderEditor {...editor} />
      </PopoverContent>
    </Popover>
  );
}

/** The bell beside a column's name while the reader is reminded of its dates. */
function DateReminderMarker({ propertyId }: { propertyId: string }) {
  const t = useTranslations('database.dateReminder');
  return (
    <BellIcon
      className="size-3 shrink-0 text-muted-foreground"
      aria-label={t('marker')}
      data-testid={`property-reminder-marker-${propertyId}`}
    />
  );
}

/**
 * Switches the reader's own push reminder on a DATE column on and off, and
 * says when it goes out (issue #372). The reminder is always the reader's:
 * nothing here names anybody else.
 */
function DateReminderEditor({
  documentId,
  property,
  reminder,
}: {
  documentId: string;
  property: DatabaseProperty;
  reminder: DatabaseDateReminder | null;
}) {
  const t = useTranslations('database.dateReminder');
  const setReminder = useSetDatabaseDateReminder(documentId);
  const removeReminder = useRemoveDatabaseDateReminder(documentId);
  const id = `date-reminder-${property.id}`;
  const lead = reminder?.leadMinutes ?? DATE_REMINDER_DEFAULTS.leadMinutes;
  const hour = reminder?.allDayHour ?? DATE_REMINDER_DEFAULTS.allDayHour;

  const save = (next: { leadMinutes?: number; allDayHour?: number }) => {
    setReminder.mutate({
      propertyId: property.id,
      request: { leadMinutes: lead, allDayHour: hour, ...next },
    });
  };

  const leadLabel = (minutes: number): string =>
    minutes === 0
      ? t('leadOnTime')
      : minutes < 60
        ? t('leadMinutes', { minutes })
        : minutes < 1440
          ? t('leadHours', { hours: minutes / 60 })
          : t('leadDay');
  const hourLabel = (value: number): string => t('hour', { hour: String(value).padStart(2, '0') });
  const error = setReminder.error ?? removeReminder.error;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={id} className="text-sm font-normal">
          {t('enable')}
        </Label>
        <Switch
          id={id}
          data-testid={id}
          checked={reminder !== null}
          disabled={setReminder.isPending || removeReminder.isPending}
          onCheckedChange={(checked) => {
            if (checked) save({});
            else removeReminder.mutate(property.id);
          }}
        />
      </div>
      {reminder === null ? null : (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-lead`} className="text-xs text-muted-foreground">
              {t('leadLabel')}
            </Label>
            <Select
              value={String(lead)}
              onValueChange={(next) => save({ leadMinutes: Number(next) })}
            >
              <SelectTrigger id={`${id}-lead`} data-testid={`${id}-lead`}>
                <SelectValue>{() => leadLabel(lead)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {LEAD_CHOICES.map((minutes) => (
                  <SelectItem key={minutes} value={String(minutes)}>
                    {leadLabel(minutes)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-hour`} className="text-xs text-muted-foreground">
              {t('hourLabel')}
            </Label>
            <Select
              value={String(hour)}
              onValueChange={(next) => save({ allDayHour: Number(next) })}
            >
              <SelectTrigger id={`${id}-hour`} data-testid={`${id}-hour`}>
                <SelectValue>{() => hourLabel(hour)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {HOURS.map((value) => (
                  <SelectItem key={value} value={String(value)}>
                    {hourLabel(value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </>
      )}
      <p className="text-xs text-muted-foreground">{t('hint')}</p>
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive-text">
          {error.message}
        </p>
      )}
    </div>
  );
}
