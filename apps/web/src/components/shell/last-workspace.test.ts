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

  it('opens the workspace chosen for the logo before the remembered one (issue #369)', () => {
    expect(pickLandingWorkspace(list, 'b', 'c')).toEqual({ id: 'c' });
  });

  it('falls back to the remembered workspace when the chosen one is gone', () => {
    expect(pickLandingWorkspace(list, 'b', 'gone')).toEqual({ id: 'b' });
  });

  it('answers nothing for an empty list', () => {
    expect(pickLandingWorkspace([], 'a')).toBeUndefined();
  });
});
