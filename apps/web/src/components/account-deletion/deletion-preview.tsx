'use client';

import { useTranslations } from 'next-intl';

import { type AccountDeletionPreview } from '@exocortex/contracts';
import { Alert, AlertDescription, AlertTitle } from '@exocortex/ui';

/**
 * What deleting an account does, in the words of the person reading it
 * (issue #150 stage 2, ADR-131). Shown in the person's own dialog and in the
 * admin's, so both say the same thing: what goes completely, what stays for
 * the other members under "Gelöschtes Konto", what blocks the deletion, and
 * what eXocortex cannot delete.
 */
export function DeletionPreview({ preview }: { preview: AccountDeletionPreview }) {
  const t = useTranslations('account.deletion');
  return (
    <div className="flex flex-col gap-4 text-sm" data-testid="account-deletion-preview">
      {preview.lastAdmin ? (
        <Alert variant="destructive">
          <AlertDescription>{t('lastAdmin')}</AlertDescription>
        </Alert>
      ) : null}
      {preview.blockingWorkspaces.length > 0 ? (
        <Alert variant="destructive" data-testid="account-deletion-blocking">
          <AlertTitle>{t('blockingTitle')}</AlertTitle>
          <AlertDescription>
            {t('blocking', {
              names: preview.blockingWorkspaces.map((workspace) => workspace.name).join(', '),
            })}
          </AlertDescription>
        </Alert>
      ) : null}
      {preview.pending !== null ? (
        <Alert>
          <AlertDescription>{t('pending')}</AlertDescription>
        </Alert>
      ) : null}

      <section className="flex flex-col gap-1.5" aria-labelledby="deletion-deleted-heading">
        <h3 id="deletion-deleted-heading" className="font-medium">
          {t('deletedTitle')}
        </h3>
        {preview.deletedWorkspaces.length === 0 ? (
          <p className="text-muted-foreground">{t('deletedNone')}</p>
        ) : (
          <>
            <p className="text-muted-foreground">{t('deletedIntro')}</p>
            <ul className="list-disc pl-5">
              {preview.deletedWorkspaces.map((workspace) => (
                <li key={workspace.id}>
                  {t('deletedEntry', { name: workspace.name, count: workspace.pageCount })}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {preview.keptWorkspaces.length === 0 ? null : (
        <section className="flex flex-col gap-1.5" aria-labelledby="deletion-kept-heading">
          <h3 id="deletion-kept-heading" className="font-medium">
            {t('keptTitle')}
          </h3>
          <p className="text-muted-foreground">{t('keptIntro')}</p>
          <ul className="list-disc pl-5">
            {preview.keptWorkspaces.map((workspace) => (
              <li key={workspace.id}>
                {t('keptEntry', { name: workspace.name, count: workspace.authoredPageCount })}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="flex flex-col gap-1.5" aria-labelledby="deletion-personal-heading">
        <h3 id="deletion-personal-heading" className="font-medium">
          {t('personalTitle')}
        </h3>
        <p className="text-muted-foreground">{t('personal')}</p>
      </section>

      <section className="flex flex-col gap-1.5" aria-labelledby="deletion-limits-heading">
        <h3 id="deletion-limits-heading" className="font-medium">
          {t('limitsTitle')}
        </h3>
        <p className="text-muted-foreground">{t('limits')}</p>
      </section>
    </div>
  );
}
