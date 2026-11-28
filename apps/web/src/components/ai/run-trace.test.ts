import { describe, expect, it } from 'vitest';

import { type AiConversationMessage } from '@exocortex/contracts';

import {
  appendReasoning,
  appendToolEvent,
  hasReasoning,
  matchToolResults,
  type RunTraceStep,
  toolCallCount,
  toolEntries,
  toolResultsByRun,
} from './run-trace';

function message(
  id: string,
  role: AiConversationMessage['role'],
  runId: string | null,
  toolName: string | null = null,
): AiConversationMessage {
  return {
    id,
    conversationId: 'c1',
    role,
    content: `${id} content`,
    toolName,
    toolCallId: toolName === null ? null : `call-${id}`,
    isSummary: false,
    superseded: false,
    runId,
    attachments: [],
    createdAt: '2026-11-28T10:00:00.000Z',
  };
}

describe('run trace', () => {
  it('continues the thinking of one turn and opens a new step for the next', () => {
    let steps: RunTraceStep[] = [];
    steps = appendReasoning(steps, 1, 'Ich ');
    steps = appendReasoning(steps, 1, 'schaue nach.');
    steps = appendToolEvent(steps, 0, {
      toolName: 'exo_search',
      status: 'started',
      target: null,
      subject: null,
    });
    steps = appendReasoning(steps, 2, 'Gefunden.');

    expect(
      steps.map((step) => (step.kind === 'reasoning' ? step.text : step.entry.toolName)),
    ).toEqual(['Ich schaue nach.', 'exo_search', 'Gefunden.']);
  });

  it('turns a call announcement into its outcome instead of adding a second line', () => {
    let steps: RunTraceStep[] = [];
    steps = appendToolEvent(steps, 0, {
      toolName: 'exo_page_read',
      status: 'started',
      target: null,
      subject: null,
    });
    steps = appendToolEvent(steps, 0, {
      toolName: 'exo_page_read',
      status: 'succeeded',
      target: 'document:abc',
      subject: null,
    });

    expect(toolEntries(steps)).toEqual([
      expect.objectContaining({
        toolName: 'exo_page_read',
        status: 'succeeded',
        target: 'document:abc',
        subject: null,
      }),
    ]);
  });

  it('keeps two parallel calls of one tool apart, in order', () => {
    let steps: RunTraceStep[] = [];
    steps = appendToolEvent(steps, 0, {
      toolName: 'get',
      status: 'started',
      target: 'a',
      subject: null,
    });
    steps = appendToolEvent(steps, 0, {
      toolName: 'get',
      status: 'started',
      target: 'b',
      subject: null,
    });
    steps = appendToolEvent(steps, 0, {
      toolName: 'get',
      status: 'failed',
      target: 'a',
      subject: null,
    });

    const entries = toolEntries(steps);
    expect(entries.map((entry) => [entry.target, entry.status])).toEqual([
      ['a', 'failed'],
      ['b', 'started'],
    ]);
    expect(new Set(entries.map((entry) => entry.key)).size).toBe(2);
  });

  it('does not match an outcome to a call of an earlier iteration', () => {
    let steps: RunTraceStep[] = [];
    steps = appendToolEvent(steps, 0, {
      toolName: 'get',
      status: 'started',
      target: null,
      subject: null,
    });
    steps = appendToolEvent(steps, 1, {
      toolName: 'get',
      status: 'succeeded',
      target: null,
      subject: null,
    });

    expect(toolEntries(steps).map((entry) => entry.status)).toEqual(['started', 'succeeded']);
  });

  it('says whether there was any thinking at all', () => {
    const toolsOnly = appendToolEvent([], 0, {
      toolName: 'get',
      status: 'started',
      target: null,
      subject: null,
    });
    expect(hasReasoning(toolsOnly)).toBe(false);
    expect(hasReasoning(appendReasoning(toolsOnly, 1, 'Hm.'))).toBe(true);
  });

  it('hangs each stored result under the line that announced its call (#273)', () => {
    let steps: RunTraceStep[] = [];
    for (const toolName of ['exo_search', 'exo_page_read', 'exo_search']) {
      steps = appendToolEvent(steps, 0, {
        toolName,
        status: 'succeeded',
        target: null,
        subject: null,
      });
    }
    steps = appendToolEvent(steps, 1, {
      toolName: 'exo_page_write',
      status: 'started',
      target: null,
      subject: null,
    });
    const results = [
      message('m1', 'tool', 'r1', 'exo_search'),
      message('m2', 'tool', 'r1', 'exo_page_read'),
      message('m3', 'tool', 'r1', 'exo_search'),
      message('m4', 'tool', 'r1', 'exo_web_fetch'),
    ];

    const matched = matchToolResults(steps, results);
    expect(steps.map((step) => matched.byStep.get(step.key)?.id ?? null)).toEqual([
      'm1',
      'm2',
      'm3',
      null,
    ]);
    expect(matched.rest.map((result) => result.id)).toEqual(['m4']);
  });

  it('leaves every result on its own once the trace is gone', () => {
    const results = [message('m1', 'tool', 'r1', 'exo_search')];
    const matched = matchToolResults([], results);
    expect(matched.byStep.size).toBe(0);
    expect(matched.rest).toEqual(results);
    expect(toolCallCount([], results)).toBe(1);
  });

  it('collects the tool results per run and leaves older rows without a run alone', () => {
    const byRun = toolResultsByRun([
      message('u1', 'user', null),
      message('a1', 'assistant', 'r1'),
      message('t1', 'tool', 'r1', 'exo_search'),
      message('t2', 'tool', 'r2', 'exo_search'),
      message('t3', 'tool', 'r1', 'exo_page_read'),
      message('t4', 'tool', null, 'exo_search'),
    ]);
    expect([...byRun.keys()]).toEqual(['r1', 'r2']);
    expect(byRun.get('r1')?.map((result) => result.id)).toEqual(['t1', 't3']);
  });

  it('counts a call once, not a retry, and not again for its result', () => {
    let steps: RunTraceStep[] = [];
    steps = appendToolEvent(steps, 0, {
      toolName: 'exo_search',
      status: 'succeeded',
      target: null,
      subject: null,
    });
    steps = appendToolEvent(steps, 0, {
      toolName: '',
      status: 'retried',
      target: null,
      subject: null,
    });
    expect(toolCallCount(steps, [message('t1', 'tool', 'r1', 'exo_search')])).toBe(1);
  });
});
