'use client';

import * as React from 'react';

import { ACCENT_ATTRIBUTE } from '@exocortex/ui';

import { writeAccentCookie } from '@/lib/accent-cookie';
import { useAccentPreference } from '@/lib/api/accent-preference';

/**
 * Puts the account's accent colour onto the root element (issue #371), where
 * `tokens.css` swaps the signal scale, and keeps the cookie the server
 * renders the next page from in step. Nothing is written before the
 * preferences have loaded: until then the server's attribute, taken from that
 * cookie, is the best answer there is.
 */
export function AccentSync() {
  const { accent, loaded } = useAccentPreference();

  React.useEffect(() => {
    if (!loaded) return;
    const root = document.documentElement;
    if (root.getAttribute(ACCENT_ATTRIBUTE) === accent) return;
    root.setAttribute(ACCENT_ATTRIBUTE, accent);
    writeAccentCookie(accent);
  }, [accent, loaded]);

  return null;
}
