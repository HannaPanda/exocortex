import { describe, expect, it } from 'vitest';

import { AI_NO_ELIGIBLE_PROVIDER, type AiProvider, AiProviderError } from '@exocortex/ai';
import { type Settings, settingsSchema } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';
import { type RedisEventBus } from '@exocortex/queue';

import { createDatabaseAiFillProcessor } from './database-ai-fill';

/**
 * A batch whose model the provider refuses (issue #331): the account's
 * guardrails exclude it. The batch stops at the first refusal instead of
 * asking every cell, the cells it never asked are failed with the reason, and
 * the run carries the same diagnosis a chat run would.
 */

const GUARDRAIL =
  'OpenRouter responded with 404: 0 endpoints out of 37 requested are available matching ' +
  'your guardrail restrictions and data policy.';

interface Recorded {
  runUpdates: Record<string, unknown>[];
  cellUpdates: Record<string, unknown>[];
  posted: unknown[];
  calls: number;
}

function harness(error: Error) {
  const recorded: Recorded = { runUpdates: [], cellUpdates: [], posted: [], calls: 0 };
  let status = 'PENDING';
  const prisma = {
    aiRun: {
      findUnique: async () => ({
        id: 'run1',
        status,
        kind: 'FILL',
        workspaceId: 'ws1',
        createdById: 'user1',
        provider: 'openrouter',
        model: 'deepseek/test',
        aiFill: { databaseId: 'db1' },
      }),
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        recorded.runUpdates.push(data);
        if (typeof data.status === 'string') status = data.status;
        return { count: 1 };
      },
      update: async () => ({}),
    },
    aiModel: { findUnique: async () => null },
    databaseAiFillCell: {
      findMany: async () => [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }, { id: 'c4' }],
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        recorded.cellUpdates.push(data);
        return { count: 3 };
      },
    },
  } as unknown as PrismaClient;

  const provider = {
    generate: async () => {
      recorded.calls += 1;
      throw error;
    },
  } as unknown as AiProvider;

  const client = {
    request: async (input: { method: string; body?: unknown }) => {
      if (input.method === 'GET') {
        return {
          status: 'ready',
          instruction: 'Fasse zusammen.',
          property: {
            name: 'Kurzfassung',
            type: 'TEXT',
            options: [],
            allowNewOptions: false,
            isRange: false,
            includeTime: false,
          },
          members: [],
          row: { title: 'Brief', properties: [], content: 'Text', contentTruncated: false },
          attachments: [],
        };
      }
      recorded.posted.push(input.body);
      return { status: 'failed', errorCode: null };
    },
  } as unknown as ExocortexApiClient;

  const settings: Settings = settingsSchema.parse({});
  const handler = createDatabaseAiFillProcessor({
    prisma,
    bus: { publish: async () => undefined } as unknown as RedisEventBus,
    settings: async () => settings,
    providerFor: async () => ({ provider, key: { apiKey: 'k', usedOwnKey: true } }),
    runApiClientFor: () => client,
    apiClientFor: null,
  });
  const run = () =>
    handler({
      payload: { kind: 'run', runId: 'run1', workspaceId: 'ws1', correlationId: 'c' },
      logger: createLogger({ name: 'test', level: 'silent' }),
      reportProgress: async () => undefined,
    } as unknown as Parameters<typeof handler>[0]);
  return { recorded, run };
}

describe('AI fill refused by the provider', () => {
  it('stops at once, fails the rest with the reason and records the diagnosis', async () => {
    const { recorded, run } = harness(
      new AiProviderError(AI_NO_ELIGIBLE_PROVIDER, GUARDRAIL, { status: 404 }),
    );
    await run();

    // Three lanes may each have asked once; the fourth cell is never asked.
    expect(recorded.calls).toBeLessThanOrEqual(3);
    expect(recorded.posted).toContainEqual({ outcome: 'failed', errorCode: 'model_refused' });
    expect(recorded.cellUpdates).toContainEqual(
      expect.objectContaining({ status: 'FAILED', errorCode: 'model_refused' }),
    );
    const closing = recorded.runUpdates.find((data) => data.status === 'FAILED');
    expect(closing).toMatchObject({
      errorCode: 'ai_no_eligible_provider',
      errorDetailKey: 'noEligibleProvider',
      errorDetailArgs: { cause: 'account', model: 'deepseek/test', ownKey: true },
    });
    expect(typeof closing?.errorDetail).toBe('string');
  });

  it('keeps a plain failure a failed call without a diagnosis', async () => {
    const { recorded, run } = harness(
      new AiProviderError('ai_provider_unavailable', 'upstream 500', { status: 500 }),
    );
    await run();
    expect(recorded.posted).toContainEqual({ outcome: 'failed', errorCode: 'model_failed' });
    const closing = recorded.runUpdates.find((data) => data.status === 'FAILED');
    expect(closing).toMatchObject({ errorCode: 'ai_provider_unavailable' });
    expect(closing).not.toHaveProperty('errorDetailKey');
  });
});
