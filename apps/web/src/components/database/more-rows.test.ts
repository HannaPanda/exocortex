import { describe, expect, it } from 'vitest';

import { type DatabaseRow } from '@exocortex/contracts';

import { onlyGrew } from './more-rows';

const row = (id: string): DatabaseRow => ({ document: { id } }) as DatabaseRow;

describe('onlyGrew', () => {
  const [a, b, c] = [row('a'), row('b'), row('c')];

  it('is a page added behind the rows already drawn', () => {
    expect(onlyGrew([a, b], [a, b, c])).toBe(true);
  });

  it('is not the first page, which would show an empty view for a moment', () => {
    expect(onlyGrew([], [a, b])).toBe(false);
  });

  it('is not another view, nor a change that came with the new rows', () => {
    expect(onlyGrew([b], [a, b, c])).toBe(false);
    expect(onlyGrew([a, b], [a, row('b'), c])).toBe(false);
  });

  it('is not the same list, nor a shorter one', () => {
    expect(onlyGrew([a, b], [a, b])).toBe(false);
    expect(onlyGrew([a, b], [a])).toBe(false);
  });
});
