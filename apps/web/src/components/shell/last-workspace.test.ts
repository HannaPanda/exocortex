import { describe, expect, it } from 'vitest';

import { pickLandingWorkspace } from './last-workspace';

const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

describe('pickLandingWorkspace', () => {
  it('opens the remembered workspace while it is still in the list', () => {
    expect(pickLandingWorkspace(list, 'b')).toEqual({ id: 'b' });
  });

  it('falls back to the first workspace when nothing is remembered', () => {
    expect(pickLandingWorkspace(list, null)).toEqual({ id: 'a' });
  });

  it('falls back to the first workspace when the remembered one is gone', () => {
    expect(pickLandingWorkspace(list, 'gone')).toEqual({ id: 'a' });
  });

  it('answers nothing for an empty list', () => {
    expect(pickLandingWorkspace([], 'a')).toBeUndefined();
  });
});
