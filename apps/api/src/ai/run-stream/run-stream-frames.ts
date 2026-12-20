import {
  aiRunRecipient,
  type AiRunStreamClosed,
  type AiRunStreamCloseReason,
  type AiRunStreamGap,
  aiUsageSchema,
  type ApplicationEvent,
  isAiRunStreamEventType,
} from '@exocortex/contracts';

import { splitRunEvent } from '../../realtime/run-event-privacy';

/** One SSE message. `data` is one line of JSON, which never contains a newline. */
export function sseFrame(type: string, data: unknown, id?: number): string {
  const idLine = id === undefined ? '' : `id: ${String(id)}\n`;
  return `${idLine}event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function gapFrame(runId: string, afterSequence: number, nextSequence: number): string {
  const message: AiRunStreamGap = {
    type: 'ai.run.gap',
    payload: { runId, afterSequence, nextSequence },
  };
  return sseFrame(message.type, message);
}

export function closedFrame(runId: string, reason: AiRunStreamCloseReason): string {
  const message: AiRunStreamClosed = { type: 'ai.run.stream_closed', payload: { runId, reason } };
  return sseFrame(message.type, message);
}

/**
 * The sequence a reconnecting client had, from `Last-Event-ID`; 0 for a
 * first connection or a value that is not one of ours.
 */
export function parseLastEventId(header: string | string[] | undefined): number {
  const value = (Array.isArray(header) ? header[0] : header)?.trim() ?? '';
  if (!/^\d{1,12}$/u.test(value)) return 0;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

/**
 * The event as this reader may see it, or `null` when it is not for them.
 *
 * Only the run's own events of the types a run stream carries. Reasoning
 * goes to the person it names and nobody else (ADR-087); a run that belongs
 * to the person who asked keeps its text for that person (ADR-108), and
 * anybody else gets the copy the workspace room gets (issue #357). The
 * route refuses such a reader before a stream opens, so the second rule is
 * the belt under that.
 */
export function eventForReader(
  event: ApplicationEvent,
  runId: string,
  userId: string,
): ApplicationEvent | null {
  if (!isAiRunStreamEventType(event.type)) return null;
  if (!('runId' in event.payload) || event.payload.runId !== runId) return null;
  if (event.type === 'ai.run.reasoning') {
    return event.payload.recipientUserId === userId ? event : null;
  }
  const split = splitRunEvent(event);
  if (split !== null && split.recipientUserId !== userId) return split.forRoom;
  return event;
}

/** The columns a run's end is told from, when its event was not heard. */
export interface TerminalRunRow {
  id: string;
  workspaceId: string;
  createdById: string;
  kind: string;
  workItemId: string | null;
  evalAttemptId: string | null;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'TIMED_OUT';
  resultText: string | null;
  usage: unknown;
  errorCode: string | null;
  errorDetail: string | null;
  errorDetailKey: string | null;
  errorDetailArgs: unknown;
  finishedAt: Date | null;
}

export function isTerminalStatus(status: TerminalRunRow['status']): boolean {
  return status !== 'PENDING' && status !== 'RUNNING';
}

/**
 * The run's end as the event the worker sent, built from its row: for a
 * run that ended before the stream opened, and for an end whose event this
 * process missed (a cancellation, which the worker announces to nobody, or
 * a message lost on the bus). `null` while the run is still going.
 */
export function terminalEventFromRow(
  run: TerminalRunRow,
  correlationId: string,
): ApplicationEvent | null {
  if (!isTerminalStatus(run.status)) return null;
  const envelope = {
    workspaceId: run.workspaceId,
    correlationId,
    emittedAt: (run.finishedAt ?? new Date()).toISOString(),
  };
  const recipientUserId = aiRunRecipient(run);
  if (run.status === 'COMPLETED') {
    return {
      ...envelope,
      type: 'ai.run.completed',
      payload: {
        runId: run.id,
        status: 'completed',
        text: run.resultText ?? '',
        usage: aiUsageSchema
          .nullable()
          .catch(null)
          .parse(run.usage ?? null),
        recipientUserId,
      },
    };
  }
  const status =
    run.status === 'CANCELLED' ? 'cancelled' : run.status === 'TIMED_OUT' ? 'timed_out' : 'failed';
  const errorCode =
    run.errorCode ?? (run.status === 'CANCELLED' ? 'ai_cancelled' : 'ai_run_failed');
  return {
    ...envelope,
    type: 'ai.run.failed',
    payload: {
      runId: run.id,
      status,
      errorCode,
      // The worker's English sentence is not stored; the code is the fact.
      reason: errorCode,
      detail: run.errorDetail,
      detailKey: run.errorDetailKey,
      detailArgs: isRecord(run.errorDetailArgs) ? run.errorDetailArgs : null,
      recipientUserId,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
