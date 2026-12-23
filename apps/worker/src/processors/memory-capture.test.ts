import { describe, expect, it } from 'vitest';

import { type AiProvider, type DecisionProvider } from '@exocortex/ai';
import {
  type MemoryCaptureJob,
  type QUEUE_NAMES,
  resolveSettings,
  type Settings,
} from '@exocortex/contracts';
import { type DecisionRecordInput } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';
import { type JobContext } from '@exocortex/queue';

import { createMemoryCaptureProcessor } from './memory-capture';

const logger = createLogger({ name: 'worker-test', level: 'silent' });

function settingsWith(rows: { key: string; value: unknown }[]): Settings {
  return resolveSettings({ rows, env: {} }).settings;
}

function job(
  overrides: Partial<MemoryCaptureJob> = {},
): JobContext<typeof QUEUE_NAMES.memoryCapture> {
  const payload: MemoryCaptureJob = {
    correlationId: 'test',
    workspaceId: 'workspace-1234',
    userId: 'user-12345',
    project: '/var/www/exocortex',
    projectKey: '/var/www/exocortex',
    client: 'claude-code',
    sessionId: null,
    transcript: 'user: Was war noch mal mit den Hooks?\n\nassistant: Die liegen in tools/.',
    hint: null,
    endedAt: null,
    ...overrides,
  };
  return { payload, logger } as unknown as JobContext<typeof QUEUE_NAMES.memoryCapture>;
}

/** Records what the processor would have written, and what it was asked to generate. */
function harness(answer: string | Error) {
  const prompts: string[] = [];
  const written: Record<string, unknown>[] = [];

  const provider = {
    generate: async (request: { messages: readonly { content: string }[] }) => {
      prompts.push(request.messages.map((message) => message.content).join('\n'));
      if (answer instanceof Error) throw answer;
      return { text: answer, usage: {}, finishReason: 'stop', toolCalls: [] };
    },
  } as unknown as AiProvider;

  const apiClientFor = (): ExocortexApiClient =>
    ({
      request: async (input: { body?: unknown }) => {
        written.push(input.body as Record<string, unknown>);
        return {
          documentId: 'doc-12345',
          workspaceId: 'workspace-1234',
          title: 'Notiz',
          appended: false,
          url: null,
        };
      },
    }) as unknown as ExocortexApiClient;

  return { prompts, written, provider, apiClientFor };
}

describe('memory capture processor', () => {
  it('writes the distilled note through the API, not the database', async () => {
    const { written, provider, apiClientFor } = harness(
      'TITEL: Gedächtnis gebaut\n\n- AP1 und AP2 stehen',
    );
    const process = createMemoryCaptureProcessor({
      provider,
      apiClientFor,
      settings: async () => settingsWith([]),
      defaultModel: 'test/model',
    });

    // The outcome is what `GET /api/memory/capture/:jobId` reports (issue #188).
    await expect(process(job())).resolves.toEqual({
      outcome: 'written',
      documentId: 'doc-12345',
    });

    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      project: '/var/www/exocortex',
      title: 'Gedächtnis gebaut',
      text: '- AP1 und AP2 stehen',
      client: 'claude-code',
      appendToday: false,
    });
  });

  it('writes nothing when the session was not worth remembering', async () => {
    const { written, provider, apiClientFor } = harness('NICHTS');
    const process = createMemoryCaptureProcessor({
      provider,
      apiClientFor,
      settings: async () => settingsWith([]),
      defaultModel: 'test/model',
    });

    await expect(process(job())).resolves.toEqual({
      outcome: 'nothing_to_remember',
      documentId: null,
    });
    expect(written).toEqual([]);
  });

  it('treats an empty answer as a failed distillation, never as nothing to remember', async () => {
    // A reasoning model that spent its whole budget thinking answers with no
    // text and finish_reason `length` (issue #188).
    const { written, provider, apiClientFor } = harness('');
    const process = createMemoryCaptureProcessor({
      provider,
      apiClientFor,
      settings: async () => settingsWith([]),
      defaultModel: 'test/model',
    });

    await expect(process(job())).resolves.toEqual({
      outcome: 'distill_failed',
      documentId: null,
    });
    expect(written).toEqual([]);
  });

  it('survives a provider that fails, because a hook has long since exited', async () => {
    const { written, provider, apiClientFor } = harness(new Error('provider down'));
    const process = createMemoryCaptureProcessor({
      provider,
      apiClientFor,
      settings: async () => settingsWith([]),
      defaultModel: 'test/model',
    });

    await expect(process(job())).resolves.toEqual({
      outcome: 'distill_failed',
      documentId: null,
    });
    expect(written).toEqual([]);
  });

  it('does nothing at all while the memory area is switched off', async () => {
    const { prompts, provider, apiClientFor } = harness('TITEL: X\n\n- y');
    const process = createMemoryCaptureProcessor({
      provider,
      apiClientFor,
      settings: async () => settingsWith([{ key: 'memory.enabled', value: false }]),
      defaultModel: 'test/model',
    });

    await expect(process(job())).resolves.toEqual({
      outcome: 'feature_disabled',
      documentId: null,
    });
    // Not even the model call: the switch is off, so nothing is paid for.
    expect(prompts).toEqual([]);
  });

  it('says why it wrote nothing when it cannot act as anybody', async () => {
    const { prompts, provider } = harness('TITEL: X\n\n- y');
    const process = createMemoryCaptureProcessor({
      provider,
      apiClientFor: null,
      settings: async () => settingsWith([]),
      defaultModel: 'test/model',
    });

    await expect(process(job())).resolves.toEqual({
      outcome: 'service_token_missing',
      documentId: null,
    });
    expect(prompts).toEqual([]);
  });

  it('reports a note the API refused to store as a failed write', async () => {
    const { provider } = harness('TITEL: X\n\n- y');
    const process = createMemoryCaptureProcessor({
      provider,
      apiClientFor: () =>
        ({
          request: async () => {
            throw new Error('403');
          },
        }) as unknown as ExocortexApiClient,
      settings: async () => settingsWith([]),
      defaultModel: 'test/model',
    });

    await expect(process(job())).resolves.toEqual({
      outcome: 'write_failed',
      documentId: null,
    });
  });

  it('hands the project and the client to the model as context', async () => {
    const { prompts, provider, apiClientFor } = harness('TITEL: X\n\n- y');
    const process = createMemoryCaptureProcessor({
      provider,
      apiClientFor,
      settings: async () => settingsWith([]),
      defaultModel: 'test/model',
    });

    await process(job({ hint: 'Issue 34' }));

    expect(prompts[0]).toContain('Projekt: /var/www/exocortex');
    expect(prompts[0]).toContain('Client: claude-code');
    expect(prompts[0]).toContain('Hinweis des Clients: Issue 34');
  });
});

