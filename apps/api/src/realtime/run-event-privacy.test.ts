import { describe, expect, it } from 'vitest';

import { aiRunRecipient, type ApplicationEvent } from '@exocortex/contracts';

import { splitRunEvent } from './run-event-privacy';

const base = {
  workspaceId: 'ws_1',
  correlationId: 'corr_1',
  emittedAt: '2026-12-05T10:00:00.000Z',
} as const;

describe('splitRunEvent (issue #357)', () => {
  it('hands the room a progress event without its text', () => {
    const event: ApplicationEvent = {
      ...base,
      type: 'ai.run.progress',
      payload: {
        runId: 'run_1',
        status: 'running',
        delta: 'Die Steuer',
        sequence: 3,
        recipientUserId: 'user_1',
      },
    };
    const split = splitRunEvent(event);
    expect(split?.recipientUserId).toBe('user_1');
    expect(split?.forRoom.payload).toEqual({
      runId: 'run_1',
      status: 'running',
      delta: '',
      sequence: 3,
      recipientUserId: null,
    });
  });

  it('hands the room a completed event without the answer or the usage', () => {
    const event: ApplicationEvent = {
      ...base,
      type: 'ai.run.completed',
      payload: {
        runId: 'run_1',
        status: 'completed',
        text: 'Die Antwort',
        usage: {
          inputTokens: 1,
          outputTokens: 2,
          cachedInputTokens: 0,
          provider: 'openrouter',
          model: 'a/b',
          providerCostMicroUsd: null,
          durationMs: 5,
        },
        recipientUserId: 'user_1',
      },
    };
    const split = splitRunEvent(event);
    expect(JSON.stringify(split?.forRoom)).not.toContain('Die Antwort');
    expect(split?.forRoom.payload).toMatchObject({ runId: 'run_1', text: '', usage: null });
  });

  it('hands the room a failure without the reason or the diagnosis', () => {
    const event: ApplicationEvent = {
      ...base,
      type: 'ai.run.failed',
      payload: {
        runId: 'run_1',
        status: 'failed',
        errorCode: 'ai_tool_limit_exceeded',
        reason: 'zu viele Aufrufe auf der Seite Steuer',
        detail: 'Diagnose',
        detailKey: 'toolLimit',
        detailArgs: { calls: 3 },
        recipientUserId: 'user_1',
      },
    };
    expect(splitRunEvent(event)?.forRoom.payload).toEqual({
      runId: 'run_1',
      status: 'failed',
      errorCode: 'ai_tool_limit_exceeded',
      reason: '',
      detail: null,
      detailKey: null,
      detailArgs: null,
      recipientUserId: null,
    });
  });

  it('leaves a shared run and every other event to the room', () => {
    const shared: ApplicationEvent = {
      ...base,
      type: 'ai.run.completed',
      payload: {
        runId: 'run_2',
        status: 'completed',
        text: 'x',
        usage: null,
        recipientUserId: null,
      },
    };
    expect(splitRunEvent(shared)).toBeNull();
    const phase: ApplicationEvent = {
      ...base,
      type: 'ai.run.phase',
      payload: { runId: 'run_1', phase: 'generating' },
    };
    expect(splitRunEvent(phase)).toBeNull();
  });
});

describe('aiRunRecipient (issue #357)', () => {
  const chat = { kind: 'CHAT', workItemId: null, evalAttemptId: null, createdById: 'user_1' };

  it('addresses a chat run, a picture and a suggestion to the requester', () => {
    expect(aiRunRecipient(chat)).toBe('user_1');
    expect(aiRunRecipient({ ...chat, kind: 'IMAGE' })).toBe('user_1');
    expect(aiRunRecipient({ ...chat, kind: 'SUGGESTION' })).toBe('user_1');
  });

  it('leaves work item, eval and column fill runs with the workspace', () => {
    expect(aiRunRecipient({ ...chat, workItemId: 'wi_1' })).toBeNull();
    expect(aiRunRecipient({ ...chat, evalAttemptId: 'ea_1' })).toBeNull();
    expect(aiRunRecipient({ ...chat, kind: 'FILL' })).toBeNull();
  });
});
