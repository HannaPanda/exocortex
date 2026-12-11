'use client';

import {
  ChevronRightIcon,
  FileArchiveIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  TableIcon,
  UploadIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type NotionImport,
  type NotionImportEntry,
  type NotionImportEntryKind,
} from '@exocortex/contracts';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  LoadingState,
  Progress,
} from '@exocortex/ui';

import { uploadAttachment } from '@/lib/api/attachment-queries';
import {
  isNotionImportActive,
  useCancelNotionImport,
  useCreateNotionImport,
  useNotionImport,
  useNotionImportEntries,
  useNotionImports,
  useRetryNotionImport,
  useStartNotionImport,
} from '@/lib/api/notion-import-queries';
import { formatBytes } from '@/lib/bytes';
import { useFormatter } from '@/lib/formatter';

type T = ReturnType<typeof useTranslations<'dialogs.notionImport'>>;

const KIND_ICON: Record<NotionImportEntryKind, React.ComponentType<{ className?: string }>> = {
  PAGE: FileTextIcon,
  FOLDER: FolderIcon,
  DATABASE: TableIcon,
  FILE: FileIcon,
  ARCHIVE: FileArchiveIcon,
};

/**
 * Importing a Notion export below the open page (issue #390, ADR-115).
 *
 * One dialog for the whole loop: choose the ZIP (it goes up like any file,
 * in parts when it is large), wait while the worker reads it, look at the
 * tree and leave out what should stay behind, start, watch the progress,
 * read what failed and go on. Opened again later it lists the person's
 * imports, so an import that runs for hours is found where it was started.
 */
