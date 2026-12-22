'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { ACCOUNT_DELETION_GRACE_DAYS } from '@exocortex/contracts';
import { Alert, AlertDescription, Button, Card, CardContent, Input, Label } from '@exocortex/ui';

import { getSession, signIn } from '@/lib/auth/client';
import { signInErrorKey } from '@/lib/auth/sign-in-error';

/**
 * The OAuth authorization endpoint sends a signed-out visitor here with the
 * whole authorization request in the query string. Recognising it is how the
 * flow resumes afterwards instead of dumping a person who was connecting
 * ChatGPT into the workspace with no idea what happened.
 */
const OAUTH_AUTHORIZE_PATH = '/api/auth/oauth2/authorize';

/**
 * The consent page of the native apps (issue #434) sends a signed-out person
 * here with `weiter` naming itself, and an invitation for an account that
 * exists names its own page, where it is answered (issue #442). Only these two are
 * accepted as the way on, so the parameter can never send anybody elsewhere.
 */
const APP_CONSENT_PREFIX = '/app-verbinden?';
const INVITATION_PATH = /^\/einladung\/[\w%-]+$/;

function oauthContinuation(params: URLSearchParams): string | null {
  const next = params.get('weiter');
  if (next !== null) {
    return INVITATION_PATH.test(next) || next.startsWith(APP_CONSENT_PREFIX) ? next : null;
  }
  if (params.get('client_id') === null || params.get('redirect_uri') === null) return null;
  return `${OAUTH_AUTHORIZE_PATH}?${params.toString()}`;
}

export function SignInForm() {
  const t = useTranslations('auth.signIn');
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);

  const onSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setPending(true);
    setError(null);
    const result = await signIn.email({ email, password });
    const continuation = oauthContinuation(new URLSearchParams(searchParams.toString()));

    // During an OAuth authorization the server answers this very request with
    // a redirect back into the flow, which the client reports as an error even
    // though the sign-in worked. So the session decides, not the result: if
    // one exists, the credentials were right.
    if (result.error !== null && result.error !== undefined) {
      const session = continuation === null ? null : (await getSession()).data;
      if (session === null || session === undefined) {
        // The status, not a fixed sentence: a refusal the server made without
        // looking at the credentials must not be reported as wrong credentials.
        setError(t(signInErrorKey(result.error.status)));
        setPending(false);
        return;
      }
    }

    if (continuation !== null) {
      // A full navigation, not `router.push`: the target is an API route that
      // answers with a redirect, and Next's client router does not follow one
      // out of its own routing tree.
      window.location.assign(continuation);
      return;
    }
    router.replace('/arbeitsbereich');
  };

  return (
    <Card>
      <CardContent className="pt-6">
        {/* `method="post"`: a submit before the page is interactive goes to the
            browser's own form handling, and the default GET would put every
            field, the password among them, into the address. */}
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => void onSubmit(event)}
        >
          <div className="flex flex-col gap-1.5">
            <h1 className="exocortex-page-title">{t('title')}</h1>
            <p className="text-sm text-muted-foreground">{t('welcome')}</p>
          </div>

          {/* After an own account deletion (issue #150, ADR-131): the account is
              locked, and this is the one place left to say so. */}
          {searchParams.get('konto') === 'geloescht' && error === null ? (
            <Alert data-testid="signin-account-deleted">
              <AlertDescription>
                {t('accountDeleted', { days: ACCOUNT_DELETION_GRACE_DAYS })}
              </AlertDescription>
            </Alert>
          ) : null}

          {error !== null ? (
            <Alert variant="destructive" data-testid="signin-error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          <div className="flex flex-col gap-2">
            <Label htmlFor="email">{t('email')}</Label>
            <Input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="password">{t('password')}</Label>
              <Link
                href="/passwort-vergessen"
                className="text-xs text-muted-foreground underline-offset-2 hover:underline"
              >
                {t('forgotPassword')}
              </Link>
            </div>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>

          <Button type="submit" disabled={pending} data-testid="signin-submit">
            {pending ? t('submitting') : t('submit')}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
