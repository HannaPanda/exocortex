import { type ToolUsageOutcome, type ToolUsageSurface } from '@exocortex/contracts';

import { Prisma, type PrismaClient } from './client';

/**
 * The tool call counter (issue #402, ADR-125).
 *
 * A call is added to a map in memory and nothing else happens on the way: no
 * query, no promise the caller waits for, nothing that can throw back into a
 * tool call. Every few seconds the map is written as one upsert that adds to
 * the day's rows. A write that fails is reported through `onError` and its
 * numbers are dropped, because a counter that retried would have to decide
 * how long to hold calls nobody will ever ask about, and a counter is never
 * worth a growing buffer in the process serving the calls.
 *
 * Names and numbers only: the key is day, tool, surface, outcome and the
 * dispatcher that ran it. No argument, answer, page or person reaches here.
 */

/** One call as a surface hands it over. */
export interface ToolUsageEntry {
  tool: string;
  surface: ToolUsageSurface;
  outcome: ToolUsageOutcome;
  /** The dispatcher that ran it (`exo_tool_read`); absent or empty for a direct call. */
  via?: string;
  /** When it happened; now when absent. */
  at?: Date;
}

/** How long tool usage rows are kept (`prune-tool-usage`): a year and a month to compare with. */
export const TOOL_USAGE_RETENTION_DAYS = 400;

/** How often a tally writes what it holds. */
const DEFAULT_FLUSH_MS = 15_000;

/** The most distinct rows one flush writes; anything beyond waits for the next one. */
const MAX_ROWS_PER_FLUSH = 500;

/**
 * A tally that never grows past this many distinct rows between two flushes.
 * There are a few hundred tools, three surfaces and three outcomes; reaching
 * it means something is wrong, and the calls past it are dropped and said so.
 */
const MAX_PENDING_ROWS = 5_000;

const SURFACE_COLUMN: Record<ToolUsageSurface, string> = {
  ai: 'AI',
  'mcp-http': 'MCP_HTTP',
  'mcp-stdio': 'MCP_STDIO',
};

const OUTCOME_COLUMN: Record<ToolUsageOutcome, string> = {
  ok: 'OK',
  error: 'ERROR',
  refused: 'REFUSED',
};

/** One row of `tool_usage_day`: the key's parts and what is added to it. */
export interface ToolUsageRow {
  day: string;
  tool: string;
  surface: ToolUsageSurface;
  outcome: ToolUsageOutcome;
  via: string;
  calls: number;
  lastCalledAt: Date;
}

/** The UTC day of a moment, as `YYYY-MM-DD`. */
export function toolUsageDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * Adds rows to `tool_usage_day` in one statement. Exported for the tally and
 * for a test; callers count through `ToolUsageTally`.
 */
export async function writeToolUsageRows(
  prisma: PrismaClient,
  rows: readonly ToolUsageRow[],
): Promise<void> {
  if (rows.length === 0) return;
  const values = rows.map(
    (row) =>
      Prisma.sql`(${row.day}::date, ${row.tool}, ${SURFACE_COLUMN[row.surface]}::"ToolUsageSurface", ${OUTCOME_COLUMN[row.outcome]}::"ToolUsageOutcome", ${row.via}, ${row.calls}, ${row.lastCalledAt})`,
  );
  await prisma.$executeRaw`
    INSERT INTO "tool_usage_day" ("day", "tool", "surface", "outcome", "via", "calls", "lastCalledAt")
    VALUES ${Prisma.join(values)}
    ON CONFLICT ("day", "tool", "surface", "outcome", "via") DO UPDATE SET
      "calls" = "tool_usage_day"."calls" + EXCLUDED."calls",
      "lastCalledAt" = GREATEST("tool_usage_day"."lastCalledAt", EXCLUDED."lastCalledAt")`;
}

export interface ToolUsageTallyOptions {
  /** Told about a flush that could not be written; its calls are gone. */
  onError: (error: unknown, droppedCalls: number) => void;
  flushMs?: number;
}

export class ToolUsageTally {
  private pending = new Map<string, ToolUsageRow>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing: Promise<void> = Promise.resolve();
  private overflowReported = false;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: ToolUsageTallyOptions,
  ) {}

  /** Counts one call. Synchronous and total: it cannot fail the call it counts. */
  record(entry: ToolUsageEntry): void {
    try {
      const at = entry.at ?? new Date();
      const day = toolUsageDay(at);
      const via = entry.via ?? '';
      const key = `${day}\u0000${entry.tool}\u0000${entry.surface}\u0000${entry.outcome}\u0000${via}`;
      const row = this.pending.get(key);
      if (row !== undefined) {
        row.calls += 1;
        if (at > row.lastCalledAt) row.lastCalledAt = at;
        return;
      }
      if (this.pending.size >= MAX_PENDING_ROWS) {
        if (!this.overflowReported) {
          this.overflowReported = true;
          this.options.onError(new Error('The tool usage tally is full; calls are dropped'), 1);
        }
        return;
      }
      this.pending.set(key, {
        day,
        tool: entry.tool,
        surface: entry.surface,
        outcome: entry.outcome,
        via,
        calls: 1,
        lastCalledAt: at,
      });
    } catch (error) {
      // A counter never fails the call it counts (issue #402): whatever went
      // wrong here is reported and the call goes on uncounted.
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
        await writeToolUsageRows(this.prisma, rows);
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
