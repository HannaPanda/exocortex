import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readTabScoped, writeTabScoped } from './use-persistent-state';

/** A `Storage` over a map, enough for what the helpers ask of it. */
function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, value),
  };
}

interface FakeWindow {
  localStorage: Storage;
  sessionStorage: Storage;
}

const globals = globalThis as unknown as { window?: FakeWindow };

/** One browser: a shared `localStorage` and one `sessionStorage` per tab. */
let browser: Storage;
function openTab(): FakeWindow {
  return { localStorage: browser, sessionStorage: memoryStorage() };
}

describe('tab-scoped persistent state (issue #361)', () => {
  beforeEach(() => {
    browser = memoryStorage();
  });
  afterEach(() => {
    delete globals.window;
  });

  it('keeps a change in the tab that made it', () => {
    const first = openTab();
    globals.window = first;
    writeTabScoped('exocortex.sidebar', '{"open":true}');
    const second = openTab();
    globals.window = second;
    expect(readTabScoped('exocortex.sidebar')).toBe('{"open":true}');

    globals.window = first;
    writeTabScoped('exocortex.sidebar', '{"open":false}');
    // The second tab took its start value as its own, so even a reload there
    // does not pick up what the first tab chose since.
    globals.window = second;
    expect(readTabScoped('exocortex.sidebar')).toBe('{"open":true}');
    globals.window = first;
    expect(readTabScoped('exocortex.sidebar')).toBe('{"open":false}');
  });

  it('starts a new tab from the last choice made in any tab', () => {
    globals.window = openTab();
    writeTabScoped('exocortex.context', '{"open":false}');
    globals.window = openTab();
    expect(readTabScoped('exocortex.context')).toBe('{"open":false}');
  });

  it('reads nothing when nothing was chosen yet, and keeps that for the tab', () => {
    const first = openTab();
    globals.window = first;
    expect(readTabScoped('exocortex.context')).toBeNull();
    globals.window = openTab();
    writeTabScoped('exocortex.context', '{"open":false}');
    // The first tab stays on its fallback, also after a reload.
    globals.window = first;
    expect(readTabScoped('exocortex.context')).toBeNull();
  });
});
