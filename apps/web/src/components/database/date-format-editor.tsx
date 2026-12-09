'use client';

import { useTranslations } from 'next-intl';

import {
  type DatabaseDatePropertyConfig,
  type DatabaseProperty,
  parseDatePropertyConfig,
} from '@exocortex/contracts';
import { Label, Switch } from '@exocortex/ui';

import { useUpdateDatabaseProperty } from '@/lib/api/database-queries';

/**
 * The two switches that turn a plain date into a calendar event: a time of day,
 * and an end. Both live on the property because they decide the shape of every
 * value it holds, so the whole column changes together or not at all.
 *
 * Turning the span off again is refused by the API while rows still carry an
 * end (`database_property_date_range_in_use`), which surfaces here as the
 * mutation's error message rather than as silent data loss.
 */
export function DateFormatEditor({
  documentId,
  property,
}: {
  documentId: string;
  property: DatabaseProperty;
}) {
  const t = useTranslations('database.propertyMenu');
  const updateProperty = useUpdateDatabaseProperty(documentId);
  const config = parseDatePropertyConfig(property.config);

  const submit = (next: Partial<DatabaseDatePropertyConfig>) => {
    updateProperty.mutate({
      propertyId: property.id,
      // The API replaces the whole config bag, so every field is sent, not only
      // the one that changed.
      request: { config: { ...config, ...next } },
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={`date-time-${property.id}`} className="text-sm font-normal">
          {t('includeTime')}
        </Label>
        <Switch
          id={`date-time-${property.id}`}
          checked={config.includeTime}
          onCheckedChange={(checked) => submit({ includeTime: checked })}
        />
      </div>
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={`date-range-${property.id}`} className="text-sm font-normal">
          {t('isRange')}
        </Label>
        <Switch
          id={`date-range-${property.id}`}
          checked={config.isRange}
          onCheckedChange={(checked) => submit({ isRange: checked })}
        />
      </div>
      <p className="text-xs text-muted-foreground">{t('rangeHint')}</p>
      {updateProperty.isError ? (
        <p role="alert" className="text-xs text-destructive-text">
          {updateProperty.error.message}
        </p>
      ) : null}
    </div>
  );
}
