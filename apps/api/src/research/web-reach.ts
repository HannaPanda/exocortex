import { AppError } from '../common/app-error';
import { currentAiRunId } from '../common/correlation';
import { type SettingsService } from '../platform/settings.service';

/**
 * Whether a run of the built-in AI may make this deployment request an
 * address it chose (issue #425, ADR-033).
 *
 * For a run, reading a link's title or importing a file from an address is
 * web research like reading the page: a request this host makes to a place
 * the run named. So it follows `ai.webResearchEnabled`, with the refusal
 * `exo_web_fetch` gets. A person in the browser and an external agent with
 * its own credential are not asked: pasting a link or importing a picture is
 * their own act (issues #322 and #212), not the AI's.
 *
 * Decided by the credential: the run comes from the signed claim of the
 * worker's service token (`currentAiRunId`), never from the request. The
 * per-run count lives in the worker (`WEB_REACH_TOOLS`), because only the
 * loop knows what a run is; this is the half the loop cannot skip.
 */
export async function assertRunMayReachTheWeb(
  settings: Pick<SettingsService, 'getForWorkspace'>,
  workspaceId: string,
): Promise<void> {
  if (currentAiRunId() === undefined) return;
  const values = await settings.getForWorkspace(workspaceId);
  if (!values['ai.enabled'] || !values['ai.webResearchEnabled']) {
    throw new AppError('web_research_unavailable', 'Web research is switched off');
  }
}
