'use client';

import {
  ChevronRightIcon,
  FileArchiveIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  TableIcon,
} from 'lucide-react';
import { type useTranslations } from 'next-intl';
import * as React from 'react';

import { type NotionImportEntry, type NotionImportEntryKind } from '@exocortex/contracts';
import { Button, Checkbox, LoadingState } from '@exocortex/ui';

import { useNotionImportEntries } from '@/lib/api/notion-import-queries';
import { formatBytes } from '@/lib/bytes';
import { useFormatter } from '@/lib/formatter';

type T = ReturnType<typeof useTranslations<'dialogs.notionImport'>>;

/** The export's tree in the preview, one level fetched at a time (issue #390). */
const KIND_ICON: Record<NotionImportEntryKind, React.ComponentType<{ className?: string }>> = {
  PAGE: FileTextIcon,
  FOLDER: FolderIcon,
  DATABASE: TableIcon,
  FILE: FileIcon,
  ARCHIVE: FileArchiveIcon,
};

export function EntryLevel({
  importId,
  parentId,
  depth,
  excluded,
  ancestorExcluded,
  onToggle,
  t,
}: {
  importId: string;
  parentId: string | null;
  depth: number;
  excluded: ReadonlySet<string>;
  ancestorExcluded: boolean;
  onToggle: (entryId: string, include: boolean) => void;
  t: T;
}) {
  const entries = useNotionImportEntries(importId, parentId, { enabled: true });
  if (entries.data === undefined) return <LoadingState className="py-2" />;
  return (
    <ul className="flex flex-col">
      {entries.data.entries.map((entry) => (
        <EntryRow
          key={entry.id}
          importId={importId}
          entry={entry}
          depth={depth}
          excluded={excluded}
          ancestorExcluded={ancestorExcluded}
          onToggle={onToggle}
          t={t}
        />
      ))}
      {entries.data.total > entries.data.entries.length ? (
        <li className="px-2 py-1 text-xs text-muted-foreground">
          {t('more', { count: entries.data.total - entries.data.entries.length })}
        </li>
      ) : null}
    </ul>
  );
}

function EntryRow({
  importId,
  entry,
  depth,
  excluded,
  ancestorExcluded,
  onToggle,
  t,
}: {
  importId: string;
  entry: NotionImportEntry;
  depth: number;
  excluded: ReadonlySet<string>;
  ancestorExcluded: boolean;
  onToggle: (entryId: string, include: boolean) => void;
  t: T;
}) {
  const format = useFormatter();
  const [expanded, setExpanded] = React.useState(false);
  const own = excluded.has(entry.id);
  const included = entry.importable && !own && !ancestorExcluded;
  const Icon = KIND_ICON[entry.kind];
  const counts =
    entry.childCount === 0
      ? formatBytes(entry.subtree.bytes, format)
      : t('subtree', {
          pages: entry.subtree.pages,
          size: formatBytes(entry.subtree.bytes, format),
        });

  return (
    <li>
      <div
        className="flex min-h-8 items-center gap-2 rounded-sm px-1 text-sm hover:bg-muted"
        style={{ paddingInlineStart: `${depth * 1.25 + 0.25}rem` }}
      >
        {entry.childCount > 0 ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={expanded ? t('collapse') : t('expand')}
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronRightIcon
              className={
                expanded
                  ? 'rotate-90 transition-transform motion-reduce:transition-none'
                  : 'transition-transform motion-reduce:transition-none'
              }
            />
          </Button>
        ) : (
          <span className="size-7 shrink-0" aria-hidden />
        )}
        {/* One hit target, and the name is the box's name: the words tick it too. */}
        <label className="flex min-h-8 min-w-0 flex-1 items-center gap-2">
          <Checkbox
            checked={included}
            disabled={!entry.importable || ancestorExcluded}
            data-testid="notion-import-entry-checkbox"
            onCheckedChange={(checked) => onToggle(entry.id, checked)}
          />
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate" title={entry.path}>
            {entry.title}
          </span>
        </label>
        {entry.importable ? null : (
          <span className="shrink-0 text-xs text-muted-foreground">{t('closedArchive')}</span>
        )}
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{counts}</span>
      </div>
      {/* An inner archive that stayed closed says why, and what to do about it. */}
      {entry.importable || entry.errorCode === null ? null : (
        <p
          className="pb-1 text-xs text-muted-foreground"
          style={{ paddingInlineStart: `${depth * 1.25 + 4.25}rem` }}
          data-testid="notion-import-entry-note"
        >
          {t(`error.${entry.errorCode}`)}
        </p>
      )}
      {expanded ? (
        <EntryLevel
          importId={importId}
          parentId={entry.id}
          depth={depth + 1}
          excluded={excluded}
          ancestorExcluded={ancestorExcluded || own}
          onToggle={onToggle}
          t={t}
        />
      ) : null}
    </li>
  );
}
