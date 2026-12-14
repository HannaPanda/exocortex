import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadDotEnv } from '@exocortex/config';

import { createPrismaClient, type PrismaClient } from './client';
import { ToolUsageTally, writeToolUsageRows } from './tool-usage';

/**
 * The upsert behind the tool usage count (issue #402, ADR-125), against a
 * real database: the enum casts, the date, and that a second write adds to
 * the day's row instead of replacing it.
 */
loadDotEnv();

let prisma: PrismaClient;
// A tool name nobody else writes, so the rows found are this test's.
const tool = `exo_test_${Date.now().toString(36)}`;

beforeAll(() => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
});

afterAll(async () => {
  await prisma.toolUsageDay.deleteMany({ where: { tool } });
  await prisma.$disconnect();
});

describe('tool usage rows', () => {
  it('adds to the day and keeps the latest call', async () => {
    const first = new Date('2026-12-14T08:00:00.000Z');
    const later = new Date('2026-12-14T09:30:00.000Z');
    const row = {
      day: '2026-12-14',
      tool,
      surface: 'mcp-stdio' as const,
      outcome: 'refused' as const,
      via: 'exo_tool_read',
    };
    await writeToolUsageRows(prisma, [{ ...row, calls: 2, lastCalledAt: later }]);
    await writeToolUsageRows(prisma, [{ ...row, calls: 3, lastCalledAt: first }]);

    const rows = await prisma.toolUsageDay.findMany({ where: { tool } });
    expect(rows).toEqual([
      {
        day: new Date('2026-12-14T00:00:00.000Z'),
        tool,
        surface: 'MCP_STDIO',
        outcome: 'REFUSED',
        via: 'exo_tool_read',
        calls: 5,
        lastCalledAt: later,
      },
    ]);
  });

  it('writes a tally of every surface and outcome', async () => {
    const tally = new ToolUsageTally(prisma, {
      onError: (error) => {
        throw error;
      },
    });
    const at = new Date('2026-12-13T12:00:00.000Z');
    tally.record({ tool, surface: 'ai', outcome: 'ok', at });
    tally.record({ tool, surface: 'mcp-http', outcome: 'error', at });
    await tally.flush();
    const rows = await prisma.toolUsageDay.findMany({
      where: { tool, day: new Date('2026-12-13T00:00:00.000Z') },
      orderBy: { surface: 'asc' },
      select: { surface: true, outcome: true, via: true, calls: true },
    });
    expect(rows).toEqual([
      { surface: 'AI', outcome: 'OK', via: '', calls: 1 },
      { surface: 'MCP_HTTP', outcome: 'ERROR', via: '', calls: 1 },
    ]);
  });
});
