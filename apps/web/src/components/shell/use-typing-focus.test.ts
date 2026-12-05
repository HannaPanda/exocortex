import { describe, expect, it } from 'vitest';

import { createReturnGate, isWritingKey } from './use-typing-focus';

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

describe('createReturnGate (issue #355)', () => {
  it('lets a twitch pass and answers a deliberate movement', () => {
    const gate = createReturnGate(48, 250);
    expect(gate.move(3, 2, 0)).toBe(false);
    expect(gate.move(-4, 1, 16)).toBe(false);
    // Six frames of a real reach, about 10 px each.
    let back = false;
    for (let frame = 1; frame <= 6 && !back; frame += 1) back = gate.move(8, 6, 16 + frame * 16);
    expect(back).toBe(true);
  });

  it('starts again after a pause, so scattered twitches never add up', () => {
    const gate = createReturnGate(48, 250);
    for (let minute = 0; minute < 20; minute += 1) {
      expect(gate.move(20, 0, minute * 1_000)).toBe(false);
    }
  });

  it('forgets what was travelled before the chrome stepped back', () => {
    const gate = createReturnGate(48, 250);
    expect(gate.move(40, 0, 0)).toBe(false);
    gate.reset();
    expect(gate.move(10, 0, 16)).toBe(false);
    expect(gate.move(40, 0, 32)).toBe(true);
  });
});
