import { describe, expect, it } from 'vitest';

import { type ProseMirrorDocument } from '@exocortex/editor';

import { figureWarnings } from './figure-warnings';

function page(language: string, text: string): ProseMirrorDocument {
  const block = { type: 'codeBlock', attrs: { language }, content: [{ type: 'text', text }] };
  return { type: 'doc', content: [{ type: 'blockquote', content: [block] }] };
}

describe('figureWarnings', () => {
  it('names the place of a figure that will not be drawn, wherever it stands', () => {
    expect(figureWarnings(page('figure', '{"root":"p","elements":{}}'))).toEqual([
      expect.stringContaining('Stelle: root. there is no element "p"'),
    ]);
  });

  it('leaves a good figure and every other code block alone', () => {
    const good =
      '{"root":"p","elements":{"p":{"type":"Panel","props":{"title":"A"},"children":[]}}}';
    expect(figureWarnings(page('figure', good))).toEqual([]);
    expect(figureWarnings(page('json', '{'))).toEqual([]);
  });
});
