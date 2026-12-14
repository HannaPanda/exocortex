import { describe, expect, it, vi } from 'vitest';

import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { ToolUsageService } from './tool-usage.service';

/**
 * What the stdio bin may report (issue #402): a tool of the catalogue it
 * serves, run directly or by a dispatcher. Anything else is a caller's word
 * for a tool nobody can explain, and is left out.
 */
const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

describe('ToolUsageService.report', () => {
  it('counts the catalogue tools a stdio bin reports and leaves out the rest', async () => {
    const statements: unknown[] = [];
    const prisma = {
      $executeRaw: (...args: unknown[]) => {
        statements.push(args);
        return Promise.resolve(1);
      },
    } as unknown as PrismaClient;
    const service = new ToolUsageService(prisma, logger);
    expect(
      service.report([
        { tool: 'exo_page_read', outcome: 'ok' },
        { tool: 'exo_page_set_layout', outcome: 'ok', via: 'exo_tool_write' },
        { tool: 'exo_made_up', outcome: 'ok' },
        { tool: 'exo_page_read', outcome: 'ok', via: 'exo_page_tree' },
        // ai-only: the stdio bin serves the `mcp` surface and cannot run it.
        { tool: 'exo_chat_ask', outcome: 'ok' },
      ]),
    ).toEqual({ counted: 2, ignored: 3 });
    await service.onModuleDestroy();
    expect(statements).toHaveLength(1);
  });
});
