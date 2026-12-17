'use client';

import { TriangleAlertIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  ACCOUNT_DELETION_FRESH_SESSION_MINUTES,
  ACCOUNT_DELETION_GRACE_DAYS,
} from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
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
} from '@exocortex/ui';

import { DeletionPreview } from '@/components/account-deletion/deletion-preview';
import {
  useOwnAccountDeletionPreview,
  useRequestOwnAccountDeletion,
} from '@/lib/api/account-deletion-queries';
import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import { signOut } from '@/lib/auth/client';

/**
 * Deleting one's own account, under "Meine Daten" (issue #150 stage 2,
 * ADR-131). Below the export on purpose: the export is what somebody leaving
 * should do first.
 *
 * The dialog shows what the deletion does before it asks for anything, and
 * asks for the password (or a fresh sign-in) and an explicit checkbox. When
 * the request is accepted the account is already locked, so the browser signs
 * out and lands on the sign-in page, which says what happened.
 */
export function AccountDeletionSettings() {
  const t = useTranslations('account.deletion');
  const [open, setOpen] = React.useState(false);

  return (
    <section className="flex flex-col gap-3" aria-labelledby="account-deletion-heading">
      <h2 id="account-deletion-heading" className="text-sm font-semibold">
        {t('title')}
      </h2>
      <p className="text-sm text-muted-foreground">
        {t('intro', { days: ACCOUNT_DELETION_GRACE_DAYS })}
      </p>
      <p className="text-sm text-muted-foreground">{t('exportFirst')}</p>
      <div>
        <Button
          variant="destructive"
          onClick={() => setOpen(true)}
          data-testid="account-deletion-open"
        >
          <TriangleAlertIcon className="size-4" /> {t('open')}
        </Button>
      </div>
      {open ? <AccountDeletionDialog onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

function AccountDeletionDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('account.deletion');
  const router = useRouter();
  const preview = useOwnAccountDeletionPreview(true);
  const request = useRequestOwnAccountDeletion();
  const [password, setPassword] = React.useState('');
  const [confirmed, setConfirmed] = React.useState(false);

  const data = preview.data;
  const needsPassword = data?.hasPassword ?? true;
  const ready =
    data !== undefined &&
    data.allowed &&
    confirmed &&
    (!needsPassword || password.length > 0) &&
    !request.isPending;
  const failure =
    request.error === null
      ? null
      : messageForCode(request.error instanceof ApiError ? request.error.code : undefined);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ready) return;
    request.mutate(
      { confirm: true, ...(needsPassword ? { password } : {}) },
      {
        onSuccess: () => {
          // The session row is already gone; signing out clears the cookie
          // the browser still holds, and the sign-in page says what happened.
          void signOut().finally(() => router.replace('/anmelden?konto=geloescht'));
        },
      },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !request.isPending) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{t('dialogTitle')}</DialogTitle>
            <DialogDescription>
              {t('dialogDescription', { days: ACCOUNT_DELETION_GRACE_DAYS })}
            </DialogDescription>
          </DialogHeader>

          {preview.isPending ? (
            <LoadingState label={t('loading')} variant="skeleton" rows={3} />
          ) : preview.isError || data === undefined ? (
            <Alert variant="destructive">
              <AlertDescription>{t('loadError')}</AlertDescription>
            </Alert>
          ) : (
            <>
              <DeletionPreview preview={data} />
              {data.allowed ? (
                <div className="flex flex-col gap-3 border-t border-border pt-4">
                  {needsPassword ? (
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="account-deletion-password">{t('password')}</Label>
                      <Input
                        id="account-deletion-password"
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        data-testid="account-deletion-password"
                      />
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {t('reauth', { minutes: ACCOUNT_DELETION_FRESH_SESSION_MINUTES })}
                    </p>
                  )}
                  <label className="flex items-start gap-2 text-sm">
                    <Checkbox
                      checked={confirmed}
                      onCheckedChange={(checked) => setConfirmed(checked === true)}
                      className="mt-0.5"
                      data-testid="account-deletion-confirm"
                    />
                    {t('confirm', { days: ACCOUNT_DELETION_GRACE_DAYS })}
                  </label>
                </div>
              ) : null}
            </>
          )}

          {failure === null ? null : (
            <Alert variant="destructive" data-testid="account-deletion-error">
              <AlertDescription>{failure}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={request.isPending}>
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={!ready}
              data-testid="account-deletion-submit"
            >
              {request.isPending ? t('submitting') : t('submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
