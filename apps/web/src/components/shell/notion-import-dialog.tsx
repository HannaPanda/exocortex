'use client';

import { UploadIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { z } from 'zod';

import { type NotionImport } from '@exocortex/contracts';
import {
  Badge,
  Button,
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

import { useDestructiveConfirmDialog } from '@/components/editor/destructive-confirm';
import { FileFilter, parseMegabytes } from '@/components/shell/notion-import-file-filter';
import { EntryLevel } from '@/components/shell/notion-import-tree';
import { uploadAttachment } from '@/lib/api/attachment-queries';
import { ApiError } from '@/lib/api/client';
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

/** `Part-2` before `Part-10`: the order Notion numbered the parts in. */
const PART_ORDER = new Intl.Collator('en', { numeric: true });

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

  /**
   * Notion splits a large export into `…-Part-1.zip`, `…-Part-2.zip` and on:
   * all of them go up, in name order, and become one import (stage 4).
   */
  const upload = async (chosen: readonly File[]): Promise<void> => {
    const files = [...chosen].sort((left, right) => PART_ORDER.compare(left.name, right.name));
    const total = files.reduce((sum, file) => sum + file.size, 0) || 1;
    setFailed(false);
    setShare(0);
    try {
      const ids: string[] = [];
      let done = 0;
      for (const file of files) {
        const attachment = await uploadAttachment({
          workspaceId,
          documentId,
          file,
          onProgress: (part) => setShare((done + part * file.size) / total),
        });
        done += file.size;
        ids.push(attachment.id);
      }
      const [first, ...more] = ids;
      if (first === undefined) return;
      const created = await create.mutateAsync({
        attachmentId: first,
        ...(more.length > 0 ? { additionalAttachmentIds: more } : {}),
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
        multiple
        className="sr-only"
        data-testid="notion-import-file"
        aria-label={t('chooseFile')}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          if (files.length > 0) void upload(files);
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
      <p className="text-xs text-muted-foreground">{t('partsHint')}</p>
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
                  <span className="min-w-0 flex-1 truncate">
                    <SourceName item={item} t={t} />
                  </span>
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

/** The export's file, or its first part and how many more there are. */
function SourceName({ item, t }: { item: NotionImport; t: T }) {
  if (item.parts.length <= 1) return item.source.filename;
  return t('sourceParts', { filename: item.source.filename, more: item.parts.length - 1 });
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
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          <SourceName item={item} t={t} />
        </span>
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
  const [excludedTypes, setExcludedTypes] = React.useState<ReadonlySet<string>>(new Set());
  const [maxFileMegabytes, setMaxFileMegabytes] = React.useState('');
  const confirmDialog = useDestructiveConfirmDialog();
  const maxFileBytes = parseMegabytes(maxFileMegabytes);

  const toggleType = (extension: string, include: boolean): void => {
    setExcludedTypes((current) => {
      const next = new Set(current);
      if (include) next.delete(extension);
      else next.add(extension);
      return next;
    });
  };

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
      {item.fileTypes.length > 0 ? (
        <FileFilter
          item={item}
          excludedTypes={excludedTypes}
          onToggleType={toggleType}
          maxFileMegabytes={maxFileMegabytes}
          onMaxFileMegabytes={setMaxFileMegabytes}
          t={t}
        />
      ) : null}
      <ActionFailed error={start.error ?? cancel.error} t={t} />
      {confirmDialog.element}
      <DialogFooter>
        <Button variant="ghost" onClick={onBack}>
          {t('back')}
        </Button>
        <Button
          variant="outline"
          disabled={cancel.isPending}
          onClick={() => {
            void confirmDialog
              .confirm({
                title: t('discardTitle'),
                description: t('discardDescription'),
                confirmLabel: t('discard'),
              })
              .then((confirmed) => {
                if (confirmed) cancel.mutate(item.id, { onSuccess: onBack });
              });
          }}
        >
          {t('discard')}
        </Button>
        <Button
          data-testid="notion-import-start"
          disabled={start.isPending || rootTitle.trim() === '' || maxFileBytes === 'invalid'}
          onClick={() =>
            start.mutate({
              importId: item.id,
              request: {
                excludeEntryIds: [...excluded],
                rootTitle: rootTitle.trim(),
                ...(excludedTypes.size > 0 ? { excludeFileExtensions: [...excludedTypes] } : {}),
                ...(typeof maxFileBytes === 'number' ? { maxFileBytes } : {}),
              },
            })
          }
        >
          {t('start')}
        </Button>
      </DialogFooter>
    </>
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
      <ActionFailed error={cancel.error ?? retry.error} t={t} />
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

const storageLimitDetails = z.object({
  limitBytes: z.number(),
  usedBytes: z.number(),
  requestedBytes: z.number(),
});

/**
 * A start, cancel or retry the API refused: said where the buttons are, not
 * swallowed. A start the storage limit refuses (issue #272, step 1c) says by
 * how much, so the person knows how many files to leave out.
 */
function ActionFailed({ error, t }: { error: Error | null; t: T }) {
  const format = useFormatter();
  if (error === null) return null;
  const storage =
    error instanceof ApiError && error.code === 'storage_limit_reached'
      ? storageLimitDetails.safeParse(error.details)
      : null;
  return (
    <p className="text-sm text-destructive" role="alert" data-testid="notion-import-action-failed">
      {storage?.success === true
        ? t('storageFull', {
            needed: formatBytes(storage.data.requestedBytes, format),
            free: formatBytes(
              Math.max(0, storage.data.limitBytes - storage.data.usedBytes),
              format,
            ),
            limit: formatBytes(storage.data.limitBytes, format),
          })
        : t('actionFailed')}
    </p>
  );
}
