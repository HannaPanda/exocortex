'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type AppAuthorizationPreview, type AppAuthorizeRequest } from '@exocortex/contracts';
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
const APP_CONSENT_PATH = '/app-verbinden';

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
  const consent = useAppConsent();
  const { data, leaving } = consent;

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 pt-6">
        <div className="flex flex-col gap-1.5">
          <h1 className="exocortex-page-title">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">
            {consent.checking
              ? t('checking')
              : consent.clientName === null
                ? null
                : t('request', { client: consent.clientName })}
          </p>
        </div>

        {consent.problemKey !== null ? (
          <Alert variant="destructive" data-testid="app-consent-error">
            <AlertDescription>{t(consent.problemKey)}</AlertDescription>
          </Alert>
        ) : null}

        {consent.appAddress !== null ? (
          <>
            <Alert data-testid="app-consent-done">
              <AlertDescription>{t('done')}</AlertDescription>
            </Alert>
            <a
              href={consent.appAddress}
              className={buttonVariants()}
              data-testid="app-consent-open"
            >
              {t('openApp')}
            </a>
          </>
        ) : null}

        {consent.ready && leaving === null ? (
          <ConsentDetails deviceName={data?.deviceName ?? null} />
        ) : null}

        {leaving === 'accept' ? null : <ConsentActions consent={consent} />}
      </CardContent>
    </Card>
  );
}

interface AppConsent {
  data: AppAuthorizationPreview | undefined;
  checking: boolean;
  clientName: string | null;
  ready: boolean;
  problemKey: ProblemKey | null;
  leaving: 'accept' | 'deny' | null;
  pending: boolean;
  canDeny: boolean;
  /** The app's address with the code, kept for the link: see `accept`. */
  appAddress: string | null;
  accept: () => void;
  deny: () => void;
}

/** The request in the address, what the API says about it, and the two answers. */
function useAppConsent(): AppConsent {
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
  const [appAddress, setAppAddress] = React.useState<string | null>(null);

  const signedOut = preview.error instanceof ApiError && preview.error.status === 401;
  React.useEffect(() => {
    if (!signedOut) return;
    router.replace(`/anmelden?weiter=${encodeURIComponent(`${APP_CONSENT_PATH}?${query}`)}`);
  }, [signedOut, query, router]);

  const data = preview.data;
  const denyRedirect = data?.denyRedirect ?? null;
  const ready = data !== undefined && data.problem === null;

  return {
    data,
    checking: preview.isPending || signedOut,
    clientName: data?.clientName ?? null,
    ready,
    problemKey: problemKeyOf(
      data?.problem ?? null,
      (preview.isError && !signedOut) || approve.isError,
    ),
    leaving,
    pending: approve.isPending,
    canDeny: denyRedirect !== null,
    appAddress,
    accept: () => {
      approve.mutate(request, {
        onSuccess: (result) => {
          setLeaving('accept');
          // A phone's browser may hand an address to another app only on a
          // tap, and the answer to a request is none; the link is that tap.
          setAppAddress(result.redirectTo);
          // The target is the app's own address, not a page of this site.
          window.location.assign(result.redirectTo);
        },
      });
    },
    deny: () => {
      if (denyRedirect === null) return;
      setLeaving('deny');
      window.location.assign(denyRedirect);
    },
  };
}

function ConsentActions({ consent }: { consent: AppConsent }) {
  const t = useTranslations('auth.appConsent');
  const busy = consent.leaving !== null || consent.pending;
  return (
    <div className="flex gap-2">
      <Button
        type="button"
        variant="outline"
        className="flex-1"
        disabled={busy || !consent.canDeny}
        onClick={consent.deny}
        data-testid="app-consent-deny"
      >
        {consent.leaving === 'deny' ? t('denying') : t('deny')}
      </Button>
      <Button
        type="button"
        className="flex-1"
        disabled={busy || !consent.ready}
        onClick={consent.accept}
        data-testid="app-consent-accept"
      >
        {consent.pending ? t('accepting') : t('accept')}
      </Button>
    </div>
  );
}

type ProblemKey = 'unknownClient' | 'invalidRedirect' | 'invalidRequest' | 'failed';

/** Which sentence explains why the request cannot go on, if anything does. */
function problemKeyOf(
  problem: AppAuthorizationPreview['problem'],
  failed: boolean,
): ProblemKey | null {
  if (problem === 'unknown_client') return 'unknownClient';
  if (problem === 'invalid_redirect_uri') return 'invalidRedirect';
  if (problem !== null) return 'invalidRequest';
  return failed ? 'failed' : null;
}

/** The device, what the app may and may not do, and how to take it back. */
function ConsentDetails({ deviceName }: { deviceName: string | null }) {
  const t = useTranslations('auth.appConsent');
  return (
    <>
      {deviceName !== null ? (
        <dl className="flex gap-2 text-sm">
          <dt className="shrink-0 text-muted-foreground">{t('deviceLabel')}</dt>
          <dd className="font-medium break-all">{deviceName}</dd>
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
  );
}
