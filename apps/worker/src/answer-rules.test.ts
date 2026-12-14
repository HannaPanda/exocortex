import { describe, expect, it } from 'vitest';

import { formatReplyLanguageSection } from './answer-rules';

describe('formatReplyLanguageSection', () => {
  it("lets the person's latest message decide, not the prompt's own language (issue #215)", () => {
    const section = formatReplyLanguageSection('de');

    expect(section).toContain('## Antwortsprache');
    expect(section).toContain('in der Sprache der letzten Nachricht der Person');
    expect(section).toContain('nicht in der Sprache dieser Anweisungen');
    expect(section).toContain('wechselt sie die Sprache, wechselst du mit');
  });

  it('puts an explicit request first', () => {
    expect(formatReplyLanguageSection('de')).toContain('ausdrücklich um eine Sprache gebeten');
  });

  it('names the interface language only as the fallback, as a word', () => {
    expect(formatReplyLanguageSection('fr')).toContain('ihre Oberflächensprache: Französisch.');
    expect(formatReplyLanguageSection('pt-BR')).toContain(
      'ihre Oberflächensprache: Portugiesisch (Brasilien).',
    );
  });

  it('keeps page writing out of the rule', () => {
    expect(formatReplyLanguageSection('de')).toContain('Das gilt für deine Antwort im Chat.');
  });
});
