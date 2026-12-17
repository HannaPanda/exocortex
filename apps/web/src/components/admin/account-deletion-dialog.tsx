'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { ACCOUNT_DELETION_GRACE_DAYS, type AdminUser } from '@exocortex/contracts';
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
  LoadingState,
} from '@exocortex/ui';

import { DeletionPreview } from '@/components/account-deletion/deletion-preview';
import {
  useAccountDeletionPreview,
  useRequestAccountDeletion,
} from '@/lib/api/account-deletion-queries';
import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';

/**
 * An admin asks for another account's deletion (issue #150 stage 2,
 * ADR-131). The same preview the person sees, then one checkbox that says it
 * was read and one that skips the grace period, for the invitation that went
 * to the wrong address. Rendered by its parent only while an account is
 * chosen, keyed by it, so every account starts with clear checkboxes.
 */
export function AccountDeletionDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const t = useTranslations('admin.users');
  const preview = useAccountDeletionPreview(user.id);
  const request = useRequestAccountDeletion();
  const [confirmed, setConfirmed] = React.useState(false);
  const [immediate, setImmediate] = React.useState(false);

  const data = preview.data;
  const failure =
    request.error === null
      ? null
      : messageForCode(request.error instanceof ApiError ? request.error.code : undefined);

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !request.isPending) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('deletion.title', { email: user.email })}</DialogTitle>
          <DialogDescription>
            {t('deletion.description', { days: ACCOUNT_DELETION_GRACE_DAYS })}
          </DialogDescription>
        </DialogHeader>

        {preview.isPending ? (
          <LoadingState label={t('loading')} variant="skeleton" rows={3} />
        ) : data === undefined ? (
          <Alert variant="destructive">
            <AlertDescription>
              {messageForCode(preview.error instanceof ApiError ? preview.error.code : undefined)}
            </AlertDescription>
          </Alert>
        ) : (
          <>
            <DeletionPreview preview={data} />
            {data.allowed ? (
              <div className="flex flex-col gap-2 border-t border-border pt-4 text-sm">
                <label className="flex items-start gap-2">
                  <Checkbox
                    checked={immediate}
                    onCheckedChange={(checked) => setImmediate(checked === true)}
                    className="mt-0.5"
                    data-testid="account-deletion-immediate"
                  />
                  {t('deletion.immediate')}
                </label>
                <label className="flex items-start gap-2">
                  <Checkbox
                    checked={confirmed}
                    onCheckedChange={(checked) => setConfirmed(checked === true)}
                    className="mt-0.5"
                    data-testid="account-deletion-confirm"
                  />
                  {t('deletion.confirm')}
                </label>
              </div>
            ) : null}
          </>
        )}

        {failure === null ? null : (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={request.isPending}>
            {t('cancel')}
          </Button>
          <Button
            variant="destructive"
            disabled={data === undefined || !data.allowed || !confirmed || request.isPending}
            onClick={() => {
              request.mutate({ userId: user.id, immediate }, { onSuccess: onClose });
            }}
            data-testid="confirm-delete-user"
          >
            {t('deletion.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
