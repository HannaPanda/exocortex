'use client';

import { useTranslations } from 'next-intl';

import { type StorageUsageFigures, type StorageUsageResponse } from '@exocortex/contracts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  Readout,
  SectionRule,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@exocortex/ui';

import { useAdminStorageUsage } from '@/lib/api/admin-queries';
import { formatBytes } from '@/lib/bytes';
import { useFormatter } from '@/lib/formatter';

type Formatter = ReturnType<typeof useFormatter>;

/** "12 · 3,4 MB": how many, and how large. */
function figures(value: StorageUsageFigures, format: Formatter): string {
  return `${format.number(value.count)} · ${formatBytes(value.bytes, format)}`;
}

function WorkspaceTable({ usage }: { usage: StorageUsageResponse }) {
  const t = useTranslations('admin.storage');
  const format = useFormatter();
  return (
    <Table narrow="list">
      <TableCaption>{t('caption')}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t('workspace')}</TableHead>
          <TableHead className="text-right">{t('files')}</TableHead>
          <TableHead className="text-right">{t('previews')}</TableHead>
          <TableHead className="text-right">{t('sum')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {usage.workspaces.map((workspace) => {
          const marks = [
            workspace.isMemory ? t('memory') : null,
            workspace.archived ? t('archived') : null,
          ].filter((mark): mark is string => mark !== null);
          const owners =
            workspace.owners.length === 0
              ? t('noOwner')
              : t('owners', { names: workspace.owners.map((owner) => owner.name).join(', ') });
          return (
            <TableRow key={workspace.workspaceId} data-testid="storage-workspace-row">
              <TableCell cell="title">
                <div className="font-medium">{workspace.name}</div>
                <div className="text-xs text-muted-foreground">
                  {[owners, ...marks].join(' · ')}
                </div>
              </TableCell>
              <TableCell label={t('files')} className="text-right tabular-nums">
                {figures(workspace.files, format)}
              </TableCell>
              <TableCell label={t('previews')} className="text-right tabular-nums">
                {figures(workspace.previews, format)}
              </TableCell>
              <TableCell label={t('sum')} className="text-right font-medium tabular-nums">
                {formatBytes(workspace.totalBytes, format)}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/**
 * The administration's storage page (issue #272, step 1b): how much of the
 * object storage each workspace occupies, largest first, with its owners.
 * The ground for sharing the cost (#262) and for a per-workspace limit.
 */
export function StorageReport() {
  const t = useTranslations('admin.storage');
  const format = useFormatter();
  const query = useAdminStorageUsage();

  if (query.isPending) {
    return <LoadingState label={t('loading')} variant="skeleton" rows={4} />;
  }
  if (query.isError) {
    return <ErrorState title={t('loadFailed')} onRetry={() => void query.refetch()} />;
  }

  const usage = query.data;
  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-3">
        <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          <Readout
            label={t('total')}
            value={formatBytes(usage.total.totalBytes, format)}
            tone="live"
            note={t('totalNote', {
              files: usage.total.files.count,
              filesSize: formatBytes(usage.total.files.bytes, format),
              previews: usage.total.previews.count,
              previewsSize: formatBytes(usage.total.previews.bytes, format),
            })}
            data-testid="storage-total"
          />
          <Readout label={t('workspaceCount')} value={format.number(usage.workspaces.length)} />
        </div>
        <p className="max-w-measure text-sm text-muted-foreground">{t('explanation')}</p>
      </section>

      <section className="space-y-2">
        <SectionRule>{t('byWorkspace')}</SectionRule>
        {usage.workspaces.length === 0 ? (
          <EmptyState title={t('emptyTitle')} description={t('emptyDescription')} />
        ) : (
          <WorkspaceTable usage={usage} />
        )}
      </section>
    </div>
  );
}
