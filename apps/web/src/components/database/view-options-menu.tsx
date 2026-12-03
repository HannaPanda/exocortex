'use client';

import { MoveHorizontalIcon, Settings2Icon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DatabaseProperty, type DatabaseView } from '@exocortex/contracts';
import {
  Button,
  Checkbox,
  cn,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@exocortex/ui';

import {
  useUpdateDatabaseView,
  useUpdateDatabaseViewColumnWidths,
} from '@/lib/api/database-queries';

import { databaseFrameOf, findViewTable, fitAllColumnWidths } from './column-fit';
import {
  ROW_HEIGHTS,
  rowHeightOf,
  showRowIconsOf,
  toggleColumnVisibility,
  visibleTableProperties,
} from './table-columns';

interface ViewOptionsMenuProps {
  documentId: string;
  view: DatabaseView;
  properties: DatabaseProperty[];
}

/**
 * Density, column visibility and the row icons of a table view.
 *
 * Both settings live in `view.config`, so two views of the same database can
 * disagree: a wide working table with every column, and a compact overview
 * with four. Hiding a column never touches the property or its values.
 *
 * Fitting every column (issue #333) is the column menu's "fit width" for all
 * visible columns at once, measured on the table as it is rendered and stored
 * like dragged widths. It is a one-off: a column does not keep following its
 * content afterwards, exactly as after a double-click on its divider.
 */
export function ViewOptionsMenu({ documentId, view, properties }: ViewOptionsMenuProps) {
  const t = useTranslations('database.viewOptions');
  const updateView = useUpdateDatabaseView(documentId);
  const rowHeight = rowHeightOf(view);
  const visibleIds = new Set(visibleTableProperties(view, properties).map((entry) => entry.id));
  const updateColumnWidths = useUpdateDatabaseViewColumnWidths(documentId, view.id);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const rowIconsId = React.useId();

  const fitAllWidths = (): void => {
    const table = findViewTable(databaseFrameOf(triggerRef.current), view.id);
    if (table === null) return;
    updateColumnWidths(fitAllColumnWidths(table, view.config.columnWidths ?? {}));
  };

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button ref={triggerRef} variant="ghost" size="sm" data-testid="view-options">
            <Settings2Icon /> {t('trigger')}
          </Button>
        }
      />
      <PopoverContent align="start" className="w-64 p-2">
        <p className="px-1 pb-1 text-xs font-medium text-muted-foreground">{t('rowHeight')}</p>
        <div className="flex gap-1" role="group" aria-label={t('rowHeight')}>
          {ROW_HEIGHTS.map((height) => (
            <Button
              key={height}
              size="sm"
              variant={height === rowHeight ? 'default' : 'outline'}
              className="flex-1"
              data-testid={`row-height-${height}`}
              onClick={() =>
                updateView.mutate({ viewId: view.id, request: { config: { rowHeight: height } } })
              }
            >
              {t(`rowHeights.${height}`)}
            </Button>
          ))}
        </div>

        <Button
          variant="ghost"
          size="sm"
          className="mt-2 w-full justify-start"
          title={t('fitAllWidthsHint')}
          data-testid="fit-all-column-widths"
          onClick={fitAllWidths}
        >
          <MoveHorizontalIcon /> {t('fitAllWidths')}
        </Button>

        <div className="mt-1 flex items-center gap-2 rounded-sm px-1 py-1 hover:bg-accent">
          <Checkbox
            id={rowIconsId}
            checked={showRowIconsOf(view)}
            data-testid="show-row-icons"
            onCheckedChange={(checked) =>
              updateView.mutate({
                viewId: view.id,
                request: { config: { showRowIcons: checked === true } },
              })
            }
          />
          <Label htmlFor={rowIconsId} className="min-w-0 flex-1 text-sm font-normal">
            {t('showRowIcons')}
          </Label>
        </div>

        <p className="px-1 pt-3 pb-1 text-xs font-medium text-muted-foreground">{t('columns')}</p>
        <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
          {properties.length === 0 ? (
            <p className="px-1 text-xs text-muted-foreground">{t('noProperties')}</p>
          ) : null}
          {properties.map((property) => {
            const checkboxId = `column-visible-${property.id}`;
            return (
              <div
                key={property.id}
                className="flex items-center gap-2 rounded-sm px-1 py-1 hover:bg-accent"
              >
                <Checkbox
                  id={checkboxId}
                  checked={visibleIds.has(property.id)}
                  onCheckedChange={() =>
                    updateView.mutate({
                      viewId: view.id,
                      request: {
                        config: {
                          visibleProperties: toggleColumnVisibility(view, properties, property.id),
                        },
                      },
                    })
                  }
                />
                <Label
                  htmlFor={checkboxId}
                  className={cn('min-w-0 flex-1 truncate text-sm font-normal')}
                >
                  {property.name}
                </Label>
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
