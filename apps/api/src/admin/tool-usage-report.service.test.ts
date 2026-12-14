import { describe, expect, it } from 'vitest';

import { summarizeToolUsage, toolUsageCatalogue } from './tool-usage-report.service';

const catalogue = new Map([
  ['exo_page_read', ['ai', 'mcp'] as const],
  ['exo_toolbox', ['ai'] as const],
  ['exo_tool_read', ['mcp'] as const],
  ['exo_web_fetch', ['ai', 'mcp', 'research'] as const],
]);

const base = {
  from: '2026-11-15',
  countedSince: '2026-10-11',
  lastCalled: new Map([
    ['exo_page_read', new Date('2026-12-14T10:00:00.000Z')],
    ['exo_toolbox', new Date('2026-09-01T10:00:00.000Z')],
  ]),
  catalogue,
  groups: [
    { tool: 'exo_page_read', surface: 'ai', outcome: 'ok', via: '', calls: 5 },
    { tool: 'exo_page_read', surface: 'mcp-http', outcome: 'ok', via: 'exo_tool_read', calls: 2 },
    { tool: 'exo_page_read', surface: 'mcp-stdio', outcome: 'refused', via: '', calls: 1 },
    { tool: 'exo_tool_read', surface: 'mcp-http', outcome: 'ok', via: '', calls: 2 },
    { tool: 'exo_gone', surface: 'ai', outcome: 'error', via: '', calls: 1 },
  ] as const,
};

describe('summarizeToolUsage', () => {
  it('sums each tool per surface and outcome, most called first', () => {
    const usage = summarizeToolUsage({ ...base, query: { days: 30 } });
    expect(usage.tools.map((tool) => tool.tool)).toEqual([
      'exo_page_read',
      'exo_tool_read',
      'exo_gone',
    ]);
    const [read] = usage.tools;
    expect(read?.calls).toEqual({ ai: 5, 'mcp-http': 2, 'mcp-stdio': 1, total: 8 });
    expect(read?.outcomes).toEqual({ ok: 7, error: 0, refused: 1 });
    expect(read?.viaDispatcher).toBe(2);
    expect(read?.lastCalledAt).toBe('2026-12-14T10:00:00.000Z');
    expect(usage.tools[2]?.offeredOn).toEqual([]);
    expect(usage.totals.calls.total).toBe(11);
    expect(usage.catalogueCount).toBe(4);
    expect(usage.unusedCount).toBe(2);
  });

  it('lists the catalogue tools nobody called, with the last call before the window', () => {
    const usage = summarizeToolUsage({ ...base, query: { days: 30, unused: true } });
    expect(usage.unused).toBe(true);
    expect(usage.tools.map((tool) => [tool.tool, tool.lastCalledAt])).toEqual([
      ['exo_toolbox', '2026-09-01T10:00:00.000Z'],
      ['exo_web_fetch', null],
    ]);
  });

  it('measures "unused" against the catalogue of the surface asked about', () => {
    const groups = base.groups.filter((group) => group.surface === 'ai');
    const usage = summarizeToolUsage({ ...base, groups, query: { days: 30, surface: 'ai' } });
    expect(usage.catalogueCount).toBe(3);
    expect(usage.unusedCount).toBe(2);
  });
});

describe('toolUsageCatalogue', () => {
  it('names the compact endpoint search and dispatchers as MCP tools', () => {
    const tools = toolUsageCatalogue();
    expect(tools.get('exo_tool_search')).toEqual(['mcp']);
    expect(tools.get('exo_tool_write')).toEqual(['mcp']);
    expect(tools.get('exo_toolbox')).toEqual(['ai']);
  });
});
