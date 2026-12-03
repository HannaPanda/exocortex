import { describe, expect, it } from 'vitest';

import { isWritingKey } from './use-typing-focus';

const key = (
  value: string,
  modifiers: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {},
) => ({
  key: value,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...modifiers,
});

describe('isWritingKey (issue #299)', () => {
  it('counts a typed character and the keys that write or remove text', () => {
    for (const value of ['a', 'Ä', ' ', '1', 'Enter', 'Backspace', 'Delete', 'Tab']) {
      expect(isWritingKey(key(value))).toBe(true);
    }
  });

  it('leaves shortcuts and navigation alone, because they reach for the chrome', () => {
    expect(isWritingKey(key('k', { ctrlKey: true }))).toBe(false);
    expect(isWritingKey(key('k', { metaKey: true }))).toBe(false);
    expect(isWritingKey(key('1', { altKey: true }))).toBe(false);
    for (const value of ['ArrowDown', 'Escape', 'Shift', 'PageDown', 'F1']) {
      expect(isWritingKey(key(value))).toBe(false);
    }
  });
});
