/**
 * The arithmetic behind `scripts/tsc-in-budget.mjs`: which tsc may start now,
 * and how much a project is expected to need. Pure, so the gate suite can
 * check the decisions without starting a compiler.
 *
 * Why it exists (issue #325, then again 2026-12-01): TypeScript 7 already
 * checks one project on four threads, and turbo runs four projects at once.
 * Measured uncached, `apps/api` peaks at 1.9 GB, `apps/web` at 1.6 GB,
 * `packages/mcp-tools` at 1.2 GB and `apps/worker` at 1.0 GB. Whether two of
 * them overlapped was down to turbo's order, so the same tree passed the 4G
 * typecheck limit one day and was killed at it the next. A lower concurrency
 * only moves the day the projects have grown into it; a list of heavy
 * projects goes stale. What stays true is to ask, before each start, whether
 * the memory this project needed last time still fits beside what is
 * running.
 */

const MIB = 1024 * 1024;

/** What one tsc needs before it has ever been measured on this machine. */
export const UNKNOWN_PROJECT_MIB = 1536;

/**
 * Beside the compiler itself, every task holds a `pnpm run`, this wrapper and
 * the `tsc` shim: three Node processes, measured at about 50 MiB each.
 */
export const TASK_OVERHEAD_MIB = 160;

/** A project grows between two runs; ten percent covers a day's work. */
export const GROWTH_FACTOR = 1.1;

/**
 * What the scope keeps free of reservations: turbo, the root pnpm and the
 * page cache the kernel charges to the scope before it reclaims it.
 */
export function reserveMiB(limitMiB) {
  return Math.max(384, Math.round(limitMiB * 0.1));
}

/**
 * A cgroup's `memory.max` as MiB, or `null` when there is no limit to plan
 * against ("max", empty, unreadable).
 */
export function parseMemoryMax(text) {
  const value = String(text ?? '').trim();
  if (!/^\d+$/.test(value)) return null;
  return Math.floor(Number(value) / MIB);
}

/** How many of a project's last runs the plan remembers. */
export const REMEMBERED_RUNS = 20;

/**
 * The peaks remembered for one project after a run that peaked at `peakMiB`,
 * newest last. Several, not one: `apps/web` checks incrementally, so a run
 * with nothing changed needs 0.6 GB and the next one after an edit 1.6 GB, and
 * the plan has to be made for the second.
 */
export function recordPeak(previous, peakMiB) {
  const runs = Array.isArray(previous) ? previous : typeof previous === 'number' ? [previous] : [];
  return [...runs, peakMiB].slice(-REMEMBERED_RUNS);
}

/** The peak to plan with: the largest remembered, or `undefined` for none. */
export function plannedPeak(recorded) {
  const runs = Array.isArray(recorded) ? recorded : typeof recorded === 'number' ? [recorded] : [];
  const valid = runs.filter((mib) => typeof mib === 'number' && mib > 0);
  return valid.length === 0 ? undefined : Math.max(...valid);
}

/** The reservation for a project whose last peak is `peakMiB` (or unknown). */
export function needMiB(peakMiB) {
  const peak = typeof peakMiB === 'number' && peakMiB > 0 ? peakMiB : UNKNOWN_PROJECT_MIB;
  return Math.ceil(peak * GROWTH_FACTOR) + TASK_OVERHEAD_MIB;
}

/**
 * Whether a task needing `need` MiB may start beside the `held` reservations.
 * Alone it always may: a project larger than the whole budget then runs by
 * itself and the scope's own limit says so, instead of waiting for ever.
 */
export function mayStart({ held, need, limitMiB }) {
  const inUse = held.reduce((sum, mib) => sum + mib, 0);
  if (held.length === 0) return true;
  return inUse + need <= limitMiB - reserveMiB(limitMiB);
}

/**
 * The line to print after a run whose peak took most of the budget, or `null`.
 * Said while there is still room, so the limit is raised (or the project
 * slimmed) on a quiet day rather than on the day a deploy is killed.
 */
export function headroomWarning({ key, peakMiB, limitMiB }) {
  const usable = limitMiB - reserveMiB(limitMiB);
  if (needMiB(peakMiB) <= usable * 0.75) return null;
  return (
    `${key}: tsc peaked at ${peakMiB} MiB of a ${limitMiB} MiB typecheck limit. ` +
    'It still runs, alone if it has to; once it no longer fits at all the limit ' +
    '(EXOCORTEX_TYPECHECK_MEMORY_MAX) or the project has to change.'
  );
}

/**
 * Creates the shared ledger while other tasks may be removing it.
 *
 * `mkdir` with `recursive` finds the directory there, looks at it, and fails
 * with ENOENT when the last task of the moment before took it away in between.
 * That ended a CI run whose code was right, so it is simply tried again.
 */
export function ensureLedger(make, attempts = 50) {
  for (let left = attempts; ; left -= 1) {
    try {
      make();
      return;
    } catch (error) {
      if (error.code !== 'ENOENT' || left <= 1) throw error;
    }
  }
}
