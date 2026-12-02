'use client';

import { useRouter } from 'next/navigation';
import { useTimeZone } from 'next-intl';
import * as React from 'react';

import { TIME_ZONE_COOKIE, validTimeZone } from '@exocortex/i18n';

import { useSessionQuery } from '@/lib/api/session-queries';

/** This browser's own zone, or `null` where the runtime does not say. */
export function deviceTimeZone(): string | null {
  try {
    return validTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return null;
  }
}

/**
 * The zone this page should be rendered in: the account's own choice when it
 * made one (issue #328), this device's zone otherwise (issue #98).
 */
export function targetTimeZone(chosen: string | null | undefined, device: string | null) {
  return validTimeZone(chosen) ?? device;
}

/**
 * Hands the zone times are read in to the server (issues #98 and #328).
 *
 * The server formats dates in the zone of the `exocortex.tz` cookie, and
 * before this browser ever sent one it guesses. That zone is the account's
 * own when it chose one, the device's otherwise. When the page was rendered
 * in another, the cookie is written and the server components render again:
 * once per device, after travelling, and after the choice changed in the
 * settings (which refreshes the session on every tab of the account).
 *
 * It waits for the session, because a page rendered in the account's zone
 * would otherwise be moved to the device's and back on every load. A
 * signed-out page has no account and gets the device's zone, as before.
 */
export function TimeZoneSync() {
  const rendered = useTimeZone();
  const router = useRouter();
  const session = useSessionQuery();
  const known = session.isSuccess || session.isError;
  const chosen = session.data?.user?.timeZone ?? null;

  React.useEffect(() => {
    if (!known) return;
    const target = targetTimeZone(chosen, deviceTimeZone());
    if (target === null || target === rendered) return;
    const secure = window.location.protocol === 'https:' ? '; secure' : '';
    document.cookie = `${TIME_ZONE_COOKIE}=${target}; path=/; max-age=31536000; samesite=lax${secure}`;
    router.refresh();
  }, [known, chosen, rendered, router]);

  return null;
}
