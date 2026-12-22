import { describe, expect, it } from 'vitest';

import { findRuleCommand, ruleCommandName, ruleCommands } from './rule-commands';

const rule = (documentId: string, title: string) => ({ documentId, title });

describe('ruleCommandName', () => {
  it('writes a title as one word and keeps umlauts', () => {
    expect(ruleCommandName('  Mein Rezept: Küche! ')).toBe('mein-rezept-küche');
    expect(ruleCommandName('Küche'.normalize('NFD'))).toBe('küche');
    expect(ruleCommandName('🍲')).toBe('');
  });

  it('cuts a long title without leaving a dash at its end', () => {
    const name = ruleCommandName(`${'a'.repeat(39)} bcd`);
    expect(name).toBe('a'.repeat(39));
  });
});

describe('ruleCommands', () => {
  it('numbers a name a built-in command or an earlier rule already has', () => {
    const commands = ruleCommands([
      rule('d1', 'Help'),
      rule('d2', 'Termin'),
      rule('d3', 'termin'),
      rule('d4', '🍲'),
    ]);
    expect(commands.map((command) => [command.name, command.documentId])).toEqual([
      ['help-2', 'd1'],
      ['termin', 'd2'],
      ['termin-2', 'd3'],
    ]);
  });
});

describe('findRuleCommand', () => {
  const commands = ruleCommands([rule('d1', 'Rezept'), rule('d2', 'Rezept Idee')]);

  it('reads the whole first word, in any case', () => {
    expect(findRuleCommand('/Rezept Linsensuppe', commands)?.documentId).toBe('d1');
    expect(findRuleCommand('/rezept-idee', commands)?.documentId).toBe('d2');
  });

  it('leaves every other message alone', () => {
    expect(findRuleCommand('rezept', commands)).toBeNull();
    expect(findRuleCommand('/rez Linsensuppe', commands)).toBeNull();
    expect(findRuleCommand('/tmp/rezept', commands)).toBeNull();
    expect(findRuleCommand('siehe /rezept', commands)).toBeNull();
  });
});
