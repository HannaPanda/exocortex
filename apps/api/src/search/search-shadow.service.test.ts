import { describe, expect, it } from 'vitest';

import { resolveSettings, type Settings } from '@exocortex/contracts';
import { createLogger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';

import { type SettingsService } from '../platform/settings.service';

import { SearchShadowService, shadowJob } from './search-shadow.service';

const logger = createLogger({ name: 'api-test', level: 'silent' });

function settingsWith(rows: { key: string; value: unknown }[]): Settings {
  return resolveSettings({ rows, env: {} }).settings;
}

const results = Array.from({ length: 12 }, (_, index) => ({
  documentId: `document-${String(index).padStart(4, '0')}`,
  title: index === 0 ? 'Steuer 2025' : `Seite ${index}`,
  snippet: index === 1 ? 'die <mark>Steuer</mark> ... bis Mai' : 'nichts davon',
}));

function service(rows: { key: string; value: unknown }[]) {
  const queued: unknown[] = [];
  const queues = {
    enqueueDebounced: async (_name: string, payload: unknown, options: { jobId: string }) => {
      queued.push({ payload, jobId: options.jobId });
      return options.jobId;
    },
  } as unknown as QueueRegistry;
  const settings = {
    getForWorkspace: async () => settingsWith(rows),
  } as unknown as SettingsService;
  return { queued, shadow: new SearchShadowService(queues, settings, logger) };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('shadowJob', () => {
  it('takes the first page, as plain excerpts, and marks the literal matches', () => {
    const job = shadowJob({ workspaceId: 'workspace-1', query: 'Steuer', results });
    expect(job.candidates).toHaveLength(10);
    expect(job.candidates[0]).toMatchObject({ rank: 1, keywordMatch: true });
    expect(job.candidates[1]).toMatchObject({
      rank: 2,
      excerpt: 'die Steuer ... bis Mai',
      keywordMatch: true,
    });
    expect(job.candidates[2]).toMatchObject({ rank: 3, keywordMatch: false });
  });
});

describe('SearchShadowService', () => {
  it('queues nothing while the workspace has not switched it on', async () => {
    const { queued, shadow } = service([]);
    shadow.observe({ workspaceId: 'workspace-1', userId: 'user-1', query: 'Steuer', results });
    await settle();
    expect(queued).toEqual([]);
  });

  it('queues nothing under the kill switch', async () => {
    const { queued, shadow } = service([
      { key: 'search.rerankShadow', value: true },
      { key: 'ai.decisionsEnabled', value: false },
    ]);
    shadow.observe({ workspaceId: 'workspace-1', userId: 'user-1', query: 'Steuer', results });
    await settle();
    expect(queued).toEqual([]);
  });

  it('queues one debounced job per person and workspace when switched on', async () => {
    const { queued, shadow } = service([{ key: 'search.rerankShadow', value: true }]);
    shadow.observe({ workspaceId: 'workspace-1', userId: 'user-1', query: 'Steuer', results });
    await settle();
    expect(queued).toEqual([
      expect.objectContaining({ jobId: 'search-shadow-workspace-1-user-1' }),
    ]);
  });

  it('swallows a queue that refuses, because the search has long answered', async () => {
    const settings = {
      getForWorkspace: async () => settingsWith([{ key: 'search.rerankShadow', value: true }]),
    } as unknown as SettingsService;
    const queues = {
      enqueueDebounced: async () => Promise.reject(new Error('redis down')),
    } as unknown as QueueRegistry;
    const shadow = new SearchShadowService(queues, settings, logger);
    expect(() =>
      shadow.observe({ workspaceId: 'workspace-1', userId: 'user-1', query: 'x', results }),
    ).not.toThrow();
    await settle();
  });
});
