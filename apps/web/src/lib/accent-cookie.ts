import { type AccentColour, accentColourSchema } from '@exocortex/contracts';

/**
 * The browser's copy of the account's accent colour (issue #371). The server
 * writes it onto `<html data-accent>` in the first response, so a person who
 * chose violet never sees the page flash amber before the session has
 * arrived. The account stays the authority: `AccentSync` moves the cookie
 * whenever the two disagree.
 */
export const ACCENT_COOKIE = 'exocortex.accent';

export function accentFromCookie(value: string | undefined): AccentColour | null {
  const parsed = accentColourSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A year, `Lax` and `Secure` like the language cookie. */
export function writeAccentCookie(accent: AccentColour): void {
  const secure = window.location.protocol === 'https:' ? '; secure' : '';
  document.cookie = `${ACCENT_COOKIE}=${accent}; path=/; max-age=31536000; samesite=lax${secure}`;
}
