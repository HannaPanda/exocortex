import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { type ToolUsageCall, type ToolUsageSurface } from '@exocortex/contracts';
import { type PrismaClient, ToolUsageTally } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { TOOL_DISPATCHER_NAMES, toolsFor } from '@exocortex/mcp-tools';

import { LOGGER } from '../common/logger.provider';
import { PRISMA } from '../platform/platform.module';

/**
 * The API's half of the tool usage count (issue #402, ADR-125).
 *
 * Two callers: the MCP handler over HTTP, which hands over every call it ran
 * from inside this process, and the stdio bin, which reports its calls to
 * `POST /api/tool-usage`. Both end in one tally in memory, written every few
 * seconds and once more when the process stops, so a tool call never waits
 * for a row and never fails over one.
 */
@Injectable()
export class ToolUsageService implements OnModuleInit, OnModuleDestroy {
  private readonly tally: ToolUsageTally;

  /**
   * What a stdio report may name: the catalogue the stdio bin serves. A
   * report is a caller's word, so a name outside it is dropped rather than
   * becoming a row nobody can explain.
   */
  private readonly stdioTools = new Set(toolsFor('mcp').map((tool) => tool.name));

  constructor(
    @Inject(PRISMA) prisma: PrismaClient,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.tally = new ToolUsageTally(prisma, {
      onError: (error, droppedCalls) => {
        this.logger.warn('Tool calls could not be counted', {
          droppedCalls,
          reason: error instanceof Error ? error.message : String(error),
        });
      },
    });
  }

  onModuleInit(): void {
    this.tally.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.tally.stop();
  }

  /** A call the HTTP handler ran in this process. Its name is the handler's own. */
  record(call: ToolUsageCall, surface: ToolUsageSurface): void {
    this.tally.record({ ...call, surface });
  }

  /**
   * What the stdio bin reported. Counted as `mcp-stdio` whoever sends it;
   * a name its catalogue does not have, or a dispatcher it does not serve,
   * is left out and said in the answer.
   */
  report(calls: readonly ToolUsageCall[]): { counted: number; ignored: number } {
    let counted = 0;
    for (const call of calls) {
      const known =
        this.stdioTools.has(call.tool) &&
        (call.via === undefined || TOOL_DISPATCHER_NAMES.includes(call.via));
      if (!known) continue;
      this.tally.record({ ...call, surface: 'mcp-stdio' });
      counted += 1;
    }
    return { counted, ignored: calls.length - counted };
  }
}
