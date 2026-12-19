import { type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { decodedPathOf, routedPathOf } from './request-path';
import { type AuthenticatedRequest } from './session.guard';
import { TokenScopeGuard } from './token-scope.guard';

/**
 * A request is classified by the route that answers it, however its path is
 * spelled (issue #420). Proven against Fastify's own router rather than a
 * hand-built request object, because the point is that the guard and the
 * router agree, and only the router can say what it matched.
 */
function handler(): void {
  // Only its identity is used as a metadata key.
}
class Routes {}

interface Outcome {
  routed: string;
  allowed: boolean | string;
}

let app: FastifyInstance;
const guard = new TokenScopeGuard(new Reflector());

async function decide(request: FastifyRequest): Promise<Outcome> {
  const authenticated = request as AuthenticatedRequest;
  authenticated.exocortexCredential = 'api_token';
  authenticated.exocortexTokenScopes = ['write'];
  const context = {
    getHandler: () => handler,
    getClass: () => Routes,
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => authenticated }),
  } as unknown as ExecutionContext;
  let allowed: boolean | string;
  try {
    allowed = await guard.canActivate(context);
  } catch (error) {
    allowed = (error as { code?: string }).code ?? 'error';
  }
  return { routed: routedPathOf(request), allowed };
}

beforeAll(async () => {
  app = Fastify();
  app.post('/api/me/api-tokens', async (request) => decide(request));
  app.post('/api/workspaces/:workspaceId/automations', async (request) => decide(request));
  app.post('/api/workspaces/:workspaceId/documents', async (request) => decide(request));
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

async function post(url: string): Promise<Outcome> {
  const response = await app.inject({ method: 'POST', url, payload: {} });
  expect(response.statusCode).toBe(200);
  return response.json<Outcome>();
}

describe('the path a request is classified by', () => {
  it('is the route that answered, not the spelling that arrived', async () => {
    for (const url of ['/api/me/api-tokens', '/api/me/%61pi-tokens', '/api/%6De/api-tokens']) {
      const outcome = await post(url);
      expect(outcome.routed).toBe('/api/me/api-tokens');
      expect(outcome.allowed).toBe('api_token_insufficient_scope');
    }
  });

  it('keeps a standing decision out of a writing token’s reach however it is spelled', async () => {
    for (const url of [
      '/api/workspaces/w1/automations',
      '/api/workspaces/w1/%61utomations',
      '/api/workspaces/w1/automation%73?x=1',
    ]) {
      const outcome = await post(url);
      expect(outcome.routed).toBe('/api/workspaces/w1/automations');
      expect(outcome.allowed).toBe('api_token_insufficient_scope');
    }
  });

  it('still lets an ordinary write through', async () => {
    const outcome = await post('/api/workspaces/w%31/documents');
    expect(outcome.routed).toBe('/api/workspaces/w1/documents');
    expect(outcome.allowed).toBe(true);
  });

  it('keeps an encoded separator inside the one parameter it was', () => {
    expect(
      routedPathOf({
        url: '/api/workspaces/a%2Fb/documents',
        routeOptions: { url: '/api/workspaces/:workspaceId/documents' },
        params: { workspaceId: 'a/b' },
      }),
    ).toBe('/api/workspaces/a%2Fb/documents');
  });

  it('keeps the rest of the path whole behind a wildcard', async () => {
    const wild = Fastify();
    // What the CORS plugin registers for every preflight, and what serves the docs.
    wild.options('*', async (request) => ({ routed: routedPathOf(request) }));
    wild.get('/docs/*', async (request) => ({ routed: routedPathOf(request) }));
    await wild.ready();
    try {
      const preflight = await wild.inject({ method: 'OPTIONS', url: '/api/mcp' });
      expect(preflight.json<{ routed: string }>().routed).toBe('/api/mcp');
      const docs = await wild.inject({ method: 'GET', url: '/docs/static/index.js' });
      expect(docs.json<{ routed: string }>().routed).toBe('/docs/static/index.js');
    } finally {
      await wild.close();
    }
  });

  it('decodes in full when no route matched', () => {
    expect(decodedPathOf('/api/me/%61pi-tokens?x=%41')).toBe('/api/me/api-tokens');
    expect(decodedPathOf('/api/%E0%A4%A')).toBe('/api/%E0%A4%A');
  });
});
