import { type MotionLevel, motionLevelSchema } from '@exocortex/contracts';

/**
 * The browser's copy of the account's motion choice (issue #299). The server
 * writes it onto `<html data-motion>` in the first response, so a person who
 * chose stillness never sees a menu glide in the second before the session
 * has arrived. The account stays the authority: `MotionSync` moves the cookie
 * whenever the two disagree.
 */
export const MOTION_COOKIE = 'exocortex.motion';

export function motionFromCookie(value: string | undefined): MotionLevel | null {
  const parsed = motionLevelSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A year, `Lax` and `Secure` like the language cookie. */
export function writeMotionCookie(level: MotionLevel): void {
  const secure = window.location.protocol === 'https:' ? '; secure' : '';
  document.cookie = `${MOTION_COOKIE}=${level}; path=/; max-age=31536000; samesite=lax${secure}`;
}
