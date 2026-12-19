import { describe, expect, it } from 'vitest';

import { type WorkspaceAccessService } from '@exocortex/auth';
import { type PrismaClient } from '@exocortex/database';

import { ApiTokensService } from './api-tokens.service';

/**
 * A new token is never wider than the credential that asks for it (issue
 * #420). Independent of `TokenScopeGuard`, which keeps every token below
 * `admin` off the route: this is the line that still holds when a request is
 * classified wrongly. No database: the refusal comes before the first write.
 */
const created: unknown[] = [];
const IN_TWO_DAYS = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
const prisma = {
  apiToken: {
    count: async () => 0,
    findUnique: async (input: { where: { id: string } }) =>
      ({
        never: { expiresAt: null },
        soon: { expiresAt: IN_TWO_DAYS },
      })[input.where.id] ?? null,
    create: async (input: { data: { name: string; scopes: string[] } }) => {
      created.push(input.data);
      return {
        id: 'token-1',
        name: input.data.name,
        prefix: 'exo_test',
        scopes: input.data.scopes,
        pageScoped: false,
        pageScopes: [],
        lastUsedAt: null,
        expiresAt: null,
        revokedAt: null,
        createdAt: new Date(),
      };
    },
  },
} as unknown as PrismaClient;
const service = new ApiTokensService(prisma, {} as WorkspaceAccessService);

function request(
  scopes: ('read' | 'propose' | 'write' | 'admin' | 'notify')[],
  expiresInDays: number | null = null,
) {
  return { name: 'Neu', scopes, pageScopes: [], expiresInDays };
}

describe('ApiTokensService.create', () => {
  it('lets a person at the browser mint any scope', async () => {
    const result = await service.create('u1', request(['admin']));
    expect(result.token.scopes).toEqual(['admin']);
  });

  it('lets a token mint a token no wider than itself', async () => {
    const result = await service.create('u1', request(['read', 'write']), {
      credential: 'api_token',
      scopes: ['write'],
      tokenId: 'never',
    });
    expect(result.token.scopes).toEqual(['read', 'write']);
  });

  it('refuses a token a scope it does not hold', async () => {
    const before = created.length;
    for (const [held, asked] of [
      [['write'], ['admin']],
      [['read'], ['write']],
      [['notify'], ['read']],
      [[], ['read']],
    ] as const) {
      await expect(
        service.create('u1', request([...asked]), {
          credential: 'api_token',
          scopes: held,
          tokenId: 'never',
        }),
      ).rejects.toMatchObject({ code: 'token_scope_exceeded' });
    }
    expect(created.length).toBe(before);
  });

  it('refuses a run of the built-in AI any lasting credential', async () => {
    await expect(
      service.create('u1', request(['read']), { credential: 'service_token' }),
    ).rejects.toMatchObject({ code: 'token_scope_exceeded' });
  });

  it('refuses a token one that would outlive it', async () => {
    const before = created.length;
    for (const days of [null, 30]) {
      await expect(
        service.create('u1', request(['read'], days), {
          credential: 'api_token',
          scopes: ['admin'],
          tokenId: 'soon',
        }),
      ).rejects.toMatchObject({ code: 'token_scope_exceeded' });
    }
    await expect(
      service.create('u1', request(['read']), {
        credential: 'api_token',
        scopes: ['admin'],
        tokenId: 'gone',
      }),
    ).rejects.toMatchObject({ code: 'token_scope_exceeded' });
    expect(created.length).toBe(before);

    const shorter = await service.create('u1', request(['read'], 1), {
      credential: 'api_token',
      scopes: ['admin'],
      tokenId: 'soon',
    });
    expect(shorter.token.scopes).toEqual(['read']);
  });
});
