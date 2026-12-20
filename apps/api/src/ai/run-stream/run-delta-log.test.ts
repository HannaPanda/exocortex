import { describe, expect, it } from 'vitest';

import { RunDeltaLog, type RunProgressEvent } from './run-delta-log';

function delta(runId: string, sequence: number, text = 'x'): RunProgressEvent {
  return {
    type: 'ai.run.progress',
    workspaceId: 'w1',
    correlationId: 'c1',
    emittedAt: '2026-12-20T10:00:00.000Z',
    payload: { runId, status: 'running', delta: text, sequence, recipientUserId: 'u1' },
  };
}

const sequences = (events: readonly RunProgressEvent[]): number[] =>
  events.map((event) => event.payload.sequence);

describe('RunDeltaLog', () => {
  it('answers the deltas after a sequence, in order', () => {
    const log = new RunDeltaLog();
    for (let sequence = 1; sequence <= 5; sequence += 1) log.record(delta('r1', sequence));
    expect(sequences(log.since('r1', 0).events)).toEqual([1, 2, 3, 4, 5]);
    expect(sequences(log.since('r1', 3).events)).toEqual([4, 5]);
    expect(log.since('r1', 5)).toEqual({ events: [], lastSequence: 5 });
  });

  it('keeps runs apart and knows nothing of a run it never heard', () => {
    const log = new RunDeltaLog();
    log.record(delta('r1', 1));
    log.record(delta('r2', 1));
    expect(sequences(log.since('r2', 0).events)).toEqual([1]);
    expect(log.since('r3', 0)).toEqual({ events: [], lastSequence: 0 });
  });

  it('ignores a sequence it already holds, or an older one', () => {
    const log = new RunDeltaLog();
    log.record(delta('r1', 1, 'a'));
    log.record(delta('r1', 2, 'b'));
    log.record(delta('r1', 2, 'again'));
    log.record(delta('r1', 1, 'again'));
    expect(log.since('r1', 0).events.map((event) => event.payload.delta)).toEqual(['a', 'b']);
  });

  it('drops a run’s oldest deltas past its limit and keeps the newest', () => {
    const log = new RunDeltaLog({ maxCharsPerRun: 700, maxCharsTotal: 10_000, idleMs: 60_000 });
    for (let sequence = 1; sequence <= 5; sequence += 1) {
      log.record(delta('r1', sequence, 'x'.repeat(100)));
    }
    // 300 characters a delta with its envelope: two fit.
    const held = log.since('r1', 0);
    expect(sequences(held.events)).toEqual([4, 5]);
    expect(held.lastSequence).toBe(5);
    expect(log.size().chars).toBe(600);
  });

  it('drops the run written to longest ago when the whole log is full', () => {
    const log = new RunDeltaLog({ maxCharsPerRun: 10_000, maxCharsTotal: 900, idleMs: 60_000 });
    log.record(delta('old', 1, 'x'.repeat(100)));
    log.record(delta('busy', 1, 'x'.repeat(100)));
    log.record(delta('old', 2, 'x'.repeat(100)));
    log.record(delta('new', 1, 'x'.repeat(100)));
    // `busy` was touched least recently once `old` wrote again.
    expect(log.since('busy', 0).events).toEqual([]);
    expect(sequences(log.since('old', 0).events)).toEqual([1, 2]);
    expect(sequences(log.since('new', 0).events)).toEqual([1]);
  });

  it('forgets a run that ended, and one that fell silent', () => {
    const log = new RunDeltaLog({ maxCharsPerRun: 10_000, maxCharsTotal: 10_000, idleMs: 1_000 });
    log.record(delta('ended', 1), 0);
    log.record(delta('silent', 1), 0);
    log.record(delta('alive', 1), 900);
    log.forget('ended');
    log.prune(1_500);
    expect(log.size().runs).toBe(1);
    expect(sequences(log.since('alive', 0).events)).toEqual([1]);
    expect(log.size().chars).toBe(201);
  });
});
