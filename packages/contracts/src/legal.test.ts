import { describe, expect, it } from 'vitest';

import { legalLinkSettingSchema, legalLinksFor, legalTranslationsSchema } from './legal';

describe('a legal link address', () => {
  it.each(['', 'https://example.org/impressum', '/freigabe/abc', '  https://example.org  '])(
    'takes %j',
    (value) => {
      expect(legalLinkSettingSchema.safeParse(value).success).toBe(true);
    },
  );

  it.each([
    'javascript:alert(1)',
    'http://example.org',
    'https://user:secret@example.org',
    '//example.org',
    '/\\example.org',
    'example.org',
    'https://example.org/a b',
    '/',
  ])('refuses %j', (value) => {
    expect(legalLinkSettingSchema.safeParse(value).success).toBe(false);
  });
});

describe('the legal links of a language', () => {
  const standard = { imprint: '/i', privacy: '/p', terms: '' };
  const translations = legalTranslationsSchema.parse({
    en: { imprint: '/i-en', privacy: '/p-en' },
    fr: { imprint: '/i-fr' },
  });
  const urls = (locale: Parameters<typeof legalLinksFor>[1]) =>
    legalLinksFor({ standard, translations }, locale).map((link) => link.url);

  it('takes the own language, then English, then the ordinary address', () => {
    expect(urls('fr')).toEqual(['/i-fr', '/p-en']);
    expect(urls('pl')).toEqual(['/i-en', '/p-en']);
    expect(legalLinksFor({ standard, translations: {} }, 'pl').map((link) => link.url)).toEqual([
      '/i',
      '/p',
    ]);
  });

  it('never answers a German reader in English', () => {
    expect(urls('de')).toEqual(['/i', '/p']);
    expect(urls(undefined)).toEqual(['/i', '/p']);
  });

  it('refuses an unknown language and an address a click could run', () => {
    expect(legalTranslationsSchema.safeParse({ xx: {} }).success).toBe(false);
    expect(
      legalTranslationsSchema.safeParse({ en: { imprint: 'javascript:alert(1)' } }).success,
    ).toBe(false);
  });
});
