'use client';

import { useLocale } from 'next-intl';

import { type DatabaseOptionColor } from '@exocortex/contracts';
import { cn, type HourCycle, useHourCycle } from '@exocortex/ui';

import { RowPeekLink } from '../row-peek';

import { type CalendarEntry } from './entries';
import { calendarFormatter } from './range';

export function entryTime(
  entry: CalendarEntry,
  locale: string,
  cycle: HourCycle | undefined,
): string | null {
  if (entry.allDay) return null;
  const date = new Date(entry.start);
  return Number.isNaN(date.getTime())
    ? null
    : calendarFormatter(locale, 'time', cycle).format(date);
}

/**
 * The fill and the left stripe of an entry drawn as a box (issue #408), in the
 * month cells, the all-day band and on the time axis.
 *
 * Without a colour column an entry keeps the hover tint it always had and
 * gains a neutral stripe, so two blocks that meet at 14:08 read as two. With
 * one, the option's own token (#334) is the stripe at full strength and the
 * fill at a third of it over the page: enough hue to sort by at a glance,
 * dark enough that the light text on top stays above 4.5:1. Written out per
 * colour because Tailwind only emits classes it can see in the source.
 */
const ENTRY_BOX_CLASS: Record<DatabaseOptionColor, string> = {
  gray: 'border-option-gray bg-option-gray/35',
  brown: 'border-option-brown bg-option-brown/35',
  orange: 'border-option-orange bg-option-orange/35',
  yellow: 'border-option-yellow bg-option-yellow/35',
  green: 'border-option-green bg-option-green/35',
  blue: 'border-option-blue bg-option-blue/35',
  purple: 'border-option-purple bg-option-purple/35',
  pink: 'border-option-pink bg-option-pink/35',
  red: 'border-option-red bg-option-red/35',
};

export function entryBoxClass(color: DatabaseOptionColor | null): string {
  return cn(
    'border-l-2 text-foreground',
    color === null ? 'border-border-strong bg-accent' : ENTRY_BOX_CLASS[color],
  );
}

/** The list draws no box, only the stripe in front of the title; none when neutral. */
const ENTRY_STRIPE_CLASS: Record<DatabaseOptionColor, string> = {
  gray: 'border-option-gray',
  brown: 'border-option-brown',
  orange: 'border-option-orange',
  yellow: 'border-option-yellow',
  green: 'border-option-green',
  blue: 'border-option-blue',
  purple: 'border-option-purple',
  pink: 'border-option-pink',
  red: 'border-option-red',
};

export function entryStripeClass(color: DatabaseOptionColor | null): string {
  return color === null ? '' : cn('border-l-2 pl-2', ENTRY_STRIPE_CLASS[color]);
}

/**
 * One row as a link to its own page. A calendar entry *is* a page (ADR-011), so
 * opening it shows that page, never a dialog with a copy of it: beside the
 * calendar in the side panel (issue #239), or in a new tab with Strg.
 */
export function CalendarEntryLink({
  workspaceId,
  entry,
  className,
  showTime = true,
}: {
  workspaceId: string;
  entry: CalendarEntry;
  className?: string;
  showTime?: boolean;
}) {
  const locale = useLocale();
  const cycle = useHourCycle();
  const time = showTime ? entryTime(entry, locale, cycle) : null;
  return (
    <RowPeekLink
      workspaceId={workspaceId}
      rowId={entry.row.document.id}
      className={className}
      title={entry.row.document.title}
    >
      {time === null ? null : (
        // On a coloured fill the muted grey falls under 4.5:1; the time is
        // told apart by its figures there, not by a second grey.
        <span className={cn('mr-1 tabular-nums', entry.color === null && 'text-muted-foreground')}>
          {time}
        </span>
      )}
      {entry.row.document.title}
    </RowPeekLink>
  );
}
