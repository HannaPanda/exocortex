'use client';

import { FilterIcon, XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type DatabaseFilterCondition,
  type DatabaseFilterOperator,
  type DatabaseProperty,
  type DatabaseView,
  type WorkspacePerson,
} from '@exocortex/contracts';
import {
  Badge,
  Button,
  DatePicker,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@exocortex/ui';

import { useUpdateDatabaseView, useUpdateDatabaseViewSorts } from '@/lib/api/database-queries';
import { useWorkspacePeople } from '@/lib/api/workspace-queries';

import { CalendarOptionsMenu } from './calendar-options-menu';
import { operatorsForType, useFilterWording } from './property-types';
import { SortEditor } from './sort-editor';
import { sortableColumns } from './sort-rules';
import { ViewOptionsMenu } from './view-options-menu';

interface FilterSortBarProps {
  documentId: string;
  workspaceId: string;
  view: DatabaseView;
  properties: DatabaseProperty[];
  readOnly: boolean;
}

function propertyName(properties: DatabaseProperty[], propertyId: string): string {
  return properties.find((property) => property.id === propertyId)?.name ?? '?';
}

/** Flat AND-only conditions: this bar builds `{combinator:'and', conditions: [...leaves]}`, never nested groups. */
function leafConditions(view: DatabaseView): DatabaseFilterCondition[] {
  return view.filters.conditions.filter(
    (entry): entry is DatabaseFilterCondition => 'propertyId' in entry,
  );
}

export function FilterSortBar({
  documentId,
  workspaceId,
  view,
  properties,
  readOnly,
}: FilterSortBarProps) {
  const t = useTranslations('database.filters');
  const tTable = useTranslations('database.table');
  // A Person filter names members rather than account ids (issue #314).
  const people = useWorkspacePeople(workspaceId).members;
  const wording = useFilterWording(people);
  const updateView = useUpdateDatabaseView(documentId);
  const updateSorts = useUpdateDatabaseViewSorts(documentId, view.id);
  const conditions = leafConditions(view);
  // The row's name sorts too (issue #296), so a database without a single
  // property still has something to order by.
  const columns = sortableColumns(tTable('nameColumn'), properties);

  const removeCondition = (index: number) => {
    const next = conditions.filter((_, entryIndex) => entryIndex !== index);
    updateView.mutate({
      viewId: view.id,
      request: { filters: { combinator: 'and', conditions: next } },
    });
  };

  const addCondition = (condition: DatabaseFilterCondition) => {
    updateView.mutate({
      viewId: view.id,
      request: { filters: { combinator: 'and', conditions: [...conditions, condition] } },
    });
  };

  if (readOnly && conditions.length === 0 && view.sorts.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5">
      {conditions.map((condition, index) => (
        <Badge key={`${condition.propertyId}-${index}`} variant="secondary" className="gap-1">
          {propertyName(properties, condition.propertyId)} {wording.operator(condition.operator)}
          {condition.value !== undefined
            ? ` ${wording.valueLabel(
                properties.find((property) => property.id === condition.propertyId),
                condition.value,
              )}`
            : ''}
          {readOnly ? null : (
            <button
              type="button"
              aria-label={t('removeFilter')}
              onClick={() => removeCondition(index)}
            >
              <XIcon className="size-3" />
            </button>
          )}
        </Badge>
      ))}
      {readOnly ? (
        <SortEditor sorts={view.sorts} columns={columns} readOnly onChange={updateSorts} />
      ) : (
        <>
          <AddFilterPopover properties={properties} people={people} onAdd={addCondition} />
          <SortEditor
            sorts={view.sorts}
            columns={columns}
            readOnly={false}
            onChange={updateSorts}
          />
          {/* Row height and column visibility only describe a table; a
              calendar has its date and colour columns instead (#408). */}
          {view.type === 'TABLE' ? (
            <ViewOptionsMenu documentId={documentId} view={view} properties={properties} />
          ) : null}
          {view.type === 'CALENDAR' ? (
            <CalendarOptionsMenu documentId={documentId} view={view} properties={properties} />
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * A closed value set is offered as a dropdown, so it must start on a real
 * choice: an empty string would show an empty trigger and submit an id that
 * matches nothing. Free-text properties keep starting empty.
 */
function defaultFilterValue(
  property: DatabaseProperty | undefined,
  choices: (property: DatabaseProperty) => { value: string }[],
): string {
  if (property === undefined) return '';
  return choices(property)[0]?.value ?? '';
}

function AddFilterPopover({
  properties,
  people,
  onAdd,
}: {
  properties: DatabaseProperty[];
  people: readonly WorkspacePerson[] | null;
  onAdd: (condition: DatabaseFilterCondition) => void;
}) {
  const t = useTranslations('database.filters');
  const wording = useFilterWording(people);
  const [open, setOpen] = React.useState(false);
  const [propertyId, setPropertyId] = React.useState(properties[0]?.id ?? '');
  const property = properties.find((entry) => entry.id === propertyId) ?? properties[0];
  const operators = property === undefined ? [] : operatorsForType(property.type);
  const [operator, setOperator] = React.useState<DatabaseFilterOperator>(operators[0] ?? 'equals');
  const [value, setValue] = React.useState(() =>
    defaultFilterValue(properties[0], wording.choices),
  );

  if (property === undefined) return null;
  const needsValue = operator !== 'is_empty' && operator !== 'is_not_empty';
  const choices = wording.choices(property);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="sm" data-testid="add-filter">
            <FilterIcon /> {t('filter')}
          </Button>
        }
      />
      <PopoverContent align="start" className="w-72">
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const parsedValue: DatabaseFilterCondition['value'] = !needsValue
              ? undefined
              : property.type === 'NUMBER'
                ? Number(value)
                : property.type === 'CHECKBOX'
                  ? value === 'true'
                  : value;
            onAdd({ propertyId: property.id, operator, value: parsedValue });
            setOpen(false);
            setValue(defaultFilterValue(property, wording.choices));
          }}
        >
          <Select
            value={propertyId}
            onValueChange={(next) => {
              const id = next ?? '';
              setPropertyId(id);
              // Reset here, in the handler that caused the change, rather
              // than in an effect watching `property.type`: the available
              // operators depend on the newly selected property's type, and
              // the old operator may no longer be valid for it.
              const nextProperty = properties.find((entry) => entry.id === id);
              setOperator(operatorsForType(nextProperty?.type ?? 'TEXT')[0] ?? 'equals');
              setValue(defaultFilterValue(nextProperty, wording.choices));
            }}
          >
            <SelectTrigger className="w-full" data-testid="filter-property">
              {/* Base UI renders the raw value without a render function, and a
                  property's value is its id. */}
              <SelectValue>{() => property.name}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {properties.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={operator}
            onValueChange={(next) => setOperator(next as DatabaseFilterOperator)}
          >
            <SelectTrigger className="w-full" data-testid="filter-operator">
              <SelectValue>{() => wording.operator(operator)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {operators.map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {wording.operator(entry)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!needsValue ? null : choices.length > 0 ? (
            <Select value={value} onValueChange={(next) => setValue(next ?? '')}>
              <SelectTrigger className="w-full" data-testid="filter-value">
                <SelectValue>
                  {() => choices.find((choice) => choice.value === value)?.label ?? value}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {choices.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>
                    {choice.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : property.type === 'DATE' ? (
            <DatePicker
              aria-label={t('value')}
              data-testid="filter-value"
              value={value.length === 0 ? null : value}
              onChange={(day) => setValue(day ?? '')}
            />
          ) : (
            <Input
              autoFocus
              type={property.type === 'NUMBER' ? 'number' : 'text'}
              value={value}
              placeholder={t('value')}
              data-testid="filter-value"
              onChange={(event) => setValue(event.target.value)}
            />
          )}
          <Button type="submit" size="sm">
            {t('addFilter')}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
