import { type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { CountsAsWrite, ReadsOnly } from './request-class.decorator';
import { type AuthenticatedRequest } from './session.guard';
import { TokenScopeGuard } from './token-scope.guard';

/**
 * The route's own declaration (issue #399), read off the handler the way Nest
 * hands it to the guard. The credential is set on the request directly, as
 * `SessionGuard` would have; the chain against the database is
 * `token-scope.guard.integration.test.ts`.
 */
class Routes {
  @ReadsOnly()
  query(): void {
    // Only its metadata is used.
  }

  @CountsAsWrite('A paid model call.')
  answer(): void {
    // Only its metadata is used.
  }

  plain(): void {
    // Only its metadata is used.
  }
}

type Credential = Pick<
  AuthenticatedRequest,
  'exocortexCredential' | 'exocortexTokenScopes' | 'exocortexWriteMode'
>;

function contextFor(
  handler: keyof Routes,
  method: string,
  url: string,
  credential: Credential,
): ExecutionContext {
  const request = { headers: {}, method, url, ...credential };
  return {
    getHandler: () => Routes.prototype[handler],
    getClass: () => Routes,
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

const guard = new TokenScopeGuard(new Reflector());
const readToken: Credential = { exocortexCredential: 'api_token', exocortexTokenScopes: ['read'] };
const proposeToken: Credential = {
  exocortexCredential: 'api_token',
  exocortexTokenScopes: ['propose'],
};
const runIn = (mode: 'read_only' | 'propose'): Credential => ({
  exocortexCredential: 'service_token',
  exocortexWriteMode: mode,
});

describe('TokenScopeGuard and the route that says it only reads (issue #399)', () => {
  it('lets a read token, a propose token and a held run make a declared read', async () => {
    for (const credential of [readToken, proposeToken, runIn('read_only'), runIn('propose')]) {
      await expect(
        guard.canActivate(contextFor('query', 'POST', '/api/documents/d1/rows/query', credential)),
      ).resolves.toBe(true);
    }
  });

  it('keeps an undeclared POST and one that counts as a write out of their reach', async () => {
    for (const credential of [readToken, proposeToken, runIn('read_only'), runIn('propose')]) {
      await expect(
        guard.canActivate(contextFor('plain', 'POST', '/api/documents/d1/rows/query', credential)),
      ).rejects.toMatchObject({ code: 'api_token_insufficient_scope' });
      await expect(
        guard.canActivate(
          contextFor('answer', 'POST', '/api/workspaces/w1/search/answer', credential),
        ),
      ).rejects.toMatchObject({ code: 'api_token_insufficient_scope' });
    }
  });

  it('never lets a declared read into the admin API or a standing decision', async () => {
    await expect(
      guard.canActivate(contextFor('query', 'POST', '/api/admin/settings', readToken)),
    ).rejects.toMatchObject({ code: 'api_token_insufficient_scope' });
    await expect(
      guard.canActivate(
        contextFor('query', 'POST', '/api/workspaces/w1/automations', runIn('read_only')),
      ),
    ).rejects.toMatchObject({ code: 'api_token_insufficient_scope' });
  });
});
