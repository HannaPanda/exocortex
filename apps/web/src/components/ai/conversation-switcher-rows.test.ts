import { describe, expect, it } from 'vitest';

import { type AiConversation } from '@exocortex/contracts';

import { switcherRows } from './conversation-switcher-rows';

function conversation(id: string, lastMessageAt: string): AiConversation {
  return { id, title: id, lastMessageAt } as AiConversation;
}

const newest = conversation('c5', '2026-12-09T10:00:00.000Z');
const middle = conversation('c4', '2026-12-08T10:00:00.000Z');
const old = conversation('c1', '2026-10-01T10:00:00.000Z');

describe('switcherRows', () => {
  it('adds an open conversation the loaded pages do not hold, in its place by age', () => {
    const rows = switcherRows({ loaded: [newest, middle], active: old, searching: false });
    expect(rows.map((row) => row.id)).toEqual(['c5', 'c4', 'c1']);
  });

  it('puts an archived open conversation newer than the list at its place, not at the end', () => {
    const archived = conversation('c9', '2026-12-10T10:00:00.000Z');
    const rows = switcherRows({ loaded: [newest, middle], active: archived, searching: false });
    expect(rows.map((row) => row.id)).toEqual(['c9', 'c5', 'c4']);
  });

  it('does not list the open conversation twice once a further page brought it', () => {
    const rows = switcherRows({ loaded: [newest, middle, old], active: old, searching: false });
    expect(rows.map((row) => row.id)).toEqual(['c5', 'c4', 'c1']);
  });

  it('keeps a search to its matches', () => {
    const rows = switcherRows({ loaded: [middle], active: old, searching: true });
    expect(rows.map((row) => row.id)).toEqual(['c4']);
  });

  it('drops a row a page boundary delivered twice', () => {
    const rows = switcherRows({ loaded: [newest, middle, middle], active: null, searching: false });
    expect(rows.map((row) => row.id)).toEqual(['c5', 'c4']);
  });
});
