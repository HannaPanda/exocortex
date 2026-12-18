import { AppError } from '../common/app-error';

/**
 * Resolves the target of a notification against this deployment (issue #30,
 * issue #211).
 *
 * A notification is tapped without being read, so the address behind it may
 * only ever be this application. An absolute address elsewhere is refused
 * rather than quietly dropped: a caller that meant to link somewhere should
 * hear that it cannot. Null when there is no target.
 */
export function notificationTarget(appUrl: string, url: string | undefined): string | null {
  if (url === undefined || url.trim() === '') return null;
  const base = appUrl.replace(/\/$/, '');
  let resolved: URL;
  try {
    resolved = new URL(url, `${base}/`);
  } catch {
    throw AppError.validation('The notification target is not a URL');
  }
  if (resolved.origin !== new URL(base).origin) {
    throw AppError.validation('A notification may only point at this installation');
  }
  return resolved.toString();
}
