import { describe, expect, it } from 'vitest';

import { openableUrl } from './url-cell';

describe('openableUrl', () => {
  it('opens http and https addresses as they are', () => {
    expect(openableUrl('https://example.org/a?b=1#c')).toBe('https://example.org/a?b=1#c');
    expect(openableUrl('  http://example.org  ')).toBe('http://example.org/');
  });

  it('reads a bare host as https', () => {
    expect(openableUrl('example.org')).toBe('https://example.org/');
    expect(openableUrl('www.example.org/pfad?x=1')).toBe('https://www.example.org/pfad?x=1');
  });

  it('refuses every other scheme', () => {
    expect(openableUrl('javascript:alert(1)')).toBeNull();
    expect(openableUrl('JavaScript:alert(1)')).toBeNull();
    expect(openableUrl('data:text/html,hi')).toBeNull();
    expect(openableUrl('file:///etc/passwd')).toBeNull();
    expect(openableUrl('mailto:a@example.org')).toBeNull();
    expect(openableUrl('ftp://example.org')).toBeNull();
  });

  it('refuses what is not an address', () => {
    expect(openableUrl(null)).toBeNull();
    expect(openableUrl(42)).toBeNull();
    expect(openableUrl('')).toBeNull();
    expect(openableUrl('nur ein Text')).toBeNull();
    expect(openableUrl('//example.org')).toBeNull();
    expect(openableUrl('/relativ/pfad')).toBeNull();
    expect(openableUrl('https://')).toBeNull();
  });
});
