import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadDotEnv } from '@exocortex/config';
import { ACCOUNT_DELETION_GRACE_DAYS } from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';

import { type AuthService } from '../auth/auth.service';
import { type SettingsService } from '../platform/settings.service';
import { type RealtimeService } from '../realtime/realtime.service';

import { AccountDeletionService } from './account-deletion.service';
import { AdminService } from './admin.service';

/**
 * Asking for an account deletion (issue #150 stage 2, ADR-131): who may ask,
 * how it is confirmed, what it refuses, and that the account is locked in the
 * same breath. The job that deletes is tested in the worker; Better Auth's
 * password check, the queue and the realtime channel are recorded fakes.
 */
loadDotEnv();

const logger: Logger = createLogger({ name: 'api-test', level: 'silent' });
const PASSWORD = 'richtig-richtig';

const revocations: { userId: string; workspaceId: string | null; reason: string }[] = [];
const realtime = {
  revoke: async (input: { userId: string; workspaceId: string | null; reason: string }) => {
    revocations.push(input);
  },
} as unknown as RealtimeService;
const enqueued: { deletionId: string }[] = [];
const queues = {
  enqueue: async (_name: string, payload: { deletionId: string }) => {
    enqueued.push(payload);
  },
} as unknown as QueueRegistry;
const passwords = {
  verifyPassword: async (_headers: unknown, password: string) => password === PASSWORD,
} as unknown as AuthService;

let prisma: PrismaClient;
let service: AccountDeletionService;
let admin: AdminService;
let adminId: string;
const suffix = Date.now().toString(36);
let counter = 0;

async function person(options: { password?: boolean; role?: 'ADMIN' | 'USER' } = {}) {
  counter += 1;
  const user = await prisma.user.create({
    data: {
      email: `del-${suffix}-${counter}@exocortex.test`,
      name: `Person ${counter}`,
      role: options.role ?? 'USER',
    },
  });
  if (options.password !== false) {
    await prisma.account.create({
      data: {
        userId: user.id,
        accountId: user.id,
        providerId: 'credential',
        password: 'hash-not-checked-here',
      },
    });
  }
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      token: `del-${suffix}-${counter}-session`,
      expiresAt: new Date(Date.now() + 1e9),
    },
  });
  await prisma.apiToken.create({
    data: {
      userId: user.id,
      name: 'token',
      tokenHash: `del-${suffix}-${counter}-hash`,
      prefix: 'exo_test',
    },
  });
  return { id: user.id, sessionId: session.id };
}

function own(
  account: { id: string; sessionId: string },
  overrides: { password?: string; credential?: 'session' | 'api_token' | 'service_token' } = {},
) {
  return service.requestOwn({
    userId: account.id,
    sessionId: account.sessionId,
    credential: overrides.credential ?? 'session',
    headers: {},
    password: 'password' in overrides ? overrides.password : PASSWORD,
  });
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  service = new AccountDeletionService(prisma, queues, logger, realtime, passwords);
  admin = new AdminService(prisma, logger, {} as unknown as SettingsService, realtime);
  adminId = (await person({ role: 'ADMIN' })).id;
  // A second active admin, so the one above is never the last one.
  await person({ role: 'ADMIN' });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('a person deleting their own account', () => {
  it('is refused with a token, an agent or a run', async () => {
    const account = await person();
    for (const credential of ['api_token', 'service_token'] as const) {
      await expect(own(account, { credential })).rejects.toMatchObject({
        code: 'account_deletion_browser_only',
      });
    }
    expect(await prisma.accountDeletion.count({ where: { userId: account.id } })).toBe(0);
  });

  it('is refused with a wrong or missing password and changes nothing', async () => {
    const account = await person();
    await expect(own(account, { password: 'falsch' })).rejects.toMatchObject({
      code: 'account_deletion_password_invalid',
    });
    await expect(own(account, { password: undefined })).rejects.toMatchObject({
      code: 'account_deletion_password_invalid',
    });
    expect(await prisma.session.count({ where: { userId: account.id } })).toBe(1);
  });

  it('locks the account at once and schedules the deletion after the grace period', async () => {
    const account = await person();
    const before = Date.now();
    const deletion = await own(account);

    expect(deletion.status).toBe('scheduled');
    expect(deletion.origin).toBe('self');
    const due = new Date(deletion.scheduledFor).getTime();
    expect(due).toBeGreaterThanOrEqual(before + ACCOUNT_DELETION_GRACE_DAYS * 86_400_000 - 5000);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: account.id } });
    expect(user.disabledAt).not.toBeNull();
    expect(await prisma.session.count({ where: { userId: account.id } })).toBe(0);
    expect(await prisma.apiToken.count({ where: { userId: account.id, revokedAt: null } })).toBe(0);
    expect(revocations).toContainEqual(
      expect.objectContaining({ userId: account.id, workspaceId: null }),
    );
    // Not due, so nothing is queued; the sweep picks it up in a week.
    expect(enqueued.some((job) => job.deletionId === deletion.id)).toBe(false);

    // Switching it back on is not the way back; taking the deletion back is.
    await expect(
      admin.setUserDisabled({ userId: account.id, disabled: false, actorId: adminId }),
    ).rejects.toMatchObject({ code: 'account_deletion_pending' });
  });

  it('asks an account without a password for a fresh sign-in', async () => {
    const account = await person({ password: false });
    await prisma.session.update({
      where: { id: account.sessionId },
      data: { createdAt: new Date(Date.now() - 60 * 60 * 1000) },
    });
    await expect(own(account, { password: undefined })).rejects.toMatchObject({
      code: 'account_deletion_reauth_required',
    });
    await prisma.session.update({
      where: { id: account.sessionId },
      data: { createdAt: new Date() },
    });
    await expect(own(account, { password: undefined })).resolves.toMatchObject({
      status: 'scheduled',
    });
  });

  it('is refused for the only owner of a shared workspace, naming it', async () => {
    const account = await person();
    const other = await person();
    const workspace = await prisma.workspace.create({
      data: {
        name: `Geteilt ${suffix}`,
        slug: `del-shared-${suffix}-${counter}`,
        members: {
          create: [
            { userId: account.id, role: 'OWNER' },
            { userId: other.id, role: 'MEMBER' },
          ],
        },
      },
    });
    const preview = await service.preview(account.id);
    expect(preview.allowed).toBe(false);
    expect(preview.blockingWorkspaces).toEqual([{ id: workspace.id, name: workspace.name }]);

    await expect(own(account)).rejects.toMatchObject({
      code: 'account_deletion_sole_owner',
      details: { workspaces: [{ id: workspace.id, name: workspace.name }] },
    });
    // Refused before anything was locked.
    expect(await prisma.session.count({ where: { userId: account.id } })).toBe(1);
  });
});

