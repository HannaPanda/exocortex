import { type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { ResearchController } from '../research/research.controller';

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

describe('TokenScopeGuard and a token that may only notify (issue #211)', () => {
  const notifyToken: Credential = {
    exocortexCredential: 'api_token',
    exocortexTokenScopes: ['notify'],
  };
  const writeToken: Credential = {
    exocortexCredential: 'api_token',
    exocortexTokenScopes: ['write'],
  };

  it('lets it send its owner a message, as a write token still may', async () => {
    for (const credential of [notifyToken, writeToken]) {
      await expect(
        guard.canActivate(contextFor('plain', 'POST', '/api/me/notify', credential)),
      ).resolves.toBe(true);
    }
    await expect(
      guard.canActivate(contextFor('plain', 'POST', '/api/me/notify', readToken)),
    ).rejects.toMatchObject({ code: 'api_token_insufficient_scope' });
  });

  it('reads and writes nothing else, declared reads and query strings included', async () => {
    const refused: [keyof Routes, string, string][] = [
      ['plain', 'GET', '/api/workspaces'],
      ['plain', 'GET', '/api/me'],
      ['plain', 'GET', '/api/documents/d1/content?format=markdown'],
      ['query', 'POST', '/api/documents/d1/rows/query'],
      ['plain', 'POST', '/api/workspaces/w1/documents'],
      ['plain', 'PATCH', '/api/documents/d1'],
      ['plain', 'DELETE', '/api/documents/d1'],
      ['plain', 'POST', '/api/me/push/send'],
      ['plain', 'POST', '/api/mcp'],
      ['plain', 'POST', '/api/me/api-tokens'],
      ['plain', 'POST', '/api/me/notify/../api-tokens'],
      ['plain', 'GET', '/api/me/notify/n1/../../api-tokens'],
      ['plain', 'GET', '/api/me/notify'],
    ];
    for (const [handler, method, url] of refused) {
      await expect(
        guard.canActivate(contextFor(handler, method, url, notifyToken)),
        `${method} ${url}`,
      ).rejects.toMatchObject({ code: 'api_token_insufficient_scope' });
    }
  });

  it('lets it ask what became of a message, as every other scope may (issue #211)', async () => {
    for (const credential of [notifyToken, readToken, proposeToken, writeToken]) {
      await expect(
        guard.canActivate(contextFor('plain', 'GET', '/api/me/notify/n1?x=1', credential)),
      ).resolves.toBe(true);
    }
  });
});

describe('TokenScopeGuard and a link title (issue #420)', () => {
  function linkTitleContext(credential: Credential): ExecutionContext {
    const request = {
      headers: {},
      method: 'POST',
      url: '/api/workspaces/w1/research/link-title',
      ...credential,
    };
    return {
      getHandler: () => ResearchController.prototype.linkTitle,
      getClass: () => ResearchController,
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  }

  it('keeps a read-only token and a read-only run from reaching outside', async () => {
    for (const credential of [readToken, proposeToken, runIn('read_only'), runIn('propose')]) {
      await expect(guard.canActivate(linkTitleContext(credential))).rejects.toMatchObject({
        code: 'api_token_insufficient_scope',
      });
    }
  });

  it('lets a writing token ask', async () => {
    await expect(
      guard.canActivate(
        linkTitleContext({ exocortexCredential: 'api_token', exocortexTokenScopes: ['write'] }),
      ),
    ).resolves.toBe(true);
  });
});
