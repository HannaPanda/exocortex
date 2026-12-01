import { describe, expect, it, vi } from 'vitest';

import { createPeekOrderStore, neighboursOf, uniqueInOrder } from './row-peek-order';

describe('neighboursOf', () => {
  const orders = new Map([
    ['view-a', ['a1', 'a2', 'a3']],
    ['view-b', ['b1', 'a2']],
  ]);

  it('names the rows before and after the open one', () => {
    expect(neighboursOf(orders, 'a2')).toEqual({ previous: 'a1', next: 'a3' });
  });

  it('has nothing before the first row and nothing after the last', () => {
    expect(neighboursOf(orders, 'a1')).toEqual({ previous: null, next: 'a2' });
    expect(neighboursOf(orders, 'a3')).toEqual({ previous: 'a2', next: null });
  });

  it('steps through the first list holding the row', () => {
    expect(neighboursOf(orders, 'b1')).toEqual({ previous: null, next: 'a2' });
  });

  it('has no neighbours for a row no view shows, or no row', () => {
    expect(neighboursOf(orders, 'gone')).toEqual({ previous: null, next: null });
    expect(neighboursOf(orders, null)).toEqual({ previous: null, next: null });
  });
});

describe('uniqueInOrder', () => {
  it('keeps each id at its first place', () => {
    expect(uniqueInOrder(['x', 'y', 'x', 'z', 'y'])).toEqual(['x', 'y', 'z']);
  });
});

describe('createPeekOrderStore', () => {
  it('tells its listeners about a changed list, and only then', () => {
    const store = createPeekOrderStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.report('view', ['a', 'b']);
    const first = store.snapshot();
    store.report('view', ['a', 'b']);
    expect(store.snapshot()).toBe(first);
    expect(listener).toHaveBeenCalledTimes(1);
    store.report('view', ['b', 'a']);
    store.remove('view');
    store.remove('view');
    expect(listener).toHaveBeenCalledTimes(3);
    expect(store.snapshot().size).toBe(0);
  });
});
