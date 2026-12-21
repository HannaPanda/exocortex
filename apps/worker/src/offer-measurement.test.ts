import { describe, expect, it } from 'vitest';

import { MEAL_TOOLS, measureToolOfferCases } from './offer-measurement';

/**
 * What the typical runs of the built-in AI are sent about their tools
 * (issue #429), held below a ceiling so growth is a decision, not a drift.
 *
 * Before the issue, measured with the same cases on 2026-12-21: a chat 30
 * tools and 46,955 characters, a database view 39 and 61,110, the Telegram
 * meal entry 103 and 145,069 (the run that opened the issue recorded 102 and
 * 145,173). A ceiling that goes red is either a regression to fix or a
 * deliberate increase to justify in the commit that raises it.
 */

const CEILINGS: Record<string, { schemaChars: number; noteChars: number; tools: number }> = {
  chat: { schemaChars: 42_700, noteChars: 7_200, tools: 30 },
  'database-view': { schemaChars: 55_800, noteChars: 7_100, tools: 39 },
  'telegram-meal': { schemaChars: 68_800, noteChars: 7_000, tools: 43 },
  'telegram-first-meal': { schemaChars: 68_800, noteChars: 7_100, tools: 43 },
};

describe('the tool offer of the typical runs (issue #429)', () => {
  it('stays under the ceilings in every turn', async () => {
    for (const measured of await measureToolOfferCases()) {
      const ceiling = CEILINGS[measured.key];
      expect(ceiling, measured.key).toBeDefined();
      for (const [index, turn] of measured.turns.entries()) {
        const where = `${measured.key}, turn ${String(index + 1)}`;
        expect(turn.schemaChars, where).toBeLessThanOrEqual(ceiling!.schemaChars);
        expect(turn.noteChars, where).toBeLessThanOrEqual(ceiling!.noteChars);
        expect(turn.tools, where).toBeLessThanOrEqual(ceiling!.tools);
      }
    }
  });

  it('carries the meal tools a conversation used, not the whole server', async () => {
    const cases = await measureToolOfferCases();
    const meal = cases.find((entry) => entry.key === 'telegram-meal')!.turns[0]!;
    const external = meal.byDomain.find((part) => part.domain === 'external');
    expect(external?.tools).toBe(MEAL_TOOLS.length);
    // Less than half of what the whole server weighed before (83,959).
    expect(meal.schemaChars).toBeLessThan(145_069 / 2);
  });

  it('opens by name what a new conversation asks for', async () => {
    const cases = await measureToolOfferCases();
    const [first, second] = cases.find((entry) => entry.key === 'telegram-first-meal')!.turns;
    expect(first!.byDomain.some((part) => part.domain === 'external')).toBe(false);
    expect(second!.byDomain.find((part) => part.domain === 'external')?.tools).toBe(
      MEAL_TOOLS.length,
    );
  });
});
