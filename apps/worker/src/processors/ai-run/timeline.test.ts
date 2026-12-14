import { describe, expect, it, vi } from 'vitest';

import { AI_RUN_EVENT_LIMIT, type AiRunEventData } from '@exocortex/contracts';
import { type PrismaClient, type ToolUsageTally } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { RunTimeline } from './timeline';

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
} as unknown as Logger;

const retry: AiRunEventData = { kind: 'truncation_retry', data: { attempt: 1, toolCall: false } };

function fakePrisma(create: (args: { data: { sequence: number } }) => Promise<unknown>) {
  return { aiRunEvent: { create } } as unknown as PrismaClient;
}

describe('the run timeline (issue #145)', () => {
  it('numbers steps in the order they were recorded', async () => {
    const sequences: number[] = [];
    const timeline = new RunTimeline(
      fakePrisma(async ({ data }) => {
        sequences.push(data.sequence);
      }),
      'run-1',
      logger,
    );
    timeline.record(retry);
    timeline.record(retry);
    timeline.record(retry);
    await timeline.flush();
    expect(sequences).toEqual([1, 2, 3]);
  });

  it('never fails the run over a step it could not write', async () => {
    let calls = 0;
    const timeline = new RunTimeline(
      fakePrisma(async () => {
        calls += 1;
        if (calls === 1) throw new Error('connection lost');
      }),
      'run-1',
      logger,
    );
    timeline.record(retry);
    timeline.record(retry);
    await expect(timeline.flush()).resolves.toBeUndefined();
    expect(calls).toBe(2);
  });

  it('stops at the event limit instead of growing without bound', async () => {
    let calls = 0;
    const timeline = new RunTimeline(
      fakePrisma(async () => {
        calls += 1;
      }),
      'run-1',
      logger,
    );
    for (let index = 0; index < AI_RUN_EVENT_LIMIT + 5; index += 1) timeline.record(retry);
    await timeline.flush();
    expect(calls).toBe(AI_RUN_EVENT_LIMIT);
  });

  it('records a measured step only when the description asks for one', async () => {
    const kinds: string[] = [];
    const timeline = new RunTimeline(
      fakePrisma(async (args) => {
        kinds.push((args.data as unknown as { kind: string }).kind);
      }),
      'run-1',
      logger,
    );
    await timeline.timed(
      async () => ({ compacted: false }),
      (result) =>
        result.compacted
          ? { kind: 'compaction', data: { summarizedMessages: 4, trigger: 'prepare' } }
          : null,
    );
    await timeline.timed(
      async () => ({ compacted: true }),
      () => ({ kind: 'compaction', data: { summarizedMessages: 4, trigger: 'prepare' } }),
    );
    await timeline.flush();
    expect(kinds).toEqual(['compaction']);
  });
});

describe('counting the built-in AI tool calls (issue #402)', () => {
  function toolCall(toolName: string, status: string): AiRunEventData {
    return {
      kind: 'tool_call',
      data: {
        iteration: 1,
        toolName,
        status,
        target: null,
        resultChars: 0,
        resultTruncated: false,
        untrustedOrigin: null,
        repeated: false,
        pausedRun: false,
        failureCode: null,
      },
    } as AiRunEventData;
  }

  it('counts every call that ran, past the timeline limit, and nothing else', () => {
    const counted: unknown[] = [];
    const tally = { record: (entry: unknown) => counted.push(entry) } as unknown as ToolUsageTally;
    const timeline = new RunTimeline(
      fakePrisma(async () => undefined),
      'run-1',
      logger,
      tally,
    );
    for (let index = 0; index < AI_RUN_EVENT_LIMIT; index += 1) timeline.record(retry);
    const at = new Date('2026-12-14T10:00:00.000Z');
    timeline.record(toolCall('exo_page_read', 'succeeded'), { at });
    timeline.record(toolCall('exo_page_write', 'refused'), { at });
    timeline.record(toolCall('exo_search', 'failed'), { at });
    timeline.record(toolCall('exo_search', 'skipped'), { at });
    timeline.record(toolCall('exo_search', 'undelivered'), { at });
    timeline.record(toolCall('mcp_health__health_markers', 'succeeded'), { at });
    timeline.record(toolCall('default_api:exo_search', 'succeeded'), { at });
    expect(counted).toEqual([
      { tool: 'exo_page_read', surface: 'ai', outcome: 'ok', at },
      { tool: 'exo_page_write', surface: 'ai', outcome: 'refused', at },
      { tool: 'exo_search', surface: 'ai', outcome: 'error', at },
    ]);
  });
});
