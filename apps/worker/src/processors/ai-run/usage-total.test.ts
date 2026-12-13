import { describe, expect, it } from 'vitest';

import { type AiUsage } from '@exocortex/contracts';

import { addUsage } from './contract';
import { turnEvent } from './run-events';

/** One turn as a provider reported it; the reasoning figure is a part of the output. */
function turn(overrides: Partial<AiUsage> = {}): AiUsage {
  return {
    inputTokens: 1_000,
    outputTokens: 120,
    cachedInputTokens: 800,
    reasoningTokens: 100,
    cacheWriteTokens: 0,
    provider: 'cline',
    servedBy: null,
    model: 'cline-pass/deepseek-v4.1-flash-1017',
    providerCostMicroUsd: 50,
    durationMs: 900,
    ...overrides,
  };
}

describe("a run's usage over its turns (issue #392)", () => {
  it('sums the thinking beside the output without adding it to the output', () => {
    const total = addUsage(addUsage(null, turn()), turn({ outputTokens: 30, reasoningTokens: 25 }));

    expect(total.outputTokens).toBe(150);
    expect(total.reasoningTokens).toBe(125);
    expect(total.cachedInputTokens).toBe(1_600);
    expect(total.inputTokens).toBe(2_000);
  });

  it('makes the run unknown as soon as one turn did not report it', () => {
    const silent = turn({ reasoningTokens: null });
    expect(addUsage(addUsage(null, turn()), silent).reasoningTokens).toBeNull();
    expect(addUsage(addUsage(null, silent), turn()).reasoningTokens).toBeNull();
    // A usage object from before the field existed reads as unknown too.
    const { reasoningTokens: _dropped, ...older } = turn();
    expect(addUsage(null, older).reasoningTokens).toBeNull();
  });

  it('keeps a reported zero: a turn that did not think is not an unknown one', () => {
    const total = addUsage(
      addUsage(null, turn({ reasoningTokens: 0 })),
      turn({ reasoningTokens: 0 }),
    );
    expect(total.reasoningTokens).toBe(0);
  });

  it("records a turn's figures as numbers only, and null where nothing was reported", () => {
    const event = turnEvent({
      index: 1,
      turn: {
        text: 'Antwort',
        toolCalls: [],
        usage: turn({ cacheWriteTokens: null }),
        failure: null,
        finishReason: 'stop',
      },
      runModel: 'cline-pass/deepseek-v4.1-flash-1017',
      eligibleProviders: null,
      reasoned: true,
    });

    expect(event.data).toMatchObject({
      outputTokens: 120,
      reasoningTokens: 100,
      cacheWriteTokens: null,
      cachedInputTokens: 800,
    });
  });
});
