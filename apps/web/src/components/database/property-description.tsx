'use client';

import { InfoIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { DATABASE_PROPERTY_DESCRIPTION_MAX, type DatabaseProperty } from '@exocortex/contracts';
import {
  Button,
  DropdownMenuSeparator,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@exocortex/ui';

import { useUpdateDatabaseProperty } from '@/lib/api/database-queries';

/**
 * What a column is for (issue #341): a mark beside its name, a tooltip on its
 * header, the first line of its menu, and the popover that edits it.
 */

/** The small mark beside a column name that has a description. */
export function PropertyDescriptionMark({ propertyId }: { propertyId: string }) {
  return (
    <InfoIcon
      className="size-3 shrink-0 text-muted-foreground"
      aria-hidden
      data-testid={`property-description-marker-${propertyId}`}
    />
  );
}

/**
 * Puts the description on the header as a tooltip. Base UI composes the
 * tooltip's trigger onto the element it is given, so on the menu's trigger
 * hover and focus show the description and a click still opens the menu.
 */
export function WithPropertyDescription({
  description,
  propertyId,
  children,
}: {
  description: string | null;
  propertyId: string;
  children: React.ReactElement;
}) {
  if (description === null) return children;
  return (
    <Tooltip>
      <TooltipTrigger render={children} aria-description={description} />
      <TooltipContent
        className="max-w-72 whitespace-pre-line"
        data-testid={`property-description-tooltip-${propertyId}`}
      >
        {description}
      </TooltipContent>
    </Tooltip>
  );
}

/** The description as the first line of the column menu, readable on touch. */
export function PropertyDescriptionMenuText({
  description,
  propertyId,
}: {
  description: string | null;
  propertyId: string;
}) {
  if (description === null) return null;
  return (
    <>
      <p
        className="max-w-64 px-2 py-1.5 text-xs whitespace-pre-line text-muted-foreground"
        data-testid={`property-description-text-${propertyId}`}
      >
        {description}
      </p>
      <DropdownMenuSeparator />
    </>
  );
}

/**
 * Edits the description, opened from the column menu. Saved on the button or
 * with Ctrl+Enter; emptying the field removes the description.
 */
export function PropertyDescriptionPopover({
  documentId,
  property,
  open,
  onOpenChange,
}: {
  documentId: string;
  property: DatabaseProperty;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const updateProperty = useUpdateDatabaseProperty(documentId);
  const current = property.description ?? '';
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {/* Opened programmatically from the column menu, never clicked
          directly: a plain span anchor, as for the menu's other popovers. */}
      <PopoverTrigger render={<span />} nativeButton={false} />
      <PopoverContent align="start" className="w-80">
        <DescriptionForm
          key={current}
          initial={current}
          onSave={(next) => {
            if (next !== current) {
              updateProperty.mutate({
                propertyId: property.id,
                request: { description: next === '' ? null : next },
              });
            }
            onOpenChange(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function DescriptionForm({
  initial,
  onSave,
}: {
  initial: string;
  onSave: (description: string) => void;
}) {
  const t = useTranslations('database.propertyMenu');
  const [value, setValue] = React.useState(initial);
  const id = React.useId();
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(value.trim());
      }}
    >
      <Label htmlFor={id}>{t('descriptionLabel')}</Label>
      <Textarea
        id={id}
        autoFocus
        rows={3}
        maxLength={DATABASE_PROPERTY_DESCRIPTION_MAX}
        value={value}
        placeholder={t('descriptionPlaceholder')}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            onSave(value.trim());
          }
        }}
        data-testid="property-description-input"
      />
      <Button type="submit" size="sm" className="self-end" data-testid="property-description-save">
        {t('save')}
      </Button>
    </form>
  );
}
