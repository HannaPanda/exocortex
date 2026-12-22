'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  Alert,
  AlertDescription,
  Button,
  ErrorState,
  Input,
  Label,
  LoadingState,
  SectionRule,
} from '@exocortex/ui';

import { useDestructiveConfirmDialog } from '@/components/editor/destructive-confirm';
import {
  useRemoveSpeechServerKey,
  useSetSpeechServerKey,
  useSpeechServerKey,
} from '@/lib/api/speech-queries';
import { useFormatter } from '@/lib/formatter';

const MIN_SECRET_LENGTH = 8;

/**
 * The server's ElevenLabs key (issue #436, ADR-143): every member who
 * consents is read to on it, unless they have a connection of their own. The
 * field only writes; the stored key is never shown again.
 */
export function SpeechServerKeySection() {
  const t = useTranslations('admin.speechKey');
  const format = useFormatter();
  const query = useSpeechServerKey();
  const save = useSetSpeechServerKey();
  const remove = useRemoveSpeechServerKey();
  const confirmDialog = useDestructiveConfirmDialog();
  const [secret, setSecret] = React.useState('');
  const complete = secret.trim().length >= MIN_SECRET_LENGTH;
  const failure = save.error ?? remove.error;
  const date = (value: string) => format.dateTime(new Date(value), { dateStyle: 'medium' });

  return (
    <section
      className="flex flex-col gap-4"
      aria-labelledby="speech-key-heading"
      data-testid="speech-server-key"
    >
      {confirmDialog.element}
      <SectionRule as="h2" id="speech-key-heading">
        {t('heading')}
      </SectionRule>
      <p className="max-w-measure text-sm text-muted-foreground">{t('intro')}</p>
      {query.isPending ? (
        <LoadingState label={t('loading')} variant="skeleton" rows={1} />
      ) : query.isError ? (
        <ErrorState title={t('loadError')} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <p className="text-sm" data-testid="speech-server-key-state">
            {query.data.configured
              ? t('stored', {
                  hint: query.data.hint,
                  date: query.data.updatedAt === null ? '' : date(query.data.updatedAt),
                })
              : t('none')}
          </p>
          {query.data.available ? null : (
            <Alert>
              <AlertDescription>{t('unavailable')}</AlertDescription>
            </Alert>
          )}
          <form
            className="flex max-w-md flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!complete) return;
              save.mutate({ secret: secret.trim() }, { onSuccess: () => setSecret('') });
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="speech-server-key-secret">
                {query.data.configured ? t('replaceLabel') : t('keyLabel')}
              </Label>
              <Input
                id="speech-server-key-secret"
                type="password"
                autoComplete="off"
                data-testid="speech-server-key-secret"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                disabled={!complete || !query.data.available || save.isPending}
                data-testid="speech-server-key-save"
              >
                {t('save')}
              </Button>
              {query.data.configured ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={remove.isPending}
                  data-testid="speech-server-key-remove"
                  onClick={() =>
                    void confirmDialog
                      .confirm({
                        title: t('removeTitle'),
                        description: t('removeDescription'),
                        confirmLabel: t('remove'),
                      })
                      .then((confirmed) => {
                        if (confirmed) remove.mutate();
                      })
                  }
                >
                  {t('remove')}
                </Button>
              ) : null}
            </div>
          </form>
        </>
      )}
      {failure === null ? null : (
        <Alert variant="destructive">
          <AlertDescription>{failure.message}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}
