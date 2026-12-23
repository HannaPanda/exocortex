import { type ToolUsageOutcome, type ToolUsageSurface } from '@exocortex/contracts';

import { Prisma, type PrismaClient } from './client';
import { Tally, type TallyOptions, utcDay } from './tally';

/**
 * The tool call counter (issue #402, ADR-125).
 *
 * A call is added to a map in memory and nothing else happens on the way: no
 * query, no promise the caller waits for, nothing that can throw back into a
 * tool call (`Tally`).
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
  return utcDay(at);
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

export type ToolUsageTallyOptions = TallyOptions;

export class ToolUsageTally extends Tally<ToolUsageEntry, ToolUsageRow> {
  constructor(prisma: PrismaClient, options: ToolUsageTallyOptions) {
    super(
      {
        keyOf: (entry, at) =>
          [toolUsageDay(at), entry.tool, entry.surface, entry.outcome, entry.via ?? ''].join(
            '\u0000',
          ),
        rowOf: (entry, at) => ({
          day: toolUsageDay(at),
          tool: entry.tool,
          surface: entry.surface,
          outcome: entry.outcome,
          via: entry.via ?? '',
          calls: 1,
          lastCalledAt: at,
        }),
        add: (row, _entry, at) => {
          row.calls += 1;
          if (at > row.lastCalledAt) row.lastCalledAt = at;
        },
        write: (rows) => writeToolUsageRows(prisma, rows),
      },
      options,
    );
  }
}