export function NotionImportDialog({
  workspaceId,
  documentId,
  open,
  onOpenChange,
}: {
  workspaceId: string;
  /** The page the import lands under. */
  documentId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('dialogs.notionImport');
  const [importId, setImportId] = React.useState<string | null>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" data-testid="notion-import-dialog">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        {importId === null ? (
          <ImportStart
            workspaceId={workspaceId}
            documentId={documentId}
            open={open}
            onImport={setImportId}
            t={t}
          />
        ) : (
          <ImportDetail
            workspaceId={workspaceId}
            importId={importId}
            onBack={() => setImportId(null)}
            onClose={() => onOpenChange(false)}
            t={t}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ImportStart({
  workspaceId,
  documentId,
  open,
  onImport,
  t,
}: {
  workspaceId: string;
  documentId: string;
  open: boolean;
  onImport: (importId: string) => void;
  t: T;
}) {
  const format = useFormatter();
  const imports = useNotionImports(workspaceId, open);
  const create = useCreateNotionImport(workspaceId);
  const input = React.useRef<HTMLInputElement>(null);
  const [share, setShare] = React.useState<number | null>(null);
  const [failed, setFailed] = React.useState(false);

  const upload = async (file: File): Promise<void> => {
    setFailed(false);
    setShare(0);
    try {
      const attachment = await uploadAttachment({
        workspaceId,
        documentId,
        file,
        onProgress: setShare,
      });
      const created = await create.mutateAsync({
        attachmentId: attachment.id,
        targetDocumentId: documentId,
      });
      onImport(created.id);
    } catch {
      setFailed(true);
    } finally {
      setShare(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <input
        ref={input}
        type="file"
        accept=".zip,application/zip"
        className="sr-only"
        data-testid="notion-import-file"
        aria-label={t('chooseFile')}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file !== undefined) void upload(file);
        }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={share !== null} onClick={() => input.current?.click()}>
          <UploadIcon /> {t('chooseFile')}
        </Button>
        {share === null ? null : (
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {t('uploading', { percent: format.number(share, { style: 'percent' }) })}
          </span>
        )}
      </div>
      {share === null ? null : (
        <Progress
          value={share * 100}
          label={t('uploading', { percent: format.number(share, { style: 'percent' }) })}
        />
      )}
      {failed ? (
        <p className="text-sm text-destructive" role="alert">
          {t('uploadFailed')}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">{t('laterStages')}</p>

      {(imports.data?.imports.length ?? 0) === 0 ? null : (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t('recent')}</h3>
          <ul className="flex flex-col divide-y rounded-md border">
            {imports.data?.imports.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  data-testid="notion-import-row"
                  onClick={() => onImport(item.id)}
                >
                  <span className="min-w-0 flex-1 truncate">{item.source.filename}</span>
                  <span className="text-xs text-muted-foreground">
                    {format.dateTime(new Date(item.createdAt), { dateStyle: 'medium' })}
                  </span>
                  <StatusBadge status={item.status} t={t} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function StatusBadge({ status, t }: { status: NotionImport['status']; t: T }) {
  const variant =
    status === 'FAILED' ? 'destructive' : status === 'COMPLETED' ? 'secondary' : 'outline';
  return (
    <Badge variant={variant} data-testid="notion-import-status">
      {t(`status.${status}`)}
    </Badge>
  );
}

function ImportDetail({
  workspaceId,
  importId,
  onBack,
  onClose,
  t,
}: {
  workspaceId: string;
  importId: string;
  onBack: () => void;
  onClose: () => void;
  t: T;
}) {
  const query = useNotionImport(importId);
  const item = query.data;
  if (item === undefined) return <LoadingState />;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.source.filename}</span>
        <StatusBadge status={item.status} t={t} />
      </div>
      {item.status === 'ANALYZING' ? (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {t('analyzing')}
        </p>
      ) : null}
      {item.analyzedAt === null ? null : <Summary item={item} t={t} />}
      {item.errorCode === null ? null : (
        <p className="text-sm text-destructive" role="alert">
          {t(`error.${item.errorCode}`)}
        </p>
      )}
      {item.status === 'READY' ? (
        <ReadyToStart workspaceId={workspaceId} item={item} onBack={onBack} t={t} />
      ) : (
        <Running workspaceId={workspaceId} item={item} onBack={onBack} onClose={onClose} t={t} />
      )}
    </div>
  );
}

function Summary({ item, t }: { item: NotionImport; t: T }) {
  const format = useFormatter();
  return (
    <p className="text-sm" data-testid="notion-import-summary">
      {t('summary', {
        pages: item.counts.pages,
        databases: item.counts.databases,
        files: item.counts.files + item.counts.archives,
        size: formatBytes(item.counts.bytes, format),
      })}
    </p>
  );
}

function ReadyToStart({
  workspaceId,
  item,
  onBack,
  t,
}: {
  workspaceId: string;
  item: NotionImport;
  onBack: () => void;
  t: T;
}) {
  const format = useFormatter();
  const start = useStartNotionImport(workspaceId);
  const cancel = useCancelNotionImport(workspaceId);
  const [excluded, setExcluded] = React.useState<ReadonlySet<string>>(new Set());
  const defaultTitle = t('rootTitleDefault', {
    date: format.dateTime(new Date(), { dateStyle: 'medium' }),
  });
  const [rootTitle, setRootTitle] = React.useState(defaultTitle);

  const toggle = (entryId: string, include: boolean): void => {
    setExcluded((current) => {
      const next = new Set(current);
      if (include) next.delete(entryId);
      else next.add(entryId);
      return next;
    });
  };

  return (
    <>
      <p className="text-xs text-muted-foreground">{t('laterStages')}</p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="notion-import-root-title">{t('rootTitle')}</Label>
        <Input
          id="notion-import-root-title"
          name="notion-import-root-title"
          autoComplete="off"
          value={rootTitle}
          maxLength={200}
          onChange={(event) => setRootTitle(event.target.value)}
        />
      </div>
      <section className="flex min-w-0 flex-col gap-1">
        <h3 className="text-sm font-medium">{t('tree')}</h3>
        <p className="text-xs text-muted-foreground">{t('treeHint')}</p>
        <div
          className="max-h-80 overflow-y-auto overscroll-contain rounded-md border p-1"
          role="group"
          aria-label={t('tree')}
          data-testid="notion-import-tree"
        >
          <EntryLevel
            importId={item.id}
            parentId={null}
            depth={0}
            excluded={excluded}
            ancestorExcluded={false}
            onToggle={toggle}
            t={t}
          />
        </div>
      </section>
      <ActionFailed failed={start.isError || cancel.isError} t={t} />
      <DialogFooter>
        <Button variant="ghost" onClick={onBack}>
          {t('back')}
        </Button>
        <Button
          variant="outline"
          disabled={cancel.isPending}
          onClick={() => cancel.mutate(item.id, { onSuccess: onBack })}
        >
          {t('discard')}
        </Button>
        <Button
          data-testid="notion-import-start"
          disabled={start.isPending || rootTitle.trim() === ''}
          onClick={() =>
            start.mutate({
              importId: item.id,
              request: { excludeEntryIds: [...excluded], rootTitle: rootTitle.trim() },
            })
          }
        >
          {t('start')}
        </Button>
      </DialogFooter>
    </>
  );
}

function EntryLevel({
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
        {/* One hit target: the name ticks the box as well as the box itself. */}
        <label className="flex min-h-8 min-w-0 flex-1 items-center gap-2">
          <Checkbox
            checked={included}
            disabled={!entry.importable || ancestorExcluded}
            aria-label={entry.title}
            data-testid="notion-import-entry-checkbox"
            onCheckedChange={(checked) => onToggle(entry.id, checked)}
          />
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate" title={entry.path}>
            {entry.title}
          </span>
        </label>
        {entry.importable ? null : (
          <span className="shrink-0 text-xs text-muted-foreground">{t('laterKind')}</span>
        )}
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{counts}</span>
      </div>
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

function Running({
  workspaceId,
  item,
  onBack,
  onClose,
  t,
}: {
  workspaceId: string;
  item: NotionImport;
  onBack: () => void;
  onClose: () => void;
  t: T;
}) {
  const format = useFormatter();
  const cancel = useCancelNotionImport(workspaceId);
  const retry = useRetryNotionImport(workspaceId);
  const active = isNotionImportActive(item.status);
  const { planned, imported, failed, skipped } = item.progress;
  const done = imported + failed;
  const errors = useNotionImportEntries(item.id, null, {
    enabled: !active && failed > 0,
    status: 'FAILED',
  });
  const canRetry =
    !active &&
    (item.status !== 'COMPLETED' || failed > 0) &&
    !(item.status === 'CANCELLED' && item.startedAt === null && item.analyzedAt !== null);

  return (
    <>
      {item.startedAt === null && item.status !== 'QUEUED' ? null : (
        <div className="flex flex-col gap-2" data-testid="notion-import-progress">
          <Progress
            value={planned === 0 ? 100 : (done / planned) * 100}
            label={t('progressLabel')}
          />
          <p className="text-sm" aria-live="polite">
            {t('progress', {
              done: format.number(imported),
              planned: format.number(planned),
              failed,
              skipped,
            })}
          </p>
          {item.cancelRequested && item.status === 'RUNNING' ? (
            <p className="text-xs text-muted-foreground">{t('cancelRequested')}</p>
          ) : null}
        </div>
      )}
      {errors.data === undefined || errors.data.entries.length === 0 ? null : (
        <section className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{t('errors')}</h3>
          <ul
            className="max-h-48 overflow-y-auto rounded-md border text-sm"
            data-testid="notion-import-errors"
          >
            {errors.data.entries.map((entry) => (
              <li key={entry.id} className="flex flex-col px-3 py-1.5">
                <span className="truncate" title={entry.path}>
                  {entry.title}
                </span>
                <span className="text-xs text-muted-foreground">
                  {t(`error.${entry.errorCode ?? 'internal'}`)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ActionFailed failed={cancel.isError || retry.isError} t={t} />
      <DialogFooter>
        <Button variant="ghost" onClick={onBack}>
          {t('back')}
        </Button>
        {item.rootDocumentId === null ? null : (
          <Button
            variant="outline"
            render={
              <Link
                href={`/arbeitsbereich/${workspaceId}/seite/${item.rootDocumentId}`}
                onClick={onClose}
              />
            }
            data-testid="notion-import-open-root"
          >
            {t('openRoot')}
          </Button>
        )}
        {active ? (
          <Button
            variant="outline"
            disabled={cancel.isPending || item.cancelRequested}
            data-testid="notion-import-cancel"
            onClick={() => cancel.mutate(item.id)}
          >
            {t('cancel')}
          </Button>
        ) : null}
        {canRetry ? (
          <Button
            disabled={retry.isPending}
            data-testid="notion-import-retry"
            onClick={() => retry.mutate(item.id)}
          >
            {t('retry')}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}

/** A start, cancel or retry the API refused: said where the buttons are, not swallowed. */
function ActionFailed({ failed, t }: { failed: boolean; t: T }) {
  if (!failed) return null;
  return (
    <p className="text-sm text-destructive" role="alert">
      {t('actionFailed')}
    </p>
  );
}
