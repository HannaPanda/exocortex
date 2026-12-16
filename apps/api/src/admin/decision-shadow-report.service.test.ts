import { describe, expect, it } from 'vitest';

import { type DecisionRecordRow, summarizeDecisionRecords } from './decision-shadow-report.service';

let next = 0;
function row(overrides: Partial<DecisionRecordRow>): DecisionRecordRow {
  next += 1;
  return {
    id: `record-${String(next).padStart(6, '0')}`,
    at: new Date(Date.UTC(2026, 11, 16, 12, next)),
    useCase: 'SEARCH_RERANK',
    outcome: 'DECIDED',
    workspaceId: 'workspace-1',
    latencyMs: 200,
    inputTokens: 400,
    costMicroUsd: 16,
    confidence: 0.8,
    data: {},
    ...overrides,
  };
}

function gate(probability: number | null, distillOutcome: string, cost = 900) {
  return row({
    useCase: 'MEMORY_GATE',
    data: {
      transcriptChars: 5000,
      sentChars: 5000,
      threshold: 0.2,
      probability,
      wouldSkip: probability === null ? null : probability < 0.2,
      distillOutcome,
      documentId: distillOutcome === 'written' ? 'document-1' : null,
      distillInputTokens: 2000,
      distillOutputTokens: 200,
      distillCostMicroUsd: cost,
    },
  });
}

describe('summarizeDecisionRecords', () => {
  it('adds up the search judgements per rank and keeps the literal matches apart', () => {
    const report = summarizeDecisionRecords({
      days: 7,
      engineEnabled: true,
      rows: [
        row({
          data: {
            queryChars: 6,
            queryWords: 1,
            threshold: 0.2,
            candidates: [
              {
                documentId: 'document-1',
                rank: 1,
                keywordMatch: false,
                probability: 0.1,
                wouldDrop: true,
                shadowRank: null,
              },
              {
                documentId: 'document-2',
                rank: 2,
                keywordMatch: true,
                probability: 0.05,
                wouldDrop: false,
                shadowRank: 1,
              },
              {
                documentId: 'document-3',
                rank: 3,
                keywordMatch: false,
                probability: 0.9,
                wouldDrop: false,
                shadowRank: 2,
              },
            ],
          },
        }),
        row({ outcome: 'TIMEOUT', latencyMs: null, costMicroUsd: null, confidence: null }),
      ],
    });
    expect(report.search).toMatchObject({
      calls: 2,
      outcomes: { decided: 1, timeout: 1, error: 0, invalid: 0, unavailable: 0 },
      costMicroUsd: 16,
      hitsJudged: 3,
      hitsRelevant: 1,
      hitsWouldDrop: 1,
      keywordMatches: 1,
      keywordMatchesJudgedIrrelevant: 1,
      topHitWouldChange: 1,
    });
    expect(report.search.byRank).toEqual([
      { rank: 1, judged: 1, relevant: 0 },
      { rank: 2, judged: 1, relevant: 0 },
      { rank: 3, judged: 1, relevant: 1 },
    ]);
  });

  it('sets the gate against what the distillation found', () => {
    const report = summarizeDecisionRecords({
      days: 7,
      engineEnabled: false,
      rows: [
        gate(0.1, 'nothing_to_remember', 1200),
        gate(0.1, 'written'),
        gate(0.9, 'nothing_to_remember'),
        gate(0.9, 'written'),
        gate(0.9, 'written'),
        // A failed distillation says nothing about the session: not counted.
        gate(0.1, 'distill_failed'),
        gate(null, 'written'),
      ],
    });
    expect(report.memory).toMatchObject({
      sessions: 5,
      wouldSkip: 2,
      skipNothing: 1,
      skipWritten: 1,
      passNothing: 1,
      passWritten: 2,
      savableCostMicroUsd: 1200,
    });
    expect(report.memory.falseNegativeRate).toBeCloseTo(1 / 3);
    expect(report.memory.skipRate).toBeCloseTo(2 / 5);
    expect(report.memory.skippedSample).toHaveLength(2);
    expect(report.engineEnabled).toBe(false);
  });
});
