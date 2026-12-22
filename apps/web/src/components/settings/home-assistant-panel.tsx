'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { HOME_ASSISTANT_REDIRECT_URL } from '@exocortex/contracts';
import { Alert, AlertDescription, Button, Input, Label } from '@exocortex/ui';

import { useCreateMemoryClient } from '@/lib/api/admin-queries';
import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';

import { CopyBlock } from './copy-block';

const STEPS = ['step1', 'step2', 'step3', 'step4'] as const;

/**
 * The credentials Home Assistant asks for (issue #222, ADR-147).
 *
 * Every other client brings its own registration or takes a token; this one
 * wants a client id and a secret typed in. The secret is held by the mutation
 * and gone once the group closes, like a fresh token.
 */
export function HomeAssistantPanel() {
  const t = useTranslations('account.homeAssistant');
  const create = useCreateMemoryClient();
  const [redirectUrl, setRedirectUrl] = React.useState(HOME_ASSISTANT_REDIRECT_URL);
  const errorCode = create.error instanceof ApiError ? create.error.code : undefined;

  return (
    <section className="flex flex-col gap-3" aria-labelledby="home-assistant-heading">
      <div className="flex max-w-measure flex-col gap-1 text-sm text-muted-foreground">
        <h2 id="home-assistant-heading" className="text-sm font-semibold text-foreground">
          {t('title')}
        </h2>
        <p>{t('intro')}</p>
        <p>{t('reach')}</p>
      </div>

      {create.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{messageForCode(errorCode)}</AlertDescription>
        </Alert>
      ) : null}

      {create.data === undefined ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate({ redirectUrl: redirectUrl.trim() });
          }}
        >
          <div className="flex min-w-48 flex-1 flex-col gap-1.5">
            <Label htmlFor="home-assistant-redirect">{t('redirectLabel')}</Label>
            <Input
              id="home-assistant-redirect"
              type="url"
              value={redirectUrl}
              aria-describedby="home-assistant-redirect-hint"
              onChange={(event) => setRedirectUrl(event.target.value)}
            />
            <p id="home-assistant-redirect-hint" className="text-xs text-muted-foreground">
              {t('redirectHint')}
            </p>
          </div>
          <Button type="submit" disabled={redirectUrl.trim() === '' || create.isPending}>
            {create.isPending ? t('creating') : t('create')}
          </Button>
        </form>
      ) : (
        <div className="flex flex-col gap-3" data-testid="home-assistant-credentials">
          <Alert>
            <AlertDescription>{t('created')}</AlertDescription>
          </Alert>
          {(
            [
              ['urlLabel', create.data.url],
              ['idLabel', create.data.clientId],
              ['secretLabel', create.data.clientSecret],
            ] as const
          ).map(([key, value]) => (
            <div key={key} className="flex flex-col gap-1.5">
              <h3 className="text-sm font-medium">{t(key)}</h3>
              <CopyBlock value={value} label={t('copyLabel', { label: t(key) })} />
            </div>
          ))}
          <ol className="flex max-w-measure list-decimal flex-col gap-1 pl-5 text-sm text-muted-foreground">
            {STEPS.map((step) => (
              <li key={step}>{t(step)}</li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
