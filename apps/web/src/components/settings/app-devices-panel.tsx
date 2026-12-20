'use client';

import { SmartphoneIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type AppDevice } from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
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

import { useAppDevices, useRevokeAppDevice } from '@/lib/api/app-device-queries';
import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import { useFormatter } from '@/lib/formatter';

const DATE_TIME = { dateStyle: 'medium', timeStyle: 'short' } as const;

/**
 * The apps signed in to this account (issue #434, ADR-138): one row per
 * sign-in, with the name the app gave its device, and signing one out. Built
 * like the connected applications above it, because it is the same kind of
 * decision: what may act in my name, and taking that back.
 */
export function AppDevicesPanel() {
  const devicesQuery = useAppDevices();
  const revoke = useRevokeAppDevice();
  const t = useTranslations('account.appDevices');
  const format = useFormatter();

  const [target, setTarget] = React.useState<AppDevice | null>(null);
  const revokeErrorCode = revoke.error instanceof ApiError ? revoke.error.code : undefined;

  return (
    <section className="flex flex-col gap-3" aria-labelledby="app-devices-heading">
      <div>
        <h2 id="app-devices-heading" className="text-sm font-semibold">
          {t('title')}
        </h2>
        <p className="mt-1 max-w-measure text-sm text-muted-foreground">{t('intro')}</p>
      </div>

      {revoke.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{messageForCode(revokeErrorCode)}</AlertDescription>
        </Alert>
      ) : null}

      {devicesQuery.isPending ? (
        <LoadingState label={t('loading')} variant="skeleton" rows={1} />
      ) : devicesQuery.isError ? (
        <ErrorState title={t('loadError')} onRetry={() => void devicesQuery.refetch()} />
      ) : devicesQuery.data.length === 0 ? (
        <EmptyState
          icon={SmartphoneIcon}
          title={t('emptyTitle')}
          description={t('emptyDescription')}
          className="rounded-lg border border-dashed border-border"
        />
      ) : (
        <Table narrow="list">
          <TableCaption className="sr-only">{t('caption')}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t('columnDevice')}</TableHead>
              <TableHead>{t('columnSignedIn')}</TableHead>
              <TableHead>{t('columnLastUsed')}</TableHead>
              <TableHead className="text-right">{t('columnActions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {devicesQuery.data.map((device) => (
              <TableRow key={device.id}>
                <TableCell cell="title">
                  <span className="font-medium">{device.name}</span>
                  <span className="block text-xs text-muted-foreground">{device.clientName}</span>
                </TableCell>
                <TableCell label={t('columnSignedIn')}>
                  {format.dateTime(new Date(device.createdAt), DATE_TIME)}
                </TableCell>
                <TableCell label={t('columnLastUsed')}>
                  {device.lastUsedAt !== null
                    ? format.dateTime(new Date(device.lastUsedAt), DATE_TIME)
                    : t('never')}
                </TableCell>
                <TableCell cell="actions" className="text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={revoke.isPending}
                    onClick={() => setTarget(device)}
                  >
                    {t('signOut')}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog open={target !== null} onOpenChange={(open) => !open && setTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('signOutTitle')}</DialogTitle>
            <DialogDescription>
              {target !== null ? t('signOutDescription', { name: target.name }) : null}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTarget(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={revoke.isPending}
              onClick={() => {
                if (target === null) return;
                revoke.mutate(target.id, { onSuccess: () => setTarget(null) });
              }}
            >
              {t('signOut')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
