import { describe, expect, it } from 'vitest';

import { type DecisionShadowReport } from '@exocortex/contracts';

import { describeDecisionShadow } from './decision-shadow-report.js';

const calls = {
  calls: 4,
  outcomes: { decided: 3, unavailable: 0, timeout: 1, invalid: 0, error: 0 },
  latencyMs: { p50: 180, p95: 420 },
  inputTokens: 1200,
  costMicroUsd: 48,
  costUnknownCalls: 0,
  meanConfidence: 0.8,
};

const report: DecisionShadowReport = {
  days: 7,
  model: 'typesafe/jev-1.13',
  engineEnabled: false,
  search: {
    ...calls,
    threshold: 0.2,
    hitsJudged: 30,
    hitsRelevant: 20,
    hitsWouldDrop: 4,
    keywordMatches: 12,
    keywordMatchesJudgedIrrelevant: 1,
    topHitWouldChange: 0,
    byRank: [{ rank: 1, judged: 3, relevant: 3 }],
  },
  memory: {
    ...calls,
    threshold: 0.2,
    sessions: 10,
    wouldSkip: 3,
    skipNothing: 2,
    skipWritten: 1,
    passNothing: 1,
    passWritten: 6,
    falseNegativeRate: 1 / 7,
    skipRate: 0.3,
    savableCostMicroUsd: 2400,
    gateCostMicroUsd: 48,
    skippedSample: [
      {
        recordId: 'record-000001',
        at: '2026-12-16T12:00:00.000Z',
        workspaceId: 'workspace-1',
        probability: 0.12,
        distillOutcome: 'written',
        documentId: 'document-1',
      },
    ],
  },
};

describe('describeDecisionShadow', () => {
  it('names the kill switch, the would-be losses and the sample', () => {
    const text = describeDecisionShadow(report);
    expect(text).toContain('Notschalter ai.decisionsEnabled: aus');
    expect(text).toContain('mit Erinnerung 1 (verloren)');
    expect(text).toContain('Falsch-negativ-Quote 14.3 %');
    expect(text).toContain('Seite document-1');
    expect(text).toContain('Relevant je Rang: 1: 3/3');
  });
});
