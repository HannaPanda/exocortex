// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { caretColor, caretRenderer } from './collaboration-caret-render';

describe('caretColor', () => {
  it('keeps a presence token, which the library turned into transparent', () => {
    expect(caretColor('var(--presence-4)')).toBe('var(--presence-4)');
  });

  it('refuses anything else another browser might send over awareness', () => {
    expect(caretColor('red; background-image: url(x)')).toBe('var(--presence-2)');
    expect(caretColor('#ff0000')).toBe('var(--presence-2)');
    expect(caretColor(undefined)).toBe('var(--presence-2)');
  });
});

describe('caretRenderer', () => {
  const words = { desktop: 'Desktop', mobile: 'Mobil' };
  const tab = (state: Record<string, unknown> | undefined): string | null => {
    const states = new Map(state === undefined ? [] : [[7, state]]);
    const peers = { getStates: () => states, on: () => undefined, off: () => undefined };
    return caretRenderer(peers, words)({ name: 'Mira Albers', clientId: 7 }).textContent;
  };

  it('names the device type beside the person, as the avatar does', () => {
    expect(tab({ device: 'mobile' })).toBe('Mira Albers · Mobil');
    expect(tab({ device: 'desktop' })).toBe('Mira Albers · Desktop');
  });

  it('says the name alone while none is shared, or something else is sent', () => {
    expect(tab({ device: null })).toBe('Mira Albers');
    expect(tab({ device: 'Kühlschrank' })).toBe('Mira Albers');
    expect(tab(undefined)).toBe('Mira Albers');
  });
});
