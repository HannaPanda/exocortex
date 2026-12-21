import { describe, expect, it } from 'vitest';

import { type ForeignMarkSource, type UntrustedOrigin } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { carriedForeignMarks, noteForeignBeforeFirstTurn } from './carried-foreign';

interface StoredMessage {
  role: 'USER' | 'ASSISTANT' | 'TOOL';
  isSummary: boolean;
  toolName: string | null;
  untrustedOrigin: string | null;
  createdAt: Date;
}

/** A conversation whose messages still in the context are these, oldest first. */
function conversationOf(messages: readonly StoredMessage[]): PrismaClient {
  return {
    aiConversationMessage: { findMany: () => Promise.resolve(messages) },
  } as unknown as PrismaClient;
}

const nothingForeign = conversationOf([]);

function recorder(): {
  noted: { origin: UntrustedOrigin; source: ForeignMarkSource | undefined }[];
  runner: { noteUntrustedContent: (origin: UntrustedOrigin, source?: ForeignMarkSource) => void };
} {
  const noted: { origin: UntrustedOrigin; source: ForeignMarkSource | undefined }[] = [];
  return {
    noted,
    runner: { noteUntrustedContent: (origin, source) => noted.push({ origin, source }) },
  };
}

/**
 * The foreign text a prompt carries before the first turn (issue #425): an
 * open or pinned calendar mirror, a pinned search's snippet out of a file.
 * The run starts marked with it, as if a tool had answered it (ADR-030), and
 * each mark names the part it came from (issue #428).
 */
describe('noteForeignBeforeFirstTurn', () => {
  it("marks the run with the prompt's foreign origins, by part, before the first turn", async () => {
    const { noted, runner } = recorder();
    await noteForeignBeforeFirstTurn(nothingForeign, { conversationId: 'conv12345678' }, runner, {
      pageFiles: true,
      chatFilesForeign: false,
      promptSections: [
        { key: 'open_page', foreignOrigins: ['calendar'] },
        { key: 'closing' },
        { key: 'pinned_sources', foreignOrigins: ['attachment'] },
      ],
    });
    expect(noted).toEqual([
      { origin: 'attachment', source: { via: 'context', part: 'page_images' } },
      { origin: 'calendar', source: { via: 'context', part: 'open_page' } },
      { origin: 'attachment', source: { via: 'context', part: 'pinned_sources' } },
    ]);
  });

  it('marks nothing for a prompt of our own text', async () => {
    const { noted, runner } = recorder();
    await noteForeignBeforeFirstTurn(nothingForeign, { conversationId: null }, runner, {
      pageFiles: false,
      chatFilesForeign: false,
      promptSections: [],
    });
    expect(noted).toEqual([]);
  });

  it('names the earlier message of the conversation that carried it, and counts the rest', async () => {
    const first = new Date('2026-12-20T09:14:00.000Z');
    const second = new Date('2026-12-20T09:20:00.000Z');
    const prisma = conversationOf([
      {
        role: 'TOOL',
        isSummary: false,
        toolName: 'exo_web_fetch',
        untrustedOrigin: 'web',
        createdAt: first,
      },
      {
        role: 'TOOL',
        isSummary: false,
        toolName: 'exo_web_fetch',
        untrustedOrigin: 'web',
        createdAt: second,
      },
    ]);
    const { noted, runner } = recorder();
    const carried = await noteForeignBeforeFirstTurn(prisma, { conversationId: 'c1' }, runner, {
      pageFiles: false,
      chatFilesForeign: false,
      promptSections: [],
    });
    const source = {
      via: 'conversation',
      message: 'tool_answer',
      tool: 'exo_web_fetch',
      at: first.toISOString(),
    } as const;
    expect(carried).toEqual(['web']);
    expect(noted).toEqual([
      { origin: 'web', source },
      { origin: 'web', source },
    ]);
  });
});

describe('carriedForeignMarks', () => {
  it("reads a user message with an origin as a work item's hand-over, a summary as one", async () => {
    const at = new Date('2026-12-19T08:00:00.000Z');
    const prisma = conversationOf([
      { role: 'USER', isSummary: false, toolName: null, untrustedOrigin: 'web', createdAt: at },
      {
        role: 'ASSISTANT',
        isSummary: true,
        toolName: null,
        untrustedOrigin: 'attachment',
        createdAt: at,
      },
      {
        role: 'TOOL',
        isSummary: false,
        toolName: 'say "hi" to me',
        untrustedOrigin: 'external-mcp',
        createdAt: at,
      },
      {
        role: 'TOOL',
        isSummary: false,
        toolName: 'exo_search',
        untrustedOrigin: 'not-an-origin',
        createdAt: at,
      },
    ]);
    expect(await carriedForeignMarks(prisma, 'c1')).toEqual([
      { via: 'work_item', origin: 'web', at: at.toISOString(), count: 1 },
      {
        via: 'conversation',
        origin: 'attachment',
        message: 'summary',
        tool: null,
        at: at.toISOString(),
        count: 1,
      },
      {
        via: 'conversation',
        origin: 'external-mcp',
        message: 'tool_answer',
        tool: 'external',
        at: at.toISOString(),
        count: 1,
      },
    ]);
  });

  it('reads nothing without a conversation', async () => {
    expect(await carriedForeignMarks(nothingForeign, null)).toEqual([]);
  });
});
