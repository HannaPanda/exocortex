import { describe, expect, it } from 'vitest';

import { excerptFragments, excerptStandsInText } from './excerpt-trust';

const PAGE = 'Einkauf für die Woche.\n\nÄpfel, Birnen\nund   Quitten vom Markt.';

describe('whether an excerpt is the page’s own text (issue #356)', () => {
  it('splits a headline into its fragments, without highlighting', () => {
    expect(excerptFragments('Die <mark>Quitte</mark> ... und <mark>Birnen</mark>  dazu')).toEqual([
      'Die Quitte',
      'und Birnen dazu',
    ]);
  });

  it('finds a highlighted fragment on the page across folded whitespace', () => {
    expect(excerptStandsInText('Birnen und <mark>Quitten</mark> vom', PAGE)).toBe(true);
  });

  it('needs every fragment on the page, not only the first', () => {
    expect(excerptStandsInText('<mark>Quitten</mark> vom Markt ... Rechnung Nr. 4711', PAGE)).toBe(
      false,
    );
  });

  it('treats an opening that runs on past the page as not the page’s own', () => {
    expect(excerptStandsInText(`${PAGE} Rechnung Nr. 4711 aus dem PDF`, PAGE)).toBe(false);
  });

  it('counts an empty excerpt as showing nothing', () => {
    expect(excerptStandsInText('', '')).toBe(true);
    expect(excerptStandsInText('<mark></mark> ... ', PAGE)).toBe(true);
  });
});
