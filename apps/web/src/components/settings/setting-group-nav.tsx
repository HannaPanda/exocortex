'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { cn, TabsList, TabsTrigger } from '@exocortex/ui';

import { useSettingGroupLabel } from '@/components/settings/setting-copy';

/**
 * The list of setting groups of the deployment's settings form.
 *
 * The form holds over a hundred rows, and a column that long is one nobody
 * reads to the end of. The groups the settings already have become the
 * navigation, one group on screen at a time. The workspace's settings used
 * the same list inside a group of the settings dialog until issue #374; they
 * are split over the dialog's own groups now, with a heading per settings
 * group, because tabs there were a third level.
 *
 * Both markers exist because the panel shows one group and the save button
 * covers all of them: an edit or a refusal in a group that is off screen would
 * otherwise be invisible. A refusal wins over a pending edit -- it is the one
 * that needs a hand.
 */
export function SettingGroupNav({
  groups,
  pending,
  invalid,
  testIdPrefix,
}: {
  groups: readonly string[];
  /** Groups holding an unsaved edit. */
  pending: ReadonlySet<string>;
  /** Groups holding a value the last save refused. */
  invalid: ReadonlySet<string>;
  testIdPrefix: string;
}) {
  const t = useTranslations('settings.groupNav');
  const groupLabel = useSettingGroupLabel();
  return (
    <TabsList
      className={cn(
        'h-auto w-full flex-row flex-wrap items-stretch gap-0.5 overflow-visible bg-transparent p-0',
        'md:w-52 md:shrink-0 md:flex-col',
      )}
    >
      {groups.map((group) => (
        <TabsTrigger
          key={group}
          value={group}
          data-testid={`${testIdPrefix}-${group}`}
          className="flex-none justify-start gap-2 py-1.5 ps-3 pe-2.5 text-sm"
        >
          <span className="truncate">{groupLabel(group)}</span>
          {invalid.has(group) ? (
            <span
              aria-label={t('rejected')}
              className="ms-auto size-1.5 shrink-0 rounded-full bg-destructive"
            />
          ) : pending.has(group) ? (
            <span
              aria-label={t('pending')}
              className="ms-auto size-1.5 shrink-0 rounded-full bg-primary"
            />
          ) : null}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}
