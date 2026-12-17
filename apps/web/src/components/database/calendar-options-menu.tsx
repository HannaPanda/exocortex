'use client';

import { Settings2Icon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DatabaseProperty, type DatabaseView } from '@exocortex/contracts';
import {
  Badge,
  Button,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@exocortex/ui';

import { useUpdateDatabaseView } from '@/lib/api/database-queries';

import { calendarColorProperty, isCalendarColorType } from './calendar/entries';
import { optionBadgeClass } from './property-types';

/** The "no colour" entry of the select; a property id is never this short. */
const NO_COLOR = 'none';

interface CalendarOptionsMenuProps {
  documentId: string;
  view: DatabaseView;
  properties: DatabaseProperty[];
}

/**
 * The calendar's counterpart of the table's view menu (issue #408): which
 * date column places the rows, and which choice column colours them.
 *
 * Both are fields of `view.config`, so a second calendar of the same
 * database can colour by something else, and an agent sets the same two
 * through `exo_database_view_update`. The colour column's options are shown
 * underneath as they will appear, so the choice is made by what it looks
 * like rather than by a column name alone.
 */
export function CalendarOptionsMenu({ documentId, view, properties }: CalendarOptionsMenuProps) {
  const t = useTranslations('calendar.options');
  const tViewOptions = useTranslations('database.viewOptions');
  const updateView = useUpdateDatabaseView(documentId);
  const dateColumns = properties.filter((property) => property.type === 'DATE');
  const colorColumns = properties.filter((property) => isCalendarColorType(property.type));
  const dateProperty = dateColumns.find((property) => property.id === view.config.datePropertyId);
  const colorProperty = calendarColorProperty(view, properties);
  const dateId = React.useId();
  const colorId = React.useId();

  const update = (config: { datePropertyId?: string; colorPropertyId?: string | null }) =>
    updateView.mutate({ viewId: view.id, request: { config } });

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="sm" data-testid="calendar-options">
            <Settings2Icon /> {tViewOptions('trigger')}
          </Button>
        }
      />
      <PopoverContent align="start" className="grid w-72 gap-3 p-3">
        <div className="grid gap-1.5">
          <Label htmlFor={dateId}>{t('dateProperty')}</Label>
          <Select
            value={dateProperty?.id ?? null}
            onValueChange={(next: string | null) => {
              if (next !== null) update({ datePropertyId: next });
            }}
          >
            <SelectTrigger id={dateId} data-testid="calendar-options-date">
              <SelectValue>{() => dateProperty?.name ?? t('choose')}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {dateColumns.map((property) => (
                <SelectItem key={property.id} value={property.id}>
                  {property.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor={colorId}>{t('colorProperty')}</Label>
          {colorColumns.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('noChoiceColumn')}</p>
          ) : (
            <Select
              value={colorProperty?.id ?? NO_COLOR}
              onValueChange={(next: string | null) =>
                update({ colorPropertyId: next === null || next === NO_COLOR ? null : next })
              }
            >
              <SelectTrigger id={colorId} data-testid="calendar-options-color">
                <SelectValue>{() => colorProperty?.name ?? t('noColor')}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_COLOR}>{t('noColor')}</SelectItem>
                {colorColumns.map((property) => (
                  <SelectItem key={property.id} value={property.id}>
                    {property.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {colorProperty === null ? null : (
            <>
              <ul className="flex flex-wrap gap-1" aria-label={t('legend')}>
                {colorProperty.options.map((option) => (
                  <li key={option.id}>
                    <Badge variant="outline" className={optionBadgeClass(option.color)}>
                      {option.label}
                    </Badge>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">{t('colorHint')}</p>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
