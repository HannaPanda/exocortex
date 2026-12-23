/**
 * Counting without costing the counted anything (ADR-125).
 *
 * An entry is added to a map in memory; every few seconds the map is written as
 * one upsert that adds to the day's rows. A write that fails is reported and
 * its numbers are dropped, because a counter is never worth a growing buffer in
 * the process doing the work.
 */

/** How often a tally writes what it holds. */
const DEFAULT_FLUSH_MS = 15_000;

/** The most distinct rows one flush writes; anything beyond waits for the next one. */
const MAX_ROWS_PER_FLUSH = 500;

/**
 * A tally never grows past this many distinct rows between two flushes.
 * Reaching it means something is wrong, and what comes past it is dropped and
 * said so.
 */
const MAX_PENDING_ROWS = 5_000;

export interface TallyOptions {
  /** Told about a flush that could not be written; its calls are gone. */
  onError: (error: unknown, droppedCalls: number) => void;
  flushMs?: number;
}

export interface TallyShape<Entry, Row extends { calls: number }> {
  keyOf: (entry: Entry, at: Date) => string;
  /** The row one entry starts, with `calls` at one. */
  rowOf: (entry: Entry, at: Date) => Row;
  /** Adds one more entry to a row it belongs to. */
  add: (row: Row, entry: Entry, at: Date) => void;
  write: (rows: readonly Row[]) => Promise<void>;
}

export class Tally<Entry extends { at?: Date }, Row extends { calls: number }> {
  private pending = new Map<string, Row>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing: Promise<void> = Promise.resolve();
  private overflowReported = false;

  constructor(
    private readonly shape: TallyShape<Entry, Row>,
    private readonly options: TallyOptions,
  ) {}

  /** Counts one call. Synchronous and total: it cannot fail the call it counts. */
  record(entry: Entry): void {
    try {
      const at = entry.at ?? new Date();
      const key = this.shape.keyOf(entry, at);
      const row = this.pending.get(key);
      if (row !== undefined) {
        this.shape.add(row, entry, at);
        return;
      }
      if (this.pending.size >= MAX_PENDING_ROWS) {
        if (!this.overflowReported) {
          this.overflowReported = true;
          this.options.onError(new Error('The tally is full; calls are dropped'), 1);
        }
        return;
      }
      this.pending.set(key, this.shape.rowOf(entry, at));
    } catch (error) {
      this.options.onError(error, 1);
    }
  }

  /** Writes what is pending. Never throws; a failed write is reported and dropped. */
  flush(): Promise<void> {
    this.flushing = this.flushing.then(() => this.writePending());
    return this.flushing;
  }

  /** Flushes every `flushMs` until `stop`. The timer never keeps the process alive. */
  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => void this.flush(), this.options.flushMs ?? DEFAULT_FLUSH_MS);
    this.timer.unref();
  }

  /** Stops the timer and writes what is still pending. */
  async stop(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    await this.flush();
  }

  private async writePending(): Promise<void> {
    while (this.pending.size > 0) {
      const batch = [...this.pending.entries()].slice(0, MAX_ROWS_PER_FLUSH);
      for (const [key] of batch) this.pending.delete(key);
      this.overflowReported = false;
      const rows = batch.map(([, row]) => row);
      try {
        await this.shape.write(rows);
      } catch (error) {
        this.options.onError(
          error,
          rows.reduce((sum, row) => sum + row.calls, 0),
        );
        return;
      }
    }
  }
}

/** The UTC day of a moment, as `YYYY-MM-DD`. */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}
