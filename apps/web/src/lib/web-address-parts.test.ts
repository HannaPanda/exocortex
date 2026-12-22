import { describe, expect, it } from 'vitest';

import { webAddressParts } from './web-address-parts';

const linksIn = (text: string): string[] =>
  webAddressParts(text).flatMap((part) => (part.kind === 'link' ? [part.text] : []));

describe('webAddressParts', () => {
  it('cuts the text into addresses and the rest, losing nothing', () => {
    const text = 'Siehe https://a.example/x?y=1#z und\nhttp://b.example, danke.';
    const parts = webAddressParts(text);
    expect(parts.map((part) => part.kind)).toEqual(['text', 'link', 'text', 'link', 'text']);
    expect(parts.map((part) => part.text).join('')).toBe(text);
    expect(linksIn(text)).toEqual(['https://a.example/x?y=1#z', 'http://b.example']);
  });

  it.each([
    ['(siehe https://a.example/seite).', 'https://a.example/seite'],
    ['„https://a.example/seite“', 'https://a.example/seite'],
    ['https://a.example/seite?!', 'https://a.example/seite'],
    ['[https://a.example/seite]:', 'https://a.example/seite'],
    ['https://a.example/Berlin_(Band)', 'https://a.example/Berlin_(Band)'],
    ['(https://a.example/Berlin_(Band)).', 'https://a.example/Berlin_(Band)'],
    ['HTTPS://A.example/Seite', 'HTTPS://A.example/Seite'],
    ['https://a.example/straße/', 'https://a.example/straße/'],
  ])('leaves the punctuation of the sentence outside: %s', (text, address) => {
    expect(linksIn(text)).toEqual([address]);
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,hallo',
    'ftp://a.example/x',
    'mailto:a@b.example',
    'file:///etc/hosts',
    'www.a.example',
    'xhttps://a.example',
    'https://',
    'https://.',
    '',
  ])('leaves everything else as text: %s', (text) => {
    expect(linksIn(text)).toEqual([]);
  });

  it('answers an empty text with nothing, and a plain one with itself', () => {
    expect(webAddressParts('')).toEqual([]);
    expect(webAddressParts('Hallo')).toEqual([{ kind: 'text', text: 'Hallo' }]);
  });
});