describe("an admin deleting somebody else's account", () => {
  it('schedules, can be taken back, and the account is switched on again', async () => {
    const account = await person();
    const deletion = await service.requestForUser({
      userId: account.id,
      actorId: adminId,
      immediate: false,
      credential: 'session',
    });
    expect(deletion.origin).toBe('admin');
    expect(deletion.requestedById).toBe(adminId);

    const users = await admin.listUsers({
      sort: 'createdAt',
      order: 'asc',
      limit: 500,
      offset: 0,
      q: `del-${suffix}`,
    });
    expect(users.users.find((user) => user.id === account.id)?.pendingDeletion).toMatchObject({
      id: deletion.id,
      status: 'scheduled',
    });

    const cancelled = await service.cancel({ deletionId: deletion.id, actorId: adminId });
    expect(cancelled.status).toBe('cancelled');
    const user = await prisma.user.findUniqueOrThrow({ where: { id: account.id } });
    expect(user.disabledAt).toBeNull();
    // The credentials the lock took stay gone.
    expect(await prisma.session.count({ where: { userId: account.id } })).toBe(0);
  });

  it('queues an immediate deletion right away', async () => {
    const account = await person();
    const deletion = await service.requestForUser({
      userId: account.id,
      actorId: adminId,
      immediate: true,
      credential: 'api_token',
    });
    expect(new Date(deletion.scheduledFor).getTime()).toBeLessThanOrEqual(Date.now());
    expect(enqueued).toContainEqual(expect.objectContaining({ deletionId: deletion.id }));
  });

  it('is refused to a run of the built-in AI and for oneself', async () => {
    const account = await person();
    await expect(
      service.requestForUser({
        userId: account.id,
        actorId: adminId,
        immediate: false,
        credential: 'service_token',
      }),
    ).rejects.toMatchObject({ code: 'account_deletion_browser_only' });
    await expect(
      service.requestForUser({
        userId: adminId,
        actorId: adminId,
        immediate: false,
        credential: 'session',
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('cannot take back a deletion that already removed data', async () => {
    const account = await person();
    const deletion = await service.requestForUser({
      userId: account.id,
      actorId: adminId,
      immediate: false,
      credential: 'session',
    });
    await prisma.accountDeletion.update({
      where: { id: deletion.id },
      data: { status: 'FAILED', completedSteps: ['lock', 'exports'] },
    });
    await expect(
      service.cancel({ deletionId: deletion.id, actorId: adminId }),
    ).rejects.toMatchObject({ code: 'account_deletion_not_cancellable' });
  });
});
