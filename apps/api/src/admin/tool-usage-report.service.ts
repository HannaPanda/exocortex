import { Inject, Injectable } from '@nestjs/common';

import {
  type ToolUsageOutcome,
  type ToolUsageOutcomeCounts,
  type ToolUsageQuery,
  type ToolUsageResponse,
  type ToolUsageSurface,
  type ToolUsageSurfaceCounts,
  type ToolUsageTool,
} from '@exocortex/contracts';
import {
  type PrismaClient,
  toolUsageDay,
  type ToolUsageOutcome as ToolUsageOutcomeColumn,
  type ToolUsageSurface as ToolUsageSurfaceColumn,
} from '@exocortex/database';
import { EXOCORTEX_TOOLS, TOOL_DISPATCHER_NAMES, TOOL_SEARCH_NAME } from '@exocortex/mcp-tools';

import { PRISMA } from '../platform/platform-tokens';

const DAY_MS = 24 * 60 * 60 * 1000;

const SURFACE_COLUMN: Record<ToolUsageSurface, ToolUsageSurfaceColumn> = {
  ai: 'AI',
  'mcp-http': 'MCP_HTTP',
  'mcp-stdio': 'MCP_STDIO',
};
const SURFACE_OF: Record<ToolUsageSurfaceColumn, ToolUsageSurface> = {
  AI: 'ai',
  MCP_HTTP: 'mcp-http',
  MCP_STDIO: 'mcp-stdio',
};
const OUTCOME_OF: Record<ToolUsageOutcomeColumn, ToolUsageOutcome> = {
  OK: 'ok',
  ERROR: 'error',
  REFUSED: 'refused',
};

type Offered = ToolUsageTool['offeredOn'][number];
const OFFERED: readonly Offered[] = ['ai', 'mcp', 'research', 'memory'];

/** One summed group as the overview reads it. */
export interface ToolUsageGroup {
  tool: string;
  surface: ToolUsageSurface;
  outcome: ToolUsageOutcome;
  via: string;
  calls: number;
}

/**
 * Where the catalogue offers each tool. The compact endpoint's search and its
 * dispatchers are no catalogue entries, but they are tools a client calls on
 * MCP, so they are listed there.
 */
export function toolUsageCatalogue(): ReadonlyMap<string, readonly Offered[]> {
  const catalogue = new Map<string, readonly Offered[]>();
  for (const tool of EXOCORTEX_TOOLS) {
    catalogue.set(
      tool.name,
      OFFERED.filter((surface) => tool.surfaces.includes(surface)),
    );
  }
  for (const name of [TOOL_SEARCH_NAME, ...TOOL_DISPATCHER_NAMES]) catalogue.set(name, ['mcp']);
  return catalogue;
}

/** Whether a tool belongs to what the overview counts as "the catalogue" for a surface. */
function offeredFor(offeredOn: readonly Offered[], surface: ToolUsageSurface | null): boolean {
  if (surface === 'ai') return offeredOn.includes('ai');
  if (surface !== null) return offeredOn.includes('mcp');
  return offeredOn.includes('ai') || offeredOn.includes('mcp');
}

function emptySurfaces(): ToolUsageSurfaceCounts {
  return { ai: 0, 'mcp-http': 0, 'mcp-stdio': 0, total: 0 };
}

function emptyOutcomes(): ToolUsageOutcomeCounts {
  return { ok: 0, error: 0, refused: 0 };
}

/**
 * The overview from the summed groups, as a pure function so it can be
 * checked without a database. A tool's dispatched calls count as its own,
 * and the dispatcher keeps its own row beside them (ADR-125).
 */
