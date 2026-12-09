/**
 * The workspace this browser was in last (issue #307).
 *
 * The default of what the logo opens. Since issue #369 an account can name a
 * workspace instead (`homeWorkspaceId` in its preferences), which then wins
 * on every device; this stays the fallback when none is chosen or the chosen
 * one is gone. Before that, a person orders their workspaces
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
 * Which workspace to open: the one the account chose for the logo (issue
 * #369), else the remembered one, each only while the person can still reach
 * it, otherwise the first in their own order. A workspace left or deleted
 * since is simply not in the list any more.
 */
export function pickLandingWorkspace<T extends { id: string }>(
  workspaces: readonly T[],
  remembered: string | null,
  chosen: string | null = null,
): T | undefined {
  const find = (id: string | null) =>
    id === null ? undefined : workspaces.find((workspace) => workspace.id === id);
  return find(chosen) ?? find(remembered) ?? workspaces[0];
}
