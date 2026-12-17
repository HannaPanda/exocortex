import { describe, expect, it } from 'vitest';

import { SESSION_OPTIONS } from './auth';

/**
 * The session check always asks the database (issue #181, ADR-131). The
 * end-to-end half, an ended session refused on the next request with
 * everything a browser would still send, is `security-lab/suite/revocation.spec.ts`.
 */
describe('SESSION_OPTIONS', () => {
  it('keeps no session cache in a cookie', () => {
    expect(SESSION_OPTIONS.cookieCache.enabled).toBe(false);
    expect(SESSION_OPTIONS.cookieCache).not.toHaveProperty('maxAge');
  });

  it('keeps the 30-day lifetime and the one-day refresh window', () => {
    expect(SESSION_OPTIONS.expiresIn).toBe(60 * 60 * 24 * 30);
    expect(SESSION_OPTIONS.updateAge).toBe(60 * 60 * 24);
  });
});
