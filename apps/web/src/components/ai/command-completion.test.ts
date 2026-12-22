import { describe, expect, it } from 'vitest';

import {
  completedText,
  completionFor,
  type ComposerCommand,
  ghostText,
} from './command-completion';

const command = (name: string, values: string[] = []): ComposerCommand => ({
  name,
  argument: null,
  values,
  description: '',
});
const COMMANDS = [
  command('think', ['none', 'low', 'high']),
  command('tools'),
  command('help', ['think', 'tools', 'help']),
  command('küche'),
];

function at(text: string) {
  const completion = completionFor(text, COMMANDS);
  if (completion === null) throw new Error(text);
  return completion;
}

describe('completionFor', () => {
  it('offers the commands a first word may become', () => {
    expect(at('/t')).toMatchObject({
      stage: 'name',
      commands: [{ name: 'think' }, { name: 'tools' }],
    });
    expect(at('/KÜ')).toMatchObject({ commands: [{ name: 'küche' }] });
  });

  it('stays with the command behind the space and narrows its values', () => {
    expect(at('/think ')).toMatchObject({ stage: 'argument', values: ['none', 'low', 'high'] });
    expect(at('/think L')).toMatchObject({ values: ['low'] });
    expect(at('/think low')).toMatchObject({ values: [] });
    expect(at('/küche Suppe für vier')).toMatchObject({ command: { name: 'küche' }, values: [] });
  });

  it('is quiet for prose, a path and an unknown word', () => {
    expect(completionFor('Hallo /t', COMMANDS)).toBeNull();
    expect(completionFor('/tmp/foo', COMMANDS)).toBeNull();
    expect(completionFor('/nichts da', COMMANDS)).toBeNull();
  });
});

describe('completedText', () => {
  it('writes the command with a space and the value without one', () => {
    expect(completedText(at('/to'), 0)).toBe('/tools ');
    expect(completedText(at('/help t'), 1)).toBe('/help tools');
    expect(completedText(at('/küche '), 0)).toBeNull();
  });
});

describe('ghostText', () => {
  it('shows the rest of the first match, or of the one stepped to', () => {
    expect(ghostText('/th', at('/th'), 0, false)).toBe('ink');
    expect(ghostText('/t', at('/t'), 1, true)).toBe('ools');
    expect(ghostText('/think l', at('/think l'), 0, false)).toBe('ow');
  });

  it('guesses nothing behind a bare slash or space until the reader steps', () => {
    expect(ghostText('/', at('/'), 0, false)).toBe('');
    expect(ghostText('/think ', at('/think '), 0, false)).toBe('');
    expect(ghostText('/think ', at('/think '), 1, true)).toBe('low');
  });

  it('shows nothing once the word is whole', () => {
    expect(ghostText('/tools', at('/tools'), 0, false)).toBe('');
  });
});
