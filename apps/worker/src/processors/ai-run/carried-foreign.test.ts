import { describe, expect, it } from 'vitest';

import { type PrismaClient } from '@exocortex/database';

import { noteForeignBeforeFirstTurn } from './carried-foreign';

/** A conversation whose messages carried nothing foreign. */
const prisma = {
  aiConversationMessage: { findMany: () => Promise.resolve([]) },
} as unknown as PrismaClient;

/**
 * The foreign text a prompt carries before the first turn (issue #425): an
 * open or pinned calendar mirror, a pinned search's snippet out of a file.
 * The run starts marked with it, as if a tool had answered it (ADR-030).
 */
describe('noteForeignBeforeFirstTurn', () => {
  it("marks the run with the prompt's foreign origins before the first turn", async () => {
    const noted: string[] = [];
    await noteForeignBeforeFirstTurn(
      prisma,
      { conversationId: 'conv12345678' },
      { noteUntrustedContent: (origin) => noted.push(origin) },
      {
        uploads: false,
        promptSections: [{ foreignOrigins: ['calendar'] }, {}, { foreignOrigins: ['attachment'] }],
      },
    );
    expect(noted).toEqual(['calendar', 'attachment']);
  });

  it('marks nothing for a prompt of our own text', async () => {
    const noted: string[] = [];
    await noteForeignBeforeFirstTurn(
      prisma,
      { conversationId: null },
      { noteUntrustedContent: (origin) => noted.push(origin) },
      { uploads: false, promptSections: [] },
    );
    expect(noted).toEqual([]);
  });
});