export function summarizeToolUsage(input: {
  query: ToolUsageQuery;
  from: string;
  countedSince: string | null;
  groups: readonly ToolUsageGroup[];
  lastCalled: ReadonlyMap<string, Date>;
  catalogue: ReadonlyMap<string, readonly Offered[]>;
}): ToolUsageResponse {
  const { query, groups, lastCalled, catalogue } = input;
  const surface = query.surface ?? null;
  const unused = query.unused ?? false;
  const totals = { calls: emptySurfaces(), outcomes: emptyOutcomes() };
  const byTool = new Map<string, ToolUsageTool>();
  for (const group of groups) {
    let tool = byTool.get(group.tool);
    if (tool === undefined) {
      tool = {
        tool: group.tool,
        offeredOn: [...(catalogue.get(group.tool) ?? [])],
        calls: emptySurfaces(),
        outcomes: emptyOutcomes(),
        viaDispatcher: 0,
        lastCalledAt: lastCalled.get(group.tool)?.toISOString() ?? null,
      };
      byTool.set(group.tool, tool);
    }
    tool.calls[group.surface] += group.calls;
    tool.calls.total += group.calls;
    tool.outcomes[group.outcome] += group.calls;
    if (group.via !== '') tool.viaDispatcher += group.calls;
    totals.calls[group.surface] += group.calls;
    totals.calls.total += group.calls;
    totals.outcomes[group.outcome] += group.calls;
  }

  const offered = [...catalogue].filter(([, on]) => offeredFor(on, surface));
  const unusedTools: ToolUsageTool[] = offered
    .filter(([name]) => !byTool.has(name))
    .map(([name, on]) => ({
      tool: name,
      offeredOn: [...on],
      calls: emptySurfaces(),
      outcomes: emptyOutcomes(),
      viaDispatcher: 0,
      lastCalledAt: lastCalled.get(name)?.toISOString() ?? null,
    }))
    .sort((a, b) => a.tool.localeCompare(b.tool));
  const used = [...byTool.values()].sort(
    (a, b) => b.calls.total - a.calls.total || a.tool.localeCompare(b.tool),
  );

  return {
    days: query.days,
    from: input.from,
    surface,
    unused,
    countedSince: input.countedSince,
    totals,
    catalogueCount: offered.length,
    unusedCount: unusedTools.length,
    tools: unused ? unusedTools : used,
  };
}

/**
 * The admin overview of tool calls (issue #402, ADR-125): every tool with its
 * calls in the window per surface and outcome, the latest call the count
 * knows, and the catalogue tools nobody called. The rows hold no person, so
 * neither does the answer.
 */
@Injectable()
export class ToolUsageReportService {
  private readonly catalogue = toolUsageCatalogue();

  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async overview(query: ToolUsageQuery, now = new Date()): Promise<ToolUsageResponse> {
    const from = toolUsageDay(new Date(now.getTime() - (query.days - 1) * DAY_MS));
    const surfaceWhere =
      query.surface === undefined ? {} : { surface: SURFACE_COLUMN[query.surface] };
    const [groups, latest, earliest] = await Promise.all([
      this.prisma.toolUsageDay.groupBy({
        by: ['tool', 'surface', 'outcome', 'via'],
        where: { day: { gte: new Date(`${from}T00:00:00.000Z`) }, ...surfaceWhere },
        _sum: { calls: true },
      }),
      this.prisma.toolUsageDay.groupBy({
        by: ['tool'],
        where: surfaceWhere,
        _max: { lastCalledAt: true },
      }),
      this.prisma.toolUsageDay.aggregate({ _min: { day: true } }),
    ]);
    const lastCalled = new Map<string, Date>();
    for (const row of latest) {
      if (row._max.lastCalledAt !== null) lastCalled.set(row.tool, row._max.lastCalledAt);
    }
    return summarizeToolUsage({
      query,
      from,
      countedSince: earliest._min.day === null ? null : toolUsageDay(earliest._min.day),
      groups: groups.map((group) => ({
        tool: group.tool,
        surface: SURFACE_OF[group.surface],
        outcome: OUTCOME_OF[group.outcome],
        via: group.via,
        calls: group._sum.calls ?? 0,
      })),
      lastCalled,
      catalogue: this.catalogue,
    });
  }
}
