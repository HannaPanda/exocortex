import { describe, expect, it } from 'vitest';

import { type DecisionProvider } from '@exocortex/ai';
import {
  type DecisionShadowJob,
  type QUEUE_NAMES,
  resolveSettings,
  type Settings,
} from '@exocortex/contracts';
import { type DecisionRecordInput } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { type JobContext } from '@exocortex/queue';

import { createDecisionShadowProcessor } from './decision-shadow';

const logger = createLogger({ name: 'worker-test', level: 'silent' });

function settingsWith(rows: { key: string; value: unknown }[]): Settings {
  return resolveSettings({ rows, env: {} }).settings;
}

const shadowOn = [{ key: 'search.rerankShadow', value: true }];

function job(): JobContext<typeof QUEUE_NAMES.decisionShadow> {
  const payload: DecisionShadowJob = {
    correlationId: 'test',
    kind: 'search_rerank',
    workspaceId: 'workspace-1234',
    query: 'Steuer',
    candidates: [
      {
        documentId: 'doc-000001',
        rank: 1,
        title: 'Steuer 2025',
        excerpt: '<mark>Steuer</mark>',
        keywordMatch: true,
      },
      {
        documentId: 'doc-000002',
        rank: 2,
        title: 'Rezepte',
        excerpt: 'Kuchen',
        keywordMatch: false,
      },
      {
        documentId: 'doc-000003',
        rank: 3,
        title: 'Belege',
        excerpt: 'Quittungen',
        keywordMatch: false,
      },
    ],
  };
  return { payload, logger } as unknown as JobContext<typeof QUEUE_NAMES.decisionShadow>;
}

function decisions(answer: Record<string, number> | Error): DecisionProvider {
  return {
    id: 'fake',
    decide: async () => {
      if (answer instanceof Error) throw answer;
      return {
        answers: Object.fromEntries(
          Object.entries(answer).map(([key, probability]) => [
            key,
            { kind: 'yesNo' as const, probability },
          ]),
        ),
        model: 'typesafe/jev-1.13-20260917',
        provider: 'TypeSafe',
        latencyMs: 200,
        inputTokens: 400,
        costMicroUsd: 17,
      };
    },
  };
}

function recorder() {
  const records: DecisionRecordInput[] = [];
  return { records, record: async (record: DecisionRecordInput) => void records.push(record) };
}

describe('decision shadow processor (issue #108)', () => {
  it('records each hit with its rank, probability and what a rerank would do', async () => {
    const { records, record } = recorder();
    const process = createDecisionShadowProcessor({
      decisionsIn: async () => decisions({ r1: 0.9, r2: 0.03, r3: 0.6 }),
      settings: async () => settingsWith(shadowOn),
      record,
    });
    await process(job());

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      useCase: 'search_rerank',
      shadow: true,
      outcome: 'decided',
      costMicroUsd: 17,
      data: {
        queryChars: 6,
        queryWords: 1,
        candidates: [
          { documentId: 'doc-000001', rank: 1, probability: 0.9, wouldDrop: false, shadowRank: 1 },
          {
            documentId: 'doc-000002',
            rank: 2,
            probability: 0.03,
            wouldDrop: true,
            shadowRank: null,
          },
          { documentId: 'doc-000003', rank: 3, probability: 0.6, wouldDrop: false, shadowRank: 2 },
        ],
      },
    });
    // Ids and numbers: nothing of the query or the hits' text is kept.
    expect(JSON.stringify(records[0])).not.toMatch(/Steuer|Rezepte|Kuchen/u);
  });

  it('asks nothing once the setting or the kill switch is off', async () => {
    const { records, record } = recorder();
    let asked = 0;
    const counting: DecisionProvider = {
      id: 'fake',
      decide: async () => Promise.reject(new Error(`asked ${++asked}`)),
    };
    await createDecisionShadowProcessor({
      decisionsIn: async () => counting,
      settings: async () => settingsWith([]),
      record,
    })(job());
    await createDecisionShadowProcessor({
      decisionsIn: async () => counting,
      settings: async () =>
        settingsWith([...shadowOn, { key: 'ai.decisionsEnabled', value: false }]),
      record,
    })(job());
    expect(asked).toBe(0);
    expect(records).toEqual([]);
  });

  it('records a failure instead of throwing', async () => {
    const { records, record } = recorder();
    const timeout = new Error('late');
    timeout.name = 'TimeoutError';
    await createDecisionShadowProcessor({
      decisionsIn: async () => decisions(timeout),
      settings: async () => settingsWith(shadowOn),
      record,
    })(job());
    expect(records[0]).toMatchObject({ outcome: 'timeout', model: null, confidence: null });
  });
});
