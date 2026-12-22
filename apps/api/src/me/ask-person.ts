import { type AuthenticatedRequest } from '../auth/session.guard';
import { AppError } from '../common/app-error';

/**
 * The switch decides whether a client has to ask its person (issue #445), so
 * no client may turn it: an agent that could would switch the question off and
 * go on. An unknown credential counts as a client.
 */
export function assertAskPersonFromBrowser(request: AuthenticatedRequest): void {
  if (request.exocortexCredential === 'session') return;
  throw new AppError(
    'ask_person_browser_only',
    'Whether a client asks its person is decided in the browser only',
  );
}
