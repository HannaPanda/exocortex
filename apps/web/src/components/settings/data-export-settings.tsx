'use client';

import { DownloadIcon, PackageIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { type AccountExport } from '@exocortex/contracts';
import { Alert, AlertDescription, Badge, Button, EmptyState, LoadingState } from '@exocortex/ui';

import { ApiError } from '@/lib/api/client';
import {
  isExportInProgress,
  useDataExports,
  useStartDataExport,
} from '@/lib/api/data-export-queries';
import { messageForCode } from '@/lib/api/error-messages';
import { formatBytes } from '@/lib/bytes';
import { useFormatter } from '@/lib/formatter';

/**
 * "Meine Daten" in the settings dialog (issue #150, ADR-128): the export of
 * one's own data. One button starts it, the list below shows how far each
 * one got and offers the archive while it can still be downloaded. What the
 * archive holds and what it leaves out is said above the button, because
 * that is the question somebody asking for their data has.
 */
export function DataExportSettings() {
  const t = useTranslations('account.dataExport');
  const query = useDataExports();
  const start = useStartDataExport();

  const exports = query.data?.exports ?? [];
  const running = exports.some(isExportInProgress);
  const remaining = query.data?.remainingToday ?? 0;
  const failure =
    start.error === null
      ? null
      : messageForCode(start.error instanceof ApiError ? start.error.code : undefined);

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3" aria-labelledby="data-export-heading">
        <h2 id="data-export-heading" className="text-sm font-semibold">
          {t('title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('contains')}</p>
        <p className="text-sm text-muted-foreground">{t('excludes')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            onClick={() => start.mutate()}
            disabled={start.isPending || running || query.data === undefined || remaining === 0}
            data-testid="data-export-start"
          >
            <PackageIcon className="size-4" /> {t('start')}
          </Button>
          {query.data === undefined ? null : (
            <span className="text-xs text-muted-foreground">
              {running ? t('runningHint') : t('remaining', { count: remaining })}
            </span>
          )}
        </div>
        {failure === null ? null : (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="data-export-list-heading">
        <h2 id="data-export-list-heading" className="text-sm font-semibold">
          {t('listTitle')}
        </h2>
        {query.isPending ? (
          <LoadingState label={t('loading')} variant="skeleton" rows={2} />
        ) : exports.length === 0 ? (
          <EmptyState
            icon={PackageIcon}
            title={t('emptyTitle')}
            description={t('emptyDescription')}
            className="rounded-lg border border-dashed border-border"
          />
        ) : (
          <ul className="flex flex-col gap-2" aria-live="polite">
            {exports.map((entry) => (
              <ExportRow key={entry.id} entry={entry} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

const DATE_TIME = {
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
} as const;

function ExportRow({ entry }: { entry: AccountExport }) {
  const t = useTranslations('account.dataExport');
  const format = useFormatter();
  const requested = format.dateTime(new Date(entry.requestedAt), DATE_TIME);

  let detail: string;
  if (entry.status === 'ready') {
    detail = t('readyDetail', {
      size: formatBytes(entry.byteSize ?? 0, format),
      until: format.dateTime(new Date(entry.expiresAt ?? entry.requestedAt), DATE_TIME),
    });
  } else if (entry.status === 'failed') {
    detail = t(`errors.${entry.errorCode === 'too_large' ? 'too_large' : 'other'}`);
  } else {
    detail = t(`statusDetail.${entry.status}`);
  }

  return (
    <li
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3"
      data-testid="data-export"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{t('requestedAt', { date: requested })}</span>
          <Badge variant={entry.status === 'failed' ? 'destructive' : 'muted'}>
            {t(`status.${entry.status}`)}
          </Badge>
        </div>
        <span className="text-xs text-muted-foreground" data-testid="data-export-detail">
          {detail}
        </span>
      </div>
      {entry.downloadPath === null ? null : (
        <Button
          variant="outline"
          size="sm"
          render={<a href={entry.downloadPath} download />}
          data-testid="data-export-download"
        >
          <DownloadIcon className="size-4" /> {t('download')}
        </Button>
      )}
    </li>
  );
}
