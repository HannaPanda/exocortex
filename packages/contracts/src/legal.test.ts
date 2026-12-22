import { describe, expect, it } from 'vitest';

import { legalLinkSettingSchema } from './legal';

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
