/**
 * The workspace this browser was in last (issue #307).
 *
 * There is no "default workspace" setting: a person orders their workspaces
 * (`exo_workspace_reorder`), and `/arbeitsbereich` used to open the first of
 * that list whatever they had been working in. The logo and the bare entry
 * point now open the one they left, which is what "home" means to somebody
 * who works in one workspace for a week and in another the next.
 *
 * A per-browser convenience, so `localStorage` and nothing stored on the
 * account: a blocked or empty storage falls back to the first workspace,
 * which is exactly the old behaviour.
 */

export const LAST_WORKSPACE_STORAGE_KEY = 'exocortex.workspace.last';

export function rememberWorkspace(workspaceId: string): void {
  try {
    window.localStorage.setItem(LAST_WORKSPACE_STORAGE_KEY, workspaceId);
  } catch {
    // Storage refused (private window, blocked site data): nothing to keep.
  }
}

export function rememberedWorkspace(): string | null {
  try {
    return window.localStorage.getItem(LAST_WORKSPACE_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Which workspace to open: the remembered one while the person can still
 * reach it, otherwise the first in their own order. A workspace left or
 * deleted since is simply not in the list any more.
 */
export function pickLandingWorkspace<T extends { id: string }>(
  workspaces: readonly T[],
  remembered: string | null,
): T | undefined {
  const match =
    remembered === null ? undefined : workspaces.find((workspace) => workspace.id === remembered);
  return match ?? workspaces[0];
}