describe('memory capture gate in shadow mode (issue #108)', () => {
  const shadowOn = [{ key: 'memory.captureGateShadow', value: true }];

  function decisionsAnswering(answer: number | Error): DecisionProvider {
    return {
      id: 'fake',
      decide: async () => {
        if (answer instanceof Error) throw answer;
        return {
          answers: { worthKeeping: { kind: 'yesNo', probability: answer } },
          model: 'typesafe/jev-1.13-20260917',
          provider: 'TypeSafe',
          latencyMs: 40,
          inputTokens: 120,
          costMicroUsd: 6,
        };
      },
    };
  }

  function recorder() {
    const records: DecisionRecordInput[] = [];
    return { records, record: async (record: DecisionRecordInput) => void records.push(record) };
  }

  it('asks nothing and records nothing while the setting is off', async () => {
    const { provider, apiClientFor } = harness('TITEL: Notiz\n\n- Punkt');
    const { records, record } = recorder();
    let asked = 0;
    const process = createMemoryCaptureProcessor({
      provider,
      apiClientFor,
      settings: async () => settingsWith([]),
      defaultModel: 'test/model',
      decisionsIn: async () => ({
        id: 'fake',
        decide: async () => Promise.reject(new Error(`asked ${++asked}`)),
      }),
      recordDecision: record,
    });
    await process(job());
    expect(asked).toBe(0);
    expect(records).toEqual([]);
  });

  it('still distils a session the gate would skip, and records the would-be loss', async () => {
    const { written, provider, apiClientFor } = harness('TITEL: Notiz\n\n- Punkt');
    const { records, record } = recorder();
    const process = createMemoryCaptureProcessor({
      provider,
      apiClientFor,
      settings: async () => settingsWith(shadowOn),
      defaultModel: 'test/model',
      decisionsIn: async () => decisionsAnswering(0.05),
      recordDecision: record,
    });

    await expect(process(job())).resolves.toEqual({ outcome: 'written', documentId: 'doc-12345' });
    expect(written).toHaveLength(1);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      useCase: 'memory_gate',
      shadow: true,
      outcome: 'decided',
      model: 'typesafe/jev-1.13-20260917',
      costMicroUsd: 6,
      data: {
        probability: 0.05,
        wouldSkip: true,
        distillOutcome: 'written',
        documentId: 'doc-12345',
      },
    });
  });

  it('records a failed gate and leaves the capture alone', async () => {
    const { provider, apiClientFor } = harness('NICHTS');
    const { records, record } = recorder();
    const process = createMemoryCaptureProcessor({
      provider,
      apiClientFor,
      settings: async () => settingsWith(shadowOn),
      defaultModel: 'test/model',
      decisionsIn: async () => decisionsAnswering(new Error('upstream down')),
      recordDecision: record,
    });

    await expect(process(job())).resolves.toEqual({
      outcome: 'nothing_to_remember',
      documentId: null,
    });
    expect(records[0]).toMatchObject({
      outcome: 'error',
      data: { probability: null, wouldSkip: null, distillOutcome: 'nothing_to_remember' },
    });
  });

  it('records an unavailable engine and asks nothing under the kill switch', async () => {
    const { provider, apiClientFor } = harness('NICHTS');
    const { records, record } = recorder();
    const withoutEngine = createMemoryCaptureProcessor({
      provider,
      apiClientFor,
      settings: async () => settingsWith(shadowOn),
      defaultModel: 'test/model',
      decisionsIn: null,
      recordDecision: record,
    });
    await withoutEngine(job());
    expect(records[0]).toMatchObject({ outcome: 'unavailable', inputChars: 0 });

    const killed = createMemoryCaptureProcessor({
      provider,
      apiClientFor,
      settings: async () =>
        settingsWith([...shadowOn, { key: 'ai.decisionsEnabled', value: false }]),
      defaultModel: 'test/model',
      decisionsIn: async () => decisionsAnswering(0.9),
      recordDecision: record,
    });
    await killed(job());
    expect(records).toHaveLength(1);
  });
});
