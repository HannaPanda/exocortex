import { describe, expect, it } from 'vitest';

import { type AiSideUsageEntry, AiSideUsageTally } from './ai-side-usage';
import { type PrismaClient } from './client';

const EMBEDDING: AiSideUsageEntry = {
  purpose: 'embedding',
  model: 'openai/text-embedding-3-small',
  ownKey: false,
  inputTokens: 10,
  outputTokens: 0,
  costMicroUsd: 0.2,
  at: new Date('2026-12-23T10:00:00.000Z'),
};

describe('AiSideUsageTally', () => {
  it('adds up fractions of a micro-dollar and counts what had no price', async () => {
    const written: unknown[][] = [];
    const prisma = {
      $executeRaw(_strings: TemplateStringsArray, joined: { values: unknown[] }) {
        written.push(joined.values);
        return Promise.resolve(1);
      },
    } as unknown as PrismaClient;
    const tally = new AiSideUsageTally(prisma, { onError: () => undefined });
    tally.record(EMBEDDING);
    tally.record({ ...EMBEDDING, costMicroUsd: 0.3 });
    tally.record({ ...EMBEDDING, costMicroUsd: null });
    tally.record({ ...EMBEDDING, ownKey: true });
    await tally.stop();
    expect(written).toEqual([
      [
        ...['2026-12-23', 'embedding', EMBEDDING.model, false, 3, 1, 30, 0, 0.5],
        ...['2026-12-23', 'embedding', EMBEDDING.model, true, 1, 0, 10, 0, 0.2],
      ],
    ]);
  });
});
