import { describe, expect, it, vi } from 'vitest';

import { type WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { runWithRequestContext } from '../common/correlation';

import { ChannelLinksService } from './channel-links.service';

/**
 * The refusals that keep a messenger link the person's own (issue #211,
 * ADR-134, decision 10): a run's service token and a confined credential are
 * turned away before a single row is read or written. The security lab shows
 * the same over HTTP for the confined token and through the built-in AI for a
 * run (`security-lab/suite/telegram.spec.ts`); this is the service-level half.
 */

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

/** A client that fails the test the moment anything touches it. */
function untouchable(): PrismaClient {
  return new Proxy({} as PrismaClient, {
    get(_target, property) {
      throw new Error(`the database was reached (${String(property)}) before the refusal`);
    },
  });
}

function service(): ChannelLinksService {
  const env = { TELEGRAM_WEBHOOK_SECRET: 's'.repeat(48) } as unknown as ApiEnv;
  return new ChannelLinksService(untouchable(), env, logger, {} as WorkspaceAccessService);
}

const person = { userId: 'user_000000000001', sessionId: 'session_000000000001' };
const run = { userId: 'user_000000000001', sessionId: 'service:ai-tools' };

describe('ChannelLinksService refusals', () => {
  it('refuses a run’s token every change of the link (channel_from_run)', async () => {
    const links = service();
    await expect(links.createPairingCode(run)).rejects.toMatchObject({
      code: 'channel_from_run',
      status: 403,
    });
    await expect(links.update(run, { workspaceId: null })).rejects.toMatchObject({
      code: 'channel_from_run',
    });
    await expect(links.update(run, { newConversationAfterMinutes: 0 })).rejects.toMatchObject({
      code: 'channel_from_run',
    });
    await expect(links.unlink(run)).rejects.toMatchObject({ code: 'channel_from_run' });
  });

  it('refuses a credential confined to pages, reading included (channel_confined)', async () => {
    const links = service();
    const confined = {
      correlationId: 'c',
      pageScopes: { tokenId: 'token_0001', declared: true, scopes: [] },
    };
    await runWithRequestContext(confined, async () => {
      await expect(links.status(person.userId)).rejects.toMatchObject({
        code: 'channel_confined',
      });
      await expect(links.createPairingCode(person)).rejects.toMatchObject({
        code: 'channel_confined',
      });
      await expect(links.update(person, { workspaceId: null })).rejects.toMatchObject({
        code: 'channel_confined',
      });
      await expect(links.unlink(person)).rejects.toMatchObject({ code: 'channel_confined' });
    });
  });

  it('refuses a run confined to one workspace as well', async () => {
    const links = service();
    await runWithRequestContext(
      { correlationId: 'c', confinedWorkspaceId: 'workspace_0001' },
      async () => {
        await expect(links.status(person.userId)).rejects.toMatchObject({
          code: 'channel_confined',
        });
      },
    );
  });

  it('switches the approval buttons for a browser session only, every token refused (ADR-137)', async () => {
    const links = service();
    for (const credential of ['service_token', 'api_token', undefined] as const) {
      await expect(
        links.setApprovalButtons({
          userId: person.userId,
          credential,
          request: { enabled: true },
        }),
      ).rejects.toMatchObject({ code: 'channel_approval_buttons_browser_only', status: 403 });
    }
  });
});
