'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type AppAuthorizeRequest } from '@exocortex/contracts';
import { Alert, AlertDescription, Button, buttonVariants, Card, CardContent } from '@exocortex/ui';

import {
  useAppAuthorizationPreview,
  useApproveAppAuthorization,
} from '@/lib/api/app-device-queries';
import { ApiError } from '@/lib/api/client';

/** The parameters of an authorization request; anything else in the address is ignored. */
const REQUEST_KEYS = [
  'client_id',
  'redirect_uri',
  'response_type',
  'code_challenge',
  'code_challenge_method',
  'state',
  'scope',
  'device_name',
] as const satisfies readonly (keyof AppAuthorizeRequest)[];

/** Where the sign-in form sends a person back to once they are signed in. */
export const APP_CONSENT_PATH = '/app-verbinden';

function requestOf(params: URLSearchParams): AppAuthorizeRequest {
  const request: AppAuthorizeRequest = {};
  for (const key of REQUEST_KEYS) {
    const value = params.get(key);
    if (value !== null) request[key] = value;
  }
  return request;
}

/**
 * The consent screen of the native apps (issue #434, ADR-138). It names the
 * app and the device, says what the app may and may not do, and hands the
 * browser to the app's own address only after a click. A signed-out visitor
 * is sent to the sign-in page first and comes back here.
 */
export function AppConsentForm() {
  const t = useTranslations('auth.appConsent');
  const router = useRouter();
  const searchParams = useSearchParams();
  const request = React.useMemo(
    () => requestOf(new URLSearchParams(searchParams.toString())),
    [searchParams],
  );
  const query = React.useMemo(
    () => new URLSearchParams(request as Record<string, string>).toString(),
    [request],
  );
  const preview = useAppAuthorizationPreview(query);
  const approve = useApproveAppAuthorization();
  const [leaving, setLeaving] = React.useState<'accept' | 'deny' | null>(null);
  // Kept for the link below: a phone's browser may only hand an address to
  // another app on a tap, and the answer of a request is not one.
  const [appAddress, setAppAddress] = React.useState<string | null>(null);

  const signedOut = preview.error instanceof ApiError && preview.error.status === 401;
  React.useEffect(() => {
    if (!signedOut) return;
    router.replace(`/anmelden?weiter=${encodeURIComponent(`${APP_CONSENT_PATH}?${query}`)}`);
  }, [signedOut, query, router]);

  const data = preview.data;
  const problem =
    data?.problem === 'unknown_client'
      ? t('unknownClient')
      : data?.problem === 'invalid_redirect_uri'
        ? t('invalidRedirect')
        : data !== undefined && data.problem !== null
          ? t('invalidRequest')
          : preview.isError && !signedOut
            ? t('failed')
            : approve.isError
              ? t('failed')
              : null;
  const ready = data !== undefined && data.problem === null;

  const accept = (): void => {
    approve.mutate(request, {
      onSuccess: (result) => {
        setLeaving('accept');
        setAppAddress(result.redirectTo);
        // The target is the app's own address, not a page of this site.
        window.location.assign(result.redirectTo);
      },
    });
  };

  const deny = (): void => {
    const target = data?.denyRedirect ?? null;
    if (target === null) return;
    setLeaving('deny');
    window.location.assign(target);
  };

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 pt-6">
        <div className="flex flex-col gap-1.5">
          <h1 className="exocortex-page-title">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">
            {preview.isPending || signedOut
              ? t('checking')
              : data?.clientName !== null && data?.clientName !== undefined
                ? t('request', { client: data.clientName })
                : null}
          </p>
        </div>

        {problem !== null ? (
          <Alert variant="destructive" data-testid="app-consent-error">
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        ) : null}

        {leaving === 'accept' ? (
          <Alert data-testid="app-consent-done">
            <AlertDescription>{t('done')}</AlertDescription>
          </Alert>
        ) : null}

        {appAddress !== null ? (
          <a href={appAddress} className={buttonVariants()} data-testid="app-consent-open">
            {t('openApp')}
          </a>
        ) : null}

        {ready && leaving === null ? (
          <>
            {data.deviceName !== null ? (
              <dl className="flex gap-2 text-sm">
                <dt className="shrink-0 text-muted-foreground">{t('deviceLabel')}</dt>
                <dd className="font-medium break-all">{data.deviceName}</dd>
              </dl>
            ) : null}
            <div className="flex flex-col gap-1 text-sm">
              <p>{t('mayIntro')}</p>
              <ul className="flex flex-col gap-1 text-muted-foreground">
                <li>• {t('mayChat')}</li>
                <li>• {t('mayFiles')}</li>
                <li>• {t('mayRead')}</li>
              </ul>
              <p className="text-muted-foreground">{t('mayNot')}</p>
            </div>
            <Alert>
              <AlertDescription>{t('warning')}</AlertDescription>
            </Alert>
            <p className="text-xs text-muted-foreground">{t('revokeHint')}</p>
          </>
        ) : null}

        {leaving === 'accept' ? null : (
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              className="flex-1"
              disabled={
                leaving !== null || approve.isPending || (data?.denyRedirect ?? null) === null
              }
              onClick={deny}
              data-testid="app-consent-deny"
            >
              {leaving === 'deny' ? t('denying') : t('deny')}
            </Button>
            <Button
              type="button"
              className="flex-1"
              disabled={!ready || leaving !== null || approve.isPending}
              onClick={accept}
              data-testid="app-consent-accept"
            >
              {approve.isPending ? t('accepting') : t('accept')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
