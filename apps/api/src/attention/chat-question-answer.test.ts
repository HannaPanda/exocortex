import { describe, expect, it } from 'vitest';

import {
  chatAnswerContent,
  chatAnswerPrelude,
  type ChatCarryOn,
  chatDecisionOutcome,
} from './chat-question-answer';

const question: ChatCarryOn = {
  kind: 'question',
  title: 'Welche Variante?',
  optionLabel: 'Kurz',
  note: null,
};

function proposal(overrides: Partial<Extract<ChatCarryOn, { kind: 'proposal' }>> = {}) {
  return {
    kind: 'proposal',
    title: 'Gliederung straffen',
    applied: 2,
    rejected: 1,
    stale: 0,
    decision: 'Teilweise übernommen.',
    notes: [],
    ...overrides,
  } satisfies ChatCarryOn;
}

describe('a chat question answered (issue #275)', () => {
  it('keeps the line and the answer it always had', () => {
    expect(chatAnswerPrelude([question])).toBe('↳ Antwort auf die Rückfrage „Welche Variante?“');
    expect(chatAnswerContent([question])).toBe('Kurz');
  });
});

describe('a chat proposal decided (issue #400)', () => {
  it('counts the decision in the system line and words it as the person', () => {
    const decided = proposal({ notes: ['Der zweite Absatz bleibt.'] });
    expect(chatAnswerPrelude([decided])).toBe(
      '↳ Entscheidung über den Vorschlag „Gliederung straffen“ (2 übernommen, 1 abgelehnt)',
    );
    expect(chatAnswerContent([decided])).toBe('Teilweise übernommen.\n\nDer zweite Absatz bleibt.');
  });

  it('names a stale change with its reason', () => {
    const prelude = chatAnswerPrelude([
      proposal({ applied: 0, rejected: 0, stale: 1, decision: 'Nicht übernommen.' }),
    ]);
    expect(prelude).toContain('1 veraltet, weil die Seite sich inzwischen geändert hatte');
  });

  it('names questions and proposals together when one run raised both', () => {
    const both = [
      question,
      proposal(),
      proposal({ title: 'Titel kürzen', applied: 1, rejected: 0 }),
    ];
    expect(chatAnswerPrelude(both)).toBe(
      '↳ Antwort auf die Rückfrage „Welche Variante?“ und Entscheidungen über die Vorschläge ' +
        '„Gliederung straffen“ (2 übernommen, 1 abgelehnt), „Titel kürzen“ (1 übernommen)',
    );
    expect(chatAnswerContent(both)).toBe(
      '„Welche Variante?“\nKurz\n\n„Gliederung straffen“\nTeilweise übernommen.\n\n' +
        '„Titel kürzen“\nTeilweise übernommen.',
    );
  });

  it.each([
    [{ applied: 3, rejected: 0, stale: 0 }, 'applied'],
    [{ applied: 0, rejected: 2, stale: 0 }, 'rejected'],
    [{ applied: 0, rejected: 0, stale: 1 }, 'stale'],
    [{ applied: 1, rejected: 0, stale: 1 }, 'partial'],
    [{ applied: 1, rejected: 1, stale: 0 }, 'partial'],
    [{ applied: 0, rejected: 1, stale: 1 }, 'notApplied'],
  ] as const)('words %o as %s', (counts, outcome) => {
    expect(chatDecisionOutcome(counts)).toBe(outcome);
  });
});
