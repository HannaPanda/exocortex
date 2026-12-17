'use client';

import { useTranslations } from 'next-intl';

import { type AccountDeletion } from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@exocortex/ui';

import { useAccountDeletions, useCancelAccountDeletion } from '@/lib/api/account-deletion-queries';
import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import { useFormatter } from '@/lib/formatter';

/** Statuses an admin can still take back, if nothing was deleted yet. */
function cancellable(entry: AccountDeletion): boolean {
  return (
    (entry.status === 'scheduled' || entry.status === 'blocked' || entry.status === 'failed') &&
    entry.completedSteps.every((step) => step === 'lock')
  );
}

/**
 * Every account deletion of the deployment (issue #150 stage 2, ADR-131):
 * waiting ones with their due date and the way back, blocked ones with the
 * workspaces they wait for, and the receipts of finished ones, which name an
 * id and no address.
 */
export function AccountDeletionTable() {
  const t = useTranslations('admin.users.deletion');
  const format = useFormatter();
  const query = useAccountDeletions();
  const cancel = useCancelAccountDeletion();
  const date = (value: string | null): string =>
    value === null
      ? '–'
      : format.dateTime(new Date(value), { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t('listIntro')}</p>
      {cancel.error instanceof ApiError ? (
        <Alert variant="destructive">
          <AlertDescription>{messageForCode(cancel.error.code)}</AlertDescription>
        </Alert>
      ) : null}
      {query.isPending ? (
        <LoadingState label={t('listLoading')} variant="skeleton" rows={2} />
      ) : query.isError ? (
        <ErrorState title={t('listLoadError')} onRetry={() => void query.refetch()} />
      ) : query.data.deletions.length === 0 ? (
        <EmptyState title={t('listEmpty')} />
      ) : (
        <Table narrow="list" data-testid="account-deletion-table">
          <TableCaption className="sr-only">{t('listCaption')}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t('columns.account')}</TableHead>
              <TableHead>{t('columns.origin')}</TableHead>
              <TableHead>{t('columns.status')}</TableHead>
              <TableHead>{t('columns.due')}</TableHead>
              <TableHead>{t('columns.finished')}</TableHead>
              <TableHead className="sr-only">{t('columns.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.data.deletions.map((entry) => (
              <TableRow key={entry.id} data-testid={`account-deletion-${entry.id}`}>
                <TableCell cell="title">
                  {entry.account === null
                    ? t('deletedAccount', { id: entry.userId })
                    : `${entry.account.name} (${entry.account.email})`}
                </TableCell>
                <TableCell label={t('columns.origin')}>{t(`origin.${entry.origin}`)}</TableCell>
                <TableCell label={t('columns.status')}>
                  <div className="flex flex-col gap-1">
                    <Badge
                      variant={
                        entry.status === 'blocked' || entry.status === 'failed'
                          ? 'destructive'
                          : 'muted'
                      }
                    >
                      {t(`status.${entry.status}`)}
                    </Badge>
                    {entry.blockingWorkspaces.length > 0 ? (
                      <span className="text-xs text-muted-foreground">
                        {t('blockedBy', {
                          names: entry.blockingWorkspaces
                            .map((workspace) => workspace.name)
                            .join(', '),
                        })}
                      </span>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell label={t('columns.due')}>{date(entry.scheduledFor)}</TableCell>
                <TableCell label={t('columns.finished')}>
                  {date(entry.finishedAt ?? entry.cancelledAt)}
                </TableCell>
                <TableCell cell="actions">
                  {cancellable(entry) ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={cancel.isPending}
                      onClick={() => cancel.mutate(entry.id)}
                      data-testid={`cancel-account-deletion-${entry.id}`}
                    >
                      {t('cancel')}
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
