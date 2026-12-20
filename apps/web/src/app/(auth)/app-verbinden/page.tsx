import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';

import { AppConsentForm } from '@/components/auth/app-consent-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.appConsent');
  return { title: t('metaTitle') };
}

/**
 * The authorization endpoint of the native apps (issue #434, ADR-138): the
 * app opens this page in the phone's browser, the person signs in here and
 * says yes, and the browser hands the app a one-time code. The password is
 * typed on this page and never in the app. See `docs/app-sign-in.md`.
 */
export default function AppConsentPage() {
  return (
    <Suspense fallback={null}>
      <AppConsentForm />
    </Suspense>
  );
}
