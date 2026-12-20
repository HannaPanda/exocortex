import { describe, expect, it } from 'vitest';

import {
  aiRunStreamClosedSchema,
  aiRunStreamGapSchema,
  type ApplicationEvent,
  applicationEventSchema,
} from '@exocortex/contracts';

import {
  closedFrame,
  eventForReader,
  gapFrame,
  parseLastEventId,
  sseFrame,
  terminalEventFromRow,
  type TerminalRunRow,
} from './run-stream-frames';

const envelope = {
  workspaceId: 'wksp0001',
  correlationId: 'corr0001',
  emittedAt: '2026-12-20T10:00:00.000Z',
};

function progress(recipientUserId: string | null, runId = 'run00001'): ApplicationEvent {
  return {
    ...envelope,
    type: 'ai.run.progress',
    payload: { runId, status: 'running', delta: 'Hallo', sequence: 3, recipientUserId },
  };
}

function dataOf(frame: string): unknown {
  const line = frame.split('\n').find((entry) => entry.startsWith('data: '));
  return JSON.parse(line?.slice('data: '.length) ?? 'null') as unknown;
}

function row(overrides: Partial<TerminalRunRow>): TerminalRunRow {
  return {
    id: 'run00001',
    workspaceId: 'wksp0001',
    createdById: 'user0001',
    kind: 'CHAT',
    workItemId: null,
    evalAttemptId: null,
    status: 'COMPLETED',
    resultText: 'Fertig.',
    usage: { inputTokens: 10, outputTokens: 5 },
    errorCode: null,
    errorDetail: null,
    errorDetailKey: null,
    errorDetailArgs: null,
    finishedAt: new Date('2026-12-20T10:01:00.000Z'),
    ...overrides,
  };
}

describe('sseFrame', () => {
  it('writes id, event and one line of data, ended by a blank line', () => {
    expect(sseFrame('ai.run.progress', { a: 'zwei\nZeilen' }, 7)).toBe(
      'id: 7\nevent: ai.run.progress\ndata: {"a":"zwei\\nZeilen"}\n\n',
    );
    expect(sseFrame('ai.run.phase', { b: 1 })).toBe('event: ai.run.phase\ndata: {"b":1}\n\n');
  });

  it('writes the stream’s own messages in their contract shape', () => {
    expect(aiRunStreamGapSchema.parse(dataOf(gapFrame('run00001', 2, 9)))).toEqual({
      type: 'ai.run.gap',
      payload: { runId: 'run00001', afterSequence: 2, nextSequence: 9 },
    });
    expect(aiRunStreamClosedSchema.parse(dataOf(closedFrame('run00001', 'reconnect')))).toEqual({
      type: 'ai.run.stream_closed',
      payload: { runId: 'run00001', reason: 'reconnect' },
    });
  });
});

describe('parseLastEventId', () => {
  it('reads a sequence and nothing else', () => {
    expect(parseLastEventId('42')).toBe(42);
    expect(parseLastEventId(' 42 ')).toBe(42);
    expect(parseLastEventId(['5', '9'])).toBe(5);
    for (const value of [undefined, '', '-1', '4.5', 'abc', '1e3', '9'.repeat(20)]) {
      expect(parseLastEventId(value), String(value)).toBe(0);
    }
  });
});

describe('eventForReader', () => {
  it('passes the run’s own events and nothing of another run or kind', () => {
    expect(eventForReader(progress(null), 'run00001', 'user0002')).toEqual(progress(null));
    expect(eventForReader(progress(null, 'run00002'), 'run00001', 'user0001')).toBeNull();
    const toolCall: ApplicationEvent = {
      ...envelope,
      type: 'ai.run.tool_call',
      payload: {
        runId: 'run00001',
        iteration: 1,
        toolName: 'exo_search',
        status: 'started',
        target: null,
        subject: null,
      },
    };
    expect(eventForReader(toolCall, 'run00001', 'user0001')).toEqual(toolCall);
    const other: ApplicationEvent = {
      ...envelope,
      type: 'database.property.changed',
      payload: { documentId: 'page0001' },
    };
    expect(eventForReader(other, 'run00001', 'user0001')).toBeNull();
  });

  it('hands a requester-only run’s text to its requester alone', () => {
    expect(eventForReader(progress('user0001'), 'run00001', 'user0001')).toEqual(
      progress('user0001'),
    );
    const forOthers = eventForReader(progress('user0001'), 'run00001', 'user0002');
    expect(forOthers?.type).toBe('ai.run.progress');
    expect(forOthers?.payload).toMatchObject({ delta: '', recipientUserId: null });
  });

  it('gives the reasoning to the person it names and to nobody else', () => {
    const reasoning: ApplicationEvent = {
      ...envelope,
      type: 'ai.run.reasoning',
      payload: {
        runId: 'run00001',
        recipientUserId: 'user0001',
        turn: 1,
        delta: 'hmm',
        sequence: 1,
      },
    };
    expect(eventForReader(reasoning, 'run00001', 'user0001')).toEqual(reasoning);
    expect(eventForReader(reasoning, 'run00001', 'user0002')).toBeNull();
  });
});

describe('terminalEventFromRow', () => {
  it('says nothing while the run is going', () => {
    expect(terminalEventFromRow(row({ status: 'RUNNING' }), 'corr0001')).toBeNull();
    expect(terminalEventFromRow(row({ status: 'PENDING' }), 'corr0001')).toBeNull();
  });

  it('tells a completed run as the worker would have, with its answer', () => {
    const event = applicationEventSchema.parse(terminalEventFromRow(row({}), 'corr0001'));
    expect(event).toMatchObject({
      type: 'ai.run.completed',
      workspaceId: 'wksp0001',
      emittedAt: '2026-12-20T10:01:00.000Z',
      payload: {
        runId: 'run00001',
        status: 'completed',
        text: 'Fertig.',
        recipientUserId: 'user0001',
      },
    });
  });

  it('tells a failure, a cancellation and a timeout with their codes', () => {
    const failed = applicationEventSchema.parse(
      terminalEventFromRow(
        row({
          status: 'FAILED',
          errorCode: 'ai_tool_limit_exceeded',
          errorDetail: 'Zu viele Aufrufe',
          errorDetailKey: 'toolLimit',
          errorDetailArgs: { calls: 30 },
        }),
        'corr0001',
      ),
    );
    expect(failed).toMatchObject({
      type: 'ai.run.failed',
      payload: {
        status: 'failed',
        errorCode: 'ai_tool_limit_exceeded',
        detail: 'Zu viele Aufrufe',
        detailKey: 'toolLimit',
        detailArgs: { calls: 30 },
      },
    });
    expect(terminalEventFromRow(row({ status: 'CANCELLED' }), 'corr0001')?.payload).toMatchObject({
      status: 'cancelled',
      errorCode: 'ai_cancelled',
    });
    expect(
      terminalEventFromRow(row({ status: 'TIMED_OUT', errorCode: 'ai_timeout' }), 'corr0001')
        ?.payload,
    ).toMatchObject({ status: 'timed_out', errorCode: 'ai_timeout' });
  });

  it('names no recipient for a run its workspace shares', () => {
    expect(
      terminalEventFromRow(row({ workItemId: 'item0001' }), 'corr0001')?.payload,
    ).toMatchObject({
      recipientUserId: null,
    });
  });
});
