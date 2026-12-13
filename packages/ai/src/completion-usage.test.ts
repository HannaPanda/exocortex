import { describe, expect, it } from 'vitest';

import { readCompletionTokens } from './completion-usage';

/**
 * Issue #392. The figures below are the ones OpenRouter and Cline returned on
 * 2026-12-13 for DeepSeek V4.1 Flash 1017: a three-character answer after a
 * short thought, `completion_tokens` 20 of which `reasoning_tokens` 18.
 */
describe('readCompletionTokens', () => {
  it('keeps the thinking inside the output when the provider counts it there', () => {
    const figures = readCompletionTokens({
      prompt_tokens: 44,
      completion_tokens: 20,
      total_tokens: 64,
      prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 18 },
    });

    expect(figures).toEqual({
      inputTokens: 44,
      outputTokens: 20,
      cachedInputTokens: 0,
      reasoningTokens: 18,
      cacheWriteTokens: 0,
    });
  });

  it('adds the thinking to the output when the provider counts it beside it', () => {
    const figures = readCompletionTokens(
      {
        prompt_tokens: 44,
        completion_tokens: 2,
        completion_tokens_details: { reasoning_tokens: 18 },
      },
      'separate',
    );

    // Output is always all that was generated, so it never means two things.
    expect(figures.outputTokens).toBe(20);
    expect(figures.reasoningTokens).toBe(18);
  });

  it('says unknown, not zero, when the provider names no reasoning figure', () => {
    const figures = readCompletionTokens({ prompt_tokens: 10, completion_tokens: 2 });

    expect(figures.reasoningTokens).toBeNull();
    expect(figures.cacheWriteTokens).toBeNull();
    expect(figures.outputTokens).toBe(2);
  });

  it('keeps a reported zero as zero: the model did not think', () => {
    const figures = readCompletionTokens({
      prompt_tokens: 18,
      completion_tokens: 2,
      completion_tokens_details: { reasoning_tokens: 0 },
    });

    expect(figures.reasoningTokens).toBe(0);
  });

  it('does not believe a reasoning figure larger than the output it is part of', () => {
    const figures = readCompletionTokens({
      prompt_tokens: 10,
      completion_tokens: 5,
      completion_tokens_details: { reasoning_tokens: 40 },
    });

    expect(figures.outputTokens).toBe(5);
    expect(figures.reasoningTokens).toBeNull();
  });

  it("reads cache writes under OpenRouter's and Cline's names", () => {
    expect(
      readCompletionTokens({ prompt_tokens_details: { cache_write_tokens: 300 } }).cacheWriteTokens,
    ).toBe(300);
    expect(readCompletionTokens({ cache_creation_input_tokens: 120 }).cacheWriteTokens).toBe(120);
  });

  it('reads cached input and falls back to zero only for the always-reported counts', () => {
    const figures = readCompletionTokens({
      prompt_tokens: 5_143,
      completion_tokens: 172,
      prompt_tokens_details: { cached_tokens: 5_120 },
      completion_tokens_details: { reasoning_tokens: 172 },
    });

    expect(figures.cachedInputTokens).toBe(5_120);
    expect(figures.reasoningTokens).toBe(172);
    expect(readCompletionTokens(undefined)).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: null,
      cacheWriteTokens: null,
    });
  });
});
