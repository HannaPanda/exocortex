'use client';

import * as React from 'react';

import { MOTION_ATTRIBUTE } from '@exocortex/ui';

import { useMotionPreference } from '@/lib/api/preferences-queries';
import { writeMotionCookie } from '@/lib/motion-cookie';

/**
 * Puts the account's motion choice onto the root element (issue #299), where
 * the stylesheet and `prefersReducedMotion()` read it, and keeps the cookie
 * the server renders the next page from in step. Nothing is written before
 * the preferences have loaded: until then the server's attribute, taken from
 * that cookie, is the best answer there is.
 */
export function MotionSync() {
  const { level, loaded } = useMotionPreference();

  React.useEffect(() => {
    if (!loaded) return;
    const root = document.documentElement;
    if (root.getAttribute(MOTION_ATTRIBUTE) === level) return;
    root.setAttribute(MOTION_ATTRIBUTE, level);
    writeMotionCookie(level);
  }, [level, loaded]);

  return null;
}
