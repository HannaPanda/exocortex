import { type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { type PageScopeRestriction, WorkspaceAccessService } from '@exocortex/auth';
import { type PrismaClient } from '@exocortex/database';

import { AdminGuard, AdminOnly } from './admin.guard';

/**
 * The admin API asks about the credential as well as the account (issue
 * #420): a credential confined to pages or held to one workspace administers
 * nothing, whoever it acts for. The access service is the real one, with the
 * confinement handed in the way `PlatformModule` reads it off the request.
 */
class Routes {
  @AdminOnly()
  users(): void {
    // Only its metadata is used.
  }
}

function contextFor(userId: string): ExecutionContext {
  const request = { headers: {}, exocortexSession: { userId } };
  return {
    getHandler: () => Routes.prototype.users,
    getClass: () => Routes,
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function guardWith(confinement: { pages?: PageScopeRestriction; workspace?: string }): AdminGuard {
  const prisma = {
    user: {
      findUnique: async (input: { where: { id: string } }) => ({
        role: input.where.id === 'admin' ? 'ADMIN' : 'USER',
      }),
    },
  } as unknown as PrismaClient;
  const access = new WorkspaceAccessService(prisma, {
    current: () => confinement.pages ?? null,
    workspace: () => confinement.workspace ?? null,
  });
  return new AdminGuard(access, new Reflector());
}

describe('AdminGuard', () => {
  it('lets an administrator with an unconfined credential in', async () => {
    await expect(guardWith({}).canActivate(contextFor('admin'))).resolves.toBe(true);
  });

  it('keeps everybody else out', async () => {
    await expect(guardWith({}).canActivate(contextFor('member'))).rejects.toMatchObject({
      code: 'admin_required',
    });
  });

  it('refuses an administrator’s credential that is confined to pages', async () => {
    const pages: PageScopeRestriction = {
      tokenId: 'token',
      declared: true,
      scopes: [{ documentId: 'page', scope: 'SUBTREE' }],
    };
    await expect(guardWith({ pages }).canActivate(contextFor('admin'))).rejects.toMatchObject({
      code: 'token_scope_exceeded',
    });
  });

  it('refuses a run held to one workspace by its agent profile', async () => {
    await expect(
      guardWith({ workspace: 'w1' }).canActivate(contextFor('admin')),
    ).rejects.toMatchObject({ code: 'token_scope_exceeded' });
  });
});
