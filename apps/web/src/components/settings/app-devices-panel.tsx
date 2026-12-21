'use client';

import { SmartphoneIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type AppDevice, type AppDeviceKeySecurityLevel } from '@exocortex/contracts';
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
  Input,
  Label,
  LoadingState,
  Switch,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@exocortex/ui';

import {
  useAppDevices,
  useRevokeAppDevice,
  useSetAppDeviceApprovals,
} from '@/lib/api/app-device-queries';
import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import { useFormatter } from '@/lib/formatter';

const DATE_TIME = { dateStyle: 'medium', timeStyle: 'short' } as const;
const TIME = { timeStyle: 'short' } as const;

const LEVEL_KEYS: Record<
  AppDeviceKeySecurityLevel,
  'levelTee' | 'levelStrongbox' | 'levelSoftware'
> = {
  tee: 'levelTee',
  strongbox: 'levelStrongbox',
  software: 'levelSoftware',
};

/** Switching on and asking for a new key both open the key window, with the password. */
type ApprovalsDialog = { device: AppDevice; renew: boolean };

/**
 * Deciding approvals in the app for one device (issue #438, ADR-140): the
 * switch, whether a key is there and how it is held, the window in which the
 * app hands it in, and the last decision. Switching on goes through the
 * password dialog; switching off happens at once.
 */
function DeviceApprovals({
  device,
  pending,
  onEnable,
  onDisable,
}: {
  device: AppDevice;
  pending: boolean;
  onEnable: (renew: boolean) => void;
  onDisable: () => void;
}) {
  const t = useTranslations('account.appDevices.approvals');
  const format = useFormatter();
  const { approvals } = device;
  const switchId = `app-device-approvals-${device.id}`;
  const hintId = `${switchId}-hint`;
  const windowUntil =
    approvals.enrollmentOpenUntil === null ? null : new Date(approvals.enrollmentOpenUntil);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <Switch
          id={switchId}
          checked={approvals.enabled}
          disabled={pending}
          aria-describedby={hintId}
          data-testid="app-device-approvals"
          onCheckedChange={(enabled) => (enabled ? onEnable(false) : onDisable())}
        />
        <Label htmlFor={switchId}>{t('switchLabel')}</Label>
      </div>
      <p id={hintId} className="max-w-measure text-xs text-muted-foreground">
        {!approvals.enabled
          ? t('switchHint')
          : approvals.key !== null
            ? t('keyRegistered', { level: t(LEVEL_KEYS[approvals.key.securityLevel]) })
            : windowUntil !== null
              ? t('windowOpen', { time: format.dateTime(windowUntil, TIME) })
              : t('windowClosed')}
      </p>
      {approvals.enabled ? (
        <p className="text-xs text-muted-foreground">
          {approvals.lastDecisionAt === null
            ? t('neverDecided')
            : t('lastDecision', {
                time: format.dateTime(new Date(approvals.lastDecisionAt), DATE_TIME),
              })}
        </p>
      ) : null}
      {approvals.enabled && windowUntil === null ? (
        <Button
          variant="link"
          size="sm"
          className="h-auto self-start p-0"
          disabled={pending}
          onClick={() => onEnable(true)}
        >
          {t('renewKey')}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The apps signed in to this account (issue #434, ADR-138): one row per
 * sign-in, with the name the app gave its device, and signing one out. Built
 * like the connected applications above it, because it is the same kind of
 * decision: what may act in my name, and taking that back.
 */
export function AppDevicesPanel() {
  const devicesQuery = useAppDevices();
  const revoke = useRevokeAppDevice();
  const approvals = useSetAppDeviceApprovals();
  const t = useTranslations('account.appDevices');
  const tApprovals = useTranslations('account.appDevices.approvals');
  const format = useFormatter();

  const [target, setTarget] = React.useState<AppDevice | null>(null);
  const [approvalsTarget, setApprovalsTarget] = React.useState<ApprovalsDialog | null>(null);
  const [password, setPassword] = React.useState('');
  const revokeErrorCode = revoke.error instanceof ApiError ? revoke.error.code : undefined;
  const approvalsErrorCode = approvals.error instanceof ApiError ? approvals.error.code : undefined;

  const closeApprovals = () => {
    setApprovalsTarget(null);
    setPassword('');
    approvals.reset();
  };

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
      {approvals.isError && approvalsTarget === null ? (
        <Alert variant="destructive">
          <AlertDescription>{messageForCode(approvalsErrorCode)}</AlertDescription>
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
              <TableHead>{t('columnApprovals')}</TableHead>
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
                <TableCell label={t('columnApprovals')}>
                  <DeviceApprovals
                    device={device}
                    pending={approvals.isPending}
                    onEnable={(renew) => {
                      approvals.reset();
                      setApprovalsTarget({ device, renew });
                    }}
                    onDisable={() =>
                      approvals.mutate({ deviceId: device.id, request: { enabled: false } })
                    }
                  />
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

      <Dialog open={approvalsTarget !== null} onOpenChange={(open) => !open && closeApprovals()}>
        <DialogContent>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (approvalsTarget === null) return;
              approvals.mutate(
                {
                  deviceId: approvalsTarget.device.id,
                  request: { enabled: true, ...(password.length > 0 ? { password } : {}) },
                },
                { onSuccess: closeApprovals },
              );
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {approvalsTarget?.renew === true
                  ? tApprovals('renewTitle')
                  : tApprovals('enableTitle')}
              </DialogTitle>
              <DialogDescription>
                {approvalsTarget === null
                  ? null
                  : approvalsTarget.renew
                    ? tApprovals('renewDescription', { name: approvalsTarget.device.name })
                    : tApprovals('enableDescription', { name: approvalsTarget.device.name })}
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="app-device-approvals-password">{tApprovals('passwordLabel')}</Label>
              <Input
                id="app-device-approvals-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-describedby="app-device-approvals-password-hint"
                data-testid="app-device-approvals-password"
              />
              <p id="app-device-approvals-password-hint" className="text-xs text-muted-foreground">
                {tApprovals('passwordHint')}
              </p>
            </div>
            {approvals.isError ? (
              <Alert variant="destructive">
                <AlertDescription>{messageForCode(approvalsErrorCode)}</AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={closeApprovals}>
                {tApprovals('cancel')}
              </Button>
              <Button type="submit" disabled={approvals.isPending || password.length === 0}>
                {approvalsTarget?.renew === true
                  ? tApprovals('confirmRenew')
                  : tApprovals('confirm')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
