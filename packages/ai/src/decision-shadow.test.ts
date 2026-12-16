import { describe, expect, it } from 'vitest';

import { type DecisionProvider, type DecisionRequest } from './decision-provider';
import {
  decisionConfidence,
  decisionFailureOutcome,
  hitMatchesLiterally,
  judgeMemorySession,
  judgeSearchHits,
  searchRelevanceRequest,
  searchShadowVerdicts,
} from './decision-shadow';
import { AiProviderError } from './provider';

function fakeDecisions(answer: (request: DecisionRequest) => Record<string, number>) {
  const requests: DecisionRequest[] = [];
  const decisions: DecisionProvider = {
    id: 'fake',
    decide: async (request) => {
      requests.push(request);
      const probabilities = answer(request);
      return {
        answers: Object.fromEntries(
          Object.entries(probabilities).map(([key, probability]) => [
            key,
            { kind: 'yesNo' as const, probability },
          ]),
        ),
        model: 'typesafe/jev-1.13-20260917',
        provider: 'TypeSafe',
        latencyMs: 12,
        inputTokens: 300,
        costMicroUsd: 15,
      };
    },
  };
  return { decisions, requests };
}

const hits = [
  {
    title: 'Steuererklärung 2025',
    excerpt: 'Belege für die <mark>Steuer</mark>',
    keywordMatch: true,
  },
  { title: 'Rezepte', excerpt: 'Kuchen backen', keywordMatch: false },
];

describe('searchRelevanceRequest', () => {
  it('asks one question per hit against one state holding the whole list', () => {
    const request = searchRelevanceRequest('Steuer', hits);
    expect(Object.keys(request.questions)).toEqual(['r1', 'r2']);
    expect(request.state.results.map((result) => result.title)).toEqual([
      'Steuererklärung 2025',
      'Rezepte',
    ]);
  });
});

describe('judgeSearchHits', () => {
  it('returns one probability per hit, in order', async () => {
    const { decisions, requests } = fakeDecisions(() => ({ r1: 0.9, r2: 0.05 }));
    const judgement = await judgeSearchHits({
      decisions,
      query: 'Steuer',
      hits,
      correlationId: 'c',
    });
    expect(judgement.probabilities).toEqual([0.9, 0.05]);
    expect(judgement.costMicroUsd).toBe(15);
    expect(requests).toHaveLength(1);
  });

  it('refuses an answer that leaves a hit out', async () => {
    const { decisions } = fakeDecisions(() => ({ r1: 0.9 }));
    await expect(
      judgeSearchHits({ decisions, query: 'Steuer', hits, correlationId: 'c' }),
    ).rejects.toMatchObject({ code: 'ai_decision_invalid' });
  });
});

describe('searchShadowVerdicts', () => {
  it('drops a confident miss and closes the ranks behind it', () => {
    const verdicts = searchShadowVerdicts(
      [{ keywordMatch: false }, { keywordMatch: false }, { keywordMatch: false }],
      [0.1, 0.7, 0.3],
    );
    expect(verdicts).toEqual([
      { relevant: false, wouldDrop: true, shadowRank: null },
      { relevant: true, wouldDrop: false, shadowRank: 1 },
      { relevant: false, wouldDrop: false, shadowRank: 2 },
    ]);
  });

  it('never drops a literal match, however sure the engine is', () => {
    const [verdict] = searchShadowVerdicts([{ keywordMatch: true }], [0.01]);
    expect(verdict).toEqual({ relevant: false, wouldDrop: false, shadowRank: 1 });
  });

  it('keeps a hit without an answer', () => {
    const [verdict] = searchShadowVerdicts([{ keywordMatch: false }], [null]);
    expect(verdict).toEqual({ relevant: false, wouldDrop: false, shadowRank: 1 });
  });
});

describe('hitMatchesLiterally', () => {
  it('trusts the highlight of the full-text half', () => {
    expect(hitMatchesLiterally('Steuer', 'Irgendwas', 'ein <mark>Steuer</mark>bescheid')).toBe(
      true,
    );
  });

  it('counts a title holding every word, in any case', () => {
    expect(hitMatchesLiterally('docker NETZ', 'Docker-Netz für Steel', 'kein Treffer')).toBe(true);
    expect(hitMatchesLiterally('docker kubernetes', 'Docker-Netz', 'kein Treffer')).toBe(false);
  });
});

describe('decisionConfidence', () => {
  it('is 0 for a coin toss, 1 for certainty and null for nothing', () => {
    expect(decisionConfidence([0.5])).toBe(0);
    expect(decisionConfidence([1, 0])).toBe(1);
    expect(decisionConfidence([null])).toBeNull();
  });
});

describe('judgeMemorySession', () => {
  it('asks one question over the transcript', async () => {
    const { decisions, requests } = fakeDecisions(() => ({ worthKeeping: 0.8 }));
    const judgement = await judgeMemorySession({
      decisions,
      transcript: 'user: wir nehmen Postgres 17',
      correlationId: 'c',
    });
    expect(judgement.probability).toBe(0.8);
    expect(requests[0]?.state).toBe('user: wir nehmen Postgres 17');
  });
});

describe('decisionFailureOutcome', () => {
  it('names a timeout, an invalid answer and everything else', () => {
    const timeout = new Error('late');
    timeout.name = 'TimeoutError';
    expect(decisionFailureOutcome(timeout)).toBe('timeout');
    expect(decisionFailureOutcome(new AiProviderError('ai_decision_invalid', 'x'))).toBe('invalid');
    expect(decisionFailureOutcome(new Error('boom'))).toBe('error');
  });
});
