import { describe, expect, it } from 'vitest';

import { inRowBatches, RowBatchError } from './row-batches';

const ids = Array.from({ length: 250 }, (_, index) => `r${String(index)}`);

describe('inRowBatches', () => {
  it('asks for a hundred rows at a time, in order', async () => {
    const sizes = await inRowBatches(ids, (batch) => Promise.resolve(batch.length));
    expect(sizes).toEqual([100, 100, 50]);
  });

  it('says what is done and what is left when a later request fails', async () => {
    let calls = 0;
    const failure: unknown = await inRowBatches(ids, () => {
      calls += 1;
      return calls === 2 ? Promise.reject(new Error('voll')) : Promise.resolve();
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RowBatchError);
    const { done, left, message } = failure as RowBatchError;
    expect([done, left.length, left[0], message]).toEqual([100, 150, 'r100', 'voll']);
    expect(calls).toBe(2);
  });
});
