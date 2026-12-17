import { describe, expect, it } from 'vitest';

import { refusedCrossOriginWrite, trustedOrigins } from './request-origin';

const trusted = trustedOrigins([
  'https://app.example.test',
  'https://app.example.test/api',
  'not a url',
]);

describe('trustedOrigins', () => {
  it('keeps the origin of each address and drops what is no address', () => {
    expect([...trusted]).toEqual(['https://app.example.test']);
  });
});

describe('refusedCrossOriginWrite', () => {
  it('lets every method that changes nothing through, whatever its origin', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'get']) {
      expect(refusedCrossOriginWrite(method, { origin: 'https://other.test' }, trusted)).toBe(null);
    }
  });

  it("accepts a write from the deployment's own origin", () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(
        refusedCrossOriginWrite(
          method,
          { origin: 'https://app.example.test', 'sec-fetch-site': 'same-origin' },
          trusted,
        ),
      ).toBe(null);
    }
  });

  it('refuses a write from any other origin, a sibling of the same site included', () => {
    for (const origin of [
      'https://other.test',
      'https://sub.app.example.test',
      'http://app.example.test',
      'https://app.example.test:8443',
      'null',
    ]) {
      expect(refusedCrossOriginWrite('POST', { origin }, trusted), origin).toBe('origin');
    }
  });

  it('trusts the Origin header over Sec-Fetch-Site when a browser sent both', () => {
    expect(
      refusedCrossOriginWrite(
        'DELETE',
        { origin: 'https://other.test', 'sec-fetch-site': 'same-origin' },
        trusted,
      ),
    ).toBe('origin');
  });

  it('refuses a write a browser marked as coming from another origin without naming it', () => {
    expect(refusedCrossOriginWrite('POST', { 'sec-fetch-site': 'cross-site' }, trusted)).toBe(
      'fetch-site',
    );
    expect(refusedCrossOriginWrite('PATCH', { 'sec-fetch-site': 'same-site' }, trusted)).toBe(
      'fetch-site',
    );
    expect(refusedCrossOriginWrite('POST', { 'sec-fetch-site': 'same-origin' }, trusted)).toBe(
      null,
    );
    expect(refusedCrossOriginWrite('POST', { 'sec-fetch-site': 'none' }, trusted)).toBe(null);
  });

  it('lets a request without either header through: no browser sent it', () => {
    expect(refusedCrossOriginWrite('POST', {}, trusted)).toBe(null);
  });

  it('reads the first value of a repeated header', () => {
    expect(
      refusedCrossOriginWrite(
        'POST',
        { origin: ['https://other.test', 'https://app.example.test'] },
        trusted,
      ),
    ).toBe('origin');
  });
});
