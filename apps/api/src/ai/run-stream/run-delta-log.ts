import { type ApplicationEventOf } from '@exocortex/contracts';

export type RunProgressEvent = ApplicationEventOf<'ai.run.progress'>;

/**
 * What the delta log may hold, in characters of delta text. Every entry is
 * also charged `ENTRY_OVERHEAD` for its envelope, so a run of a thousand
 * one-letter deltas is not free.
 */
export interface RunDeltaLogLimits {
  /** Per run: older deltas of a run are dropped first. */
  maxCharsPerRun: number;
  /** In all: the run written to longest ago is dropped first. */
  maxCharsTotal: number;
  /** A run that published nothing for this long is forgotten. */
  idleMs: number;
}

export const DEFAULT_RUN_DELTA_LOG_LIMITS: RunDeltaLogLimits = {
  // About eight full answers at the largest output cap; a run past it keeps
  // its newest text, and a client that fell further behind is told so.
  maxCharsPerRun: 1_000_000,
  maxCharsTotal: 24_000_000,
  idleMs: 15 * 60_000,
};

const ENTRY_OVERHEAD = 200;

interface RunEntry {
  events: RunProgressEvent[];
  chars: number;
  lastSequence: number;
  touchedAt: number;
}

/** What a stream gets when it asks for the deltas after a sequence. */
export interface DeltasSince {
  /** The deltas after the sequence asked for, in order, as far as they are held. */
  events: RunProgressEvent[];
  /** The highest sequence this process has seen for the run, 0 for none. */
  lastSequence: number;
}

/**
 * The `ai.run.progress` events of the runs in flight, held in this process's
 * memory so a stream can go on after a dropped connection (issue #435,
 * ADR-139).
 *
 * Only memory, and only while a run writes: a run's deltas are dropped when
 * it ends, when it fell silent for `idleMs`, and oldest first when a limit is
 * reached. Nothing here is written anywhere; a restart forgets all of it, and
 * the stream then says so with `ai.run.gap`. Reasoning is never held
 * (ADR-087): this log only ever sees `ai.run.progress`.
 *
 * Every API process keeps its own, from its own subscription to the event
 * bus, so a stream finds the same deltas whichever process it lands on, as
 * long as that process was listening while they were written.
 */
export class RunDeltaLog {
  private readonly runs = new Map<string, RunEntry>();
  private totalChars = 0;

  constructor(private readonly limits: RunDeltaLogLimits = DEFAULT_RUN_DELTA_LOG_LIMITS) {}

  /** Records one delta. A sequence it already holds, or an older one, is ignored. */
  record(event: RunProgressEvent, now: number = Date.now()): void {
    const { runId, sequence } = event.payload;
    let entry = this.runs.get(runId);
    if (entry !== undefined && sequence <= entry.lastSequence) return;
    if (entry === undefined) {
      entry = { events: [], chars: 0, lastSequence: 0, touchedAt: now };
      this.runs.set(runId, entry);
    } else {
      // Map order is the eviction order: the run written to last goes last.
      this.runs.delete(runId);
      this.runs.set(runId, entry);
    }
    const cost = event.payload.delta.length + ENTRY_OVERHEAD;
    entry.events.push(event);
    entry.chars += cost;
    entry.lastSequence = sequence;
    entry.touchedAt = now;
    this.totalChars += cost;

    while (entry.chars > this.limits.maxCharsPerRun && entry.events.length > 1) {
      this.dropOldest(entry);
    }
    while (this.totalChars > this.limits.maxCharsTotal) {
      const oldest = this.runs.keys().next().value;
      if (oldest === undefined || oldest === runId) break;
      this.forget(oldest);
    }
  }

  /** The deltas of a run after `afterSequence`, as far as they are still held. */
  since(runId: string, afterSequence: number): DeltasSince {
    const entry = this.runs.get(runId);
    if (entry === undefined) return { events: [], lastSequence: 0 };
    return {
      events: entry.events.filter((event) => event.payload.sequence > afterSequence),
      lastSequence: entry.lastSequence,
    };
  }

  /** The run ended: its deltas are not needed any more. */
  forget(runId: string): void {
    const entry = this.runs.get(runId);
    if (entry === undefined) return;
    this.totalChars -= entry.chars;
    this.runs.delete(runId);
  }

  /** Forgets the runs that fell silent. */
  prune(now: number = Date.now()): void {
    for (const [runId, entry] of [...this.runs]) {
      if (now - entry.touchedAt >= this.limits.idleMs) this.forget(runId);
    }
  }

  /** How many runs and characters are held; for logs and tests. */
  size(): { runs: number; chars: number } {
    return { runs: this.runs.size, chars: this.totalChars };
  }

  private dropOldest(entry: RunEntry): void {
    const dropped = entry.events.shift();
    if (dropped === undefined) return;
    const cost = dropped.payload.delta.length + ENTRY_OVERHEAD;
    entry.chars -= cost;
    this.totalChars -= cost;
  }
}
