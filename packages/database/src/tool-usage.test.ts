import { describe, expect, it } from 'vitest';

import { type PrismaClient } from './client';
import { toolUsageDay, ToolUsageTally } from './tool-usage';

/**
 * The tool call counter (issue #402, ADR-125): adds in memory, writes in one
 * statement, and never fails the call it counts.
 */

interface Written {
  sql: string;
  values: unknown[];
}

function fakePrisma(fail = false): { prisma: PrismaClient; written: Written[] } {
  const written: Written[] = [];
  const prisma = {
    $executeRaw(strings: TemplateStringsArray, ...values: unknown[]) {
      written.push({ sql: strings.join('?'), values });
      return fail ? Promise.reject(new Error('database down')) : Promise.resolve(1);
    },
  } as unknown as PrismaClient;
  return { prisma, written };
}

/** The flat parameter list of the one INSERT, as Prisma would bind it. */
function boundValues(written: Written): unknown[] {
  const joined = written.values[0] as { values: unknown[] };
  return joined.values;
}

describe('ToolUsageTally', () => {
  it('adds calls with the same key together and writes them in one statement', async () => {
    const { prisma, written } = fakePrisma();
    const tally = new ToolUsageTally(prisma, { onError: () => undefined });
    const morning = new Date('2026-12-14T08:00:00.000Z');
    const evening = new Date('2026-12-14T20:00:00.000Z');
    tally.record({ tool: 'exo_page_read', surface: 'mcp-stdio', outcome: 'ok', at: evening });
    tally.record({ tool: 'exo_page_read', surface: 'mcp-stdio', outcome: 'ok', at: morning });
    tally.record({ tool: 'exo_page_read', surface: 'ai', outcome: 'ok', at: morning });
    tally.record({
      tool: 'exo_page_set_layout',
      surface: 'mcp-http',
      outcome: 'refused',
      via: 'exo_tool_write',
      at: morning,
    });
    await tally.flush();

    expect(written).toHaveLength(1);
    expect(written[0]!.sql).toContain('ON CONFLICT ("day", "tool", "surface", "outcome", "via")');
    expect(boundValues(written[0]!)).toEqual([
      '2026-12-14',
      'exo_page_read',
      'MCP_STDIO',
      'OK',
      '',
      2,
      evening,
      '2026-12-14',
      'exo_page_read',
      'AI',
      'OK',
      '',
      1,
      morning,
      '2026-12-14',
      'exo_page_set_layout',
      'MCP_HTTP',
      'REFUSED',
      'exo_tool_write',
      1,
      morning,
    ]);

    await tally.flush();
    expect(written).toHaveLength(1);
  });

  it('reports a failed write with the calls it lost and never throws', async () => {
    const { prisma } = fakePrisma(true);
    const lost: number[] = [];
    const tally = new ToolUsageTally(prisma, { onError: (_error, dropped) => lost.push(dropped) });
    tally.record({ tool: 'exo_search', surface: 'ai', outcome: 'error' });
    tally.record({ tool: 'exo_search', surface: 'ai', outcome: 'error' });
    await expect(tally.flush()).resolves.toBeUndefined();
    expect(lost).toEqual([2]);
  });

  it('writes what is pending when it stops', async () => {
    const { prisma, written } = fakePrisma();
    const tally = new ToolUsageTally(prisma, { onError: () => undefined, flushMs: 60_000 });
    tally.start();
    tally.record({ tool: 'exo_search', surface: 'ai', outcome: 'ok' });
    await tally.stop();
    expect(written).toHaveLength(1);
  });

  it('names a day in UTC', () => {
    expect(toolUsageDay(new Date('2026-12-14T23:30:00.000Z'))).toBe('2026-12-14');
    expect(toolUsageDay(new Date('2026-12-15T00:30:00.000+02:00'))).toBe('2026-12-14');
  });
});
