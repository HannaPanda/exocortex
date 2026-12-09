import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';

import { DEFAULT_ACCENT_COLOUR, DEFAULT_MOTION_LEVEL } from '@exocortex/contracts';

import { ExternalLinkFallback } from '@/components/external-link-fallback';
import { Providers } from '@/components/providers';
import { ServiceWorkerRegistration } from '@/components/service-worker-registration';
import { ACCENT_COOKIE, accentFromCookie } from '@/lib/accent-cookie';
import { MOTION_COOKIE, motionFromCookie } from '@/lib/motion-cookie';
import { tabTitle } from '@/lib/tab-title';

import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('shell.metadata');
  return {
    title: {
      default: 'eXocortex',
      template: tabTitle('%s'),
    },
    description: t('description'),
    applicationName: 'eXocortex',
    robots: { index: false, follow: false },
    /* iOS ignores the web app manifest's `display` and reads these instead, so an
       icon added to the home screen there opens in its own window too. The status
       bar is opaque black rather than translucent on purpose: a translucent one
       puts the app's own content under the notch, and nothing in the layout
       reserves the safe area for it. */
    appleWebApp: {
      capable: true,
      title: 'eXocortex',
      statusBarStyle: 'black',
    },
  };
}

export const viewport: Viewport = {
  /* Must stay in sync with `--background` in packages/ui/src/tokens.css.
     The browser chrome cannot read a CSS custom property, so this is the one
     place where the value is duplicated. */
  themeColor: '#344955',
  width: 'device-width',
  initialScale: 1,
};

/**
 * `lang` follows the resolved interface language (issue #98), so a screen
 * reader pronounces the page in the language it is written in and the
 * browser hyphenates and offers translation correctly. The provider hands
 * the client components the messages of that language only.
 *
 * `data-motion` is the account's motion choice as this browser last saw it
 * (issue #299), so the first frame already moves as much as the person
 * wants; `MotionSync` corrects it once the account's answer is in.
 * `data-accent` is the account's accent colour the same way (issue #371),
 * corrected by `AccentSync`.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [locale, cookieStore] = await Promise.all([getLocale(), cookies()]);
  const motion = motionFromCookie(cookieStore.get(MOTION_COOKIE)?.value) ?? DEFAULT_MOTION_LEVEL;
  const accent = accentFromCookie(cookieStore.get(ACCENT_COOKIE)?.value) ?? DEFAULT_ACCENT_COLOUR;
  return (
    <html
      lang={locale}
      data-theme="dark"
      data-motion={motion}
      data-accent={accent}
      suppressHydrationWarning
    >
      <body>
        <NextIntlClientProvider>
          <Providers>{children}</Providers>
        </NextIntlClientProvider>
        <ServiceWorkerRegistration />
        <ExternalLinkFallback />
      </body>
    </html>
  );
}
