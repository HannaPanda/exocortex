import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refreshDatabaseRows, ROWS_REFRESH_MS_PER_REQUEST } from './database-rows-refresh';

/** A database on screen whose rows take `pages` requests to read. */
async function openView(pages: number) {
  const client = new QueryClient();
  const read = vi.fn(() => Promise.resolve({ pages: Array.from({ length: pages }, () => ({})) }));
  const observer = new QueryObserver(client, {
    queryKey: ['database', 'db', 'rows', 'view', 'pages'],
    queryFn: read,
  });
  const close = observer.subscribe(() => undefined);
  await vi.advanceTimersByTimeAsync(0);
  read.mockClear();
  return { client, read, close };
}

describe('refreshDatabaseRows (issue #447)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reads at once after a single change', async () => {
    const { client, read, close } = await openView(1);
    await refreshDatabaseRows(client, 'db');
    expect(read).toHaveBeenCalledTimes(1);
    close();
  });

  it('answers a hundred events with two refreshes, not a hundred', async () => {
    const { client, read, close } = await openView(3);
    for (let event = 0; event < 100; event += 1) {
      void refreshDatabaseRows(client, 'db');
      await vi.advanceTimersByTimeAsync(5);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(2);
    close();
  });

  it('gives a view of many pages more time between two refreshes', async () => {
    const { client, read, close } = await openView(5);
    await refreshDatabaseRows(client, 'db');
    void refreshDatabaseRows(client, 'db');
    await vi.advanceTimersByTimeAsync(5 * ROWS_REFRESH_MS_PER_REQUEST - 1);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(2);
    close();
  });

  it('is done only when a refresh that started after the call is', async () => {
    const { client, read, close } = await openView(1);
    await refreshDatabaseRows(client, 'db');
    let done = false;
    void refreshDatabaseRows(client, 'db').then(() => (done = true));
    await vi.advanceTimersByTimeAsync(ROWS_REFRESH_MS_PER_REQUEST - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    close();
  });
});
