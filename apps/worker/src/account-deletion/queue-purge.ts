import { QUEUE_NAMES } from '@exocortex/contracts';
import { type Job, type QueueRegistry } from '@exocortex/queue';

import { type QueuePurge } from '../processors/account-deletion';

/** The states a job can be removed from; an active one is finishing and goes on its own. */
type RemovableState = 'waiting' | 'delayed' | 'prioritized' | 'failed';
const REMOVABLE_STATES: readonly RemovableState[] = ['waiting', 'delayed', 'prioritized', 'failed'];

/** How many jobs per queue and state are read at once. */
const PAGE = 500;

/**
 * Where an account deletion (issue #150, ADR-131) finds the account in Redis.
 *
 * - `memory-capture` carries a whole session transcript and keeps a failed
 *   job for seven days (found in stage 1); its payload names the account.
 * - `push` names the account; `mail` names its address.
 * - `exocortex:mcp:tool-list:<userId>:<session>` keys remember the tool
 *   catalogue an MCP session last saw (ADR-122).
 *
 * Every other queue carries ids of pages, runs or rows that the deletion
 * removes anyway, and a job that finds its row gone ends without effect.
 */
export function createQueuePurge(queues: QueueRegistry): QueuePurge {
  return async ({ userId, email }) => {
    let removed = 0;
    const address = email?.toLowerCase() ?? null;
    const matches: {
      name: (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
      test: (data: unknown) => boolean;
    }[] = [
      { name: QUEUE_NAMES.memoryCapture, test: (data) => field(data, 'userId') === userId },
      { name: QUEUE_NAMES.push, test: (data) => field(data, 'userId') === userId },
      {
        name: QUEUE_NAMES.mail,
        test: (data) => address !== null && field(data, 'recipient')?.toLowerCase() === address,
      },
    ];
    for (const { name, test } of matches) {
      const queue = queues.getQueue(name);
      for (const state of REMOVABLE_STATES) removed += await removeMatching(queue, state, test);
    }

    removed += await queues.deleteKeysMatching(`exocortex:mcp:tool-list:${userId}:*`);

    return removed;
  };
}

/**
 * Removes the jobs of one state that pass `test`. Removing a job shifts the
 * ones behind it forward, so the next page starts after the jobs that were
 * kept, not after the page's end.
 */
async function removeMatching(
  queue: { getJobs: (states: RemovableState[], start: number, end: number) => Promise<Job[]> },
  state: RemovableState,
  test: (data: unknown) => boolean,
): Promise<number> {
  let removed = 0;
  let start = 0;
  for (;;) {
    const jobs = await queue.getJobs([state], start, start + PAGE - 1);
    let kept = 0;
    for (const job of jobs) {
      if (test(job.data)) {
        await job.remove();
        removed += 1;
      } else {
        kept += 1;
      }
    }
    if (jobs.length < PAGE) return removed;
    start += kept;
  }
}

function field(data: unknown, key: string): string | null {
  if (data === null || typeof data !== 'object') return null;
  const value = (data as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}
