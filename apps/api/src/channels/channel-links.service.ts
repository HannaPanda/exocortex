import { randomInt } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { assertPolicy, canReadWorkspace, WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  CHANNEL_PAIRING_CODE_ALPHABET,
  CHANNEL_PAIRING_CODE_LENGTH,
  CHANNEL_PAIRING_CODE_TTL_MS,
  CHANNEL_PAIRING_CODES_PER_HOUR,
  type SetTelegramApprovalButtonsRequest,
  type TelegramChannelStatus,
  type TelegramPairingCodeResponse,
  type UnlinkTelegramChannelResponse,
  type UpdateTelegramChannelRequest,
} from '@exocortex/contracts';
import {
  hashChannelPairingCode,
  type PrismaClient,
  recordChannelEvent,
  resolveChannelWorkspace,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { type ExocortexCredential } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { currentConfinedWorkspace, currentPageScopeRestriction } from '../common/correlation';
import { API_ENV, LOGGER } from '../common/logger.provider';
import { PRISMA } from '../platform/platform.module';

/** How a session minted by the worker for a run is named (`SessionGuard`). */
const SERVICE_SESSION_PREFIX = 'service:';

/** A fresh code from the channel alphabet, from the system's CSPRNG. */
export function generatePairingCode(): string {
  let code = '';
  for (let index = 0; index < CHANNEL_PAIRING_CODE_LENGTH; index += 1) {
    code += CHANNEL_PAIRING_CODE_ALPHABET[randomInt(CHANNEL_PAIRING_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * A person's own messenger links (issue #211, ADR-134): reading the link,
 * making a pairing code, choosing the workspace and the pause after which a
 * new conversation begins (issue #426), unlinking.
 *
 * Every change answers about the caller alone, and none of them can be made
 * by a run of the built-in AI: one sentence on a page somebody else wrote
 * must not be able to point the person's messenger at another chat or open
 * it to a code of its own (`channel_from_run`). A person does it at the
 * browser, or with their own token over MCP.
 */
@Injectable()
export class ChannelLinksService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly access: WorkspaceAccessService,
  ) {}

  private get available(): boolean {
    return this.env.TELEGRAM_WEBHOOK_SECRET !== undefined;
  }

  private get botUsername(): string | null {
    const name = this.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, '') ?? '';
    return /^[A-Za-z0-9_]{3,64}$/.test(name) ? name : null;
  }

  async status(userId: string): Promise<TelegramChannelStatus> {
    this.refuseConfined();
    const [binding, pending] = await Promise.all([
      this.prisma.channelBinding.findUnique({
        where: { userId_channel: { userId, channel: 'TELEGRAM' } },
      }),
      this.prisma.channelPairingCode.findFirst({
        where: { userId, channel: 'TELEGRAM', expiresAt: { gt: new Date() } },
        orderBy: { expiresAt: 'desc' },
        select: { expiresAt: true },
      }),
    ]);
    let link: TelegramChannelStatus['link'] = null;
    if (binding !== null) {
      const effective = await resolveChannelWorkspace(this.prisma, {
        userId,
        preferredWorkspaceId: binding.workspaceId,
      });
      link = {
        linkedAt: binding.createdAt.toISOString(),
        lastMessageAt: binding.lastInboundAt?.toISOString() ?? null,
        workspaceId: binding.workspaceId,
        effectiveWorkspaceId: effective?.id ?? null,
        effectiveWorkspaceName: effective?.name ?? null,
        conversationId: binding.conversationId,
        approvalButtons: binding.approvalButtons,
        newConversationAfterMinutes: binding.newConversationAfterMinutes,
      };
    }
    return {
      available: this.available,
      botUsername: this.botUsername,
      link,
      pendingCodeExpiresAt: binding === null ? (pending?.expiresAt.toISOString() ?? null) : null,
    };
  }

  async createPairingCode(actor: {
    userId: string;
    sessionId: string;
  }): Promise<TelegramPairingCodeResponse> {
    this.refuseRun(actor);
    if (!this.available) {
      throw new AppError('channel_unavailable', 'This deployment has no Telegram bot configured');
    }
    const now = new Date();
    const issued = await this.prisma.channelEvent.count({
      where: {
        userId: actor.userId,
        channel: 'TELEGRAM',
        kind: 'code_issued',
        createdAt: { gte: new Date(now.getTime() - 60 * 60 * 1000) },
      },
    });
    if (issued >= CHANNEL_PAIRING_CODES_PER_HOUR) {
      throw new AppError('channel_code_limit', 'Too many pairing codes in the last hour');
    }

    const code = generatePairingCode();
    const expiresAt = new Date(now.getTime() + CHANNEL_PAIRING_CODE_TTL_MS);
    await this.prisma.$transaction(async (tx) => {
      // One code at a time: a new one replaces any still waiting.
      await tx.channelPairingCode.deleteMany({
        where: { userId: actor.userId, channel: 'TELEGRAM' },
      });
      await tx.channelPairingCode.create({
        data: {
          userId: actor.userId,
          channel: 'TELEGRAM',
          codeHash: hashChannelPairingCode(code),
          expiresAt,
        },
      });
      await recordChannelEvent(tx, {
        channel: 'TELEGRAM',
        kind: 'code_issued',
        userId: actor.userId,
        now,
      });
    });
    this.logger.info('Telegram pairing code issued', { userId: actor.userId });

    const botUsername = this.botUsername;
    return {
      code,
      expiresAt: expiresAt.toISOString(),
      startCommand: `/start ${code}`,
      deepLink: botUsername === null ? null : `https://t.me/${botUsername}?start=${code}`,
      botUsername,
    };
  }

  async update(
    actor: { userId: string; sessionId: string },
    request: UpdateTelegramChannelRequest,
  ): Promise<TelegramChannelStatus> {
    this.refuseRun(actor);
    const binding = await this.prisma.channelBinding.findUnique({
      where: { userId_channel: { userId: actor.userId, channel: 'TELEGRAM' } },
      select: {
        id: true,
        externalUserId: true,
        workspaceId: true,
        newConversationAfterMinutes: true,
      },
    });
    if (binding === null) {
      throw new AppError('channel_not_linked', 'No Telegram chat is linked to this account');
    }
    if (request.workspaceId !== undefined && request.workspaceId !== null) {
      await this.assertConversationWorkspace(request.workspaceId, actor.userId);
    }
    if (request.workspaceId !== undefined && binding.workspaceId !== request.workspaceId) {
      // Another workspace is another conversation: the next message starts one there.
      await this.prisma.channelBinding.update({
        where: { id: binding.id },
        data: { workspaceId: request.workspaceId, conversationId: null },
      });
    }
    const pause = request.newConversationAfterMinutes;
    if (pause !== undefined && pause !== binding.newConversationAfterMinutes) {
      // Read when the next message arrives: the conversation it would
      // continue stays as it is, only the pause that ends it changes.
      const now = new Date();
      await this.prisma.$transaction(async (tx) => {
        await tx.channelBinding.update({
          where: { id: binding.id },
          data: { newConversationAfterMinutes: pause },
        });
        await recordChannelEvent(tx, {
          channel: 'TELEGRAM',
          kind: 'new_conversation_after',
          userId: actor.userId,
          externalUserId: binding.externalUserId,
          detail: String(pause),
          now,
        });
      });
      this.logger.info('Telegram pause before a new conversation changed', {
        userId: actor.userId,
        minutes: pause,
      });
    }
    return this.status(actor.userId);
  }

  /** A workspace the person may read and that is no memory workspace, or a refusal. */
  private async assertConversationWorkspace(workspaceId: string, userId: string): Promise<void> {
    const role = await this.access.findRole(workspaceId, userId);
    assertPolicy(canReadWorkspace(role));
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { isMemory: true },
    });
    if (workspace === null || workspace.isMemory) {
      throw new AppError(
        'channel_workspace_invalid',
        'A memory workspace cannot take conversations from a channel',
      );
    }
  }

  /**
   * Switches the buttons under a notice about an approval on or off
   * (ADR-137). A person decides that signed in at the browser and nowhere
   * else: a button in a messenger answers approvals in their name, and no
   * token, an agent's or a run's, may open that door for them. Switching it
   * off takes every button already sent out of the table, so none answers
   * any more.
   */
  async setApprovalButtons(input: {
    userId: string;
    credential: ExocortexCredential | undefined;
    request: SetTelegramApprovalButtonsRequest;
  }): Promise<TelegramChannelStatus> {
    if (input.credential !== 'session') {
      throw new AppError(
        'channel_approval_buttons_browser_only',
        'Approval buttons in a messenger are switched by the person, signed in at the browser',
      );
    }
    this.refuseConfined();
    const binding = await this.prisma.channelBinding.findUnique({
      where: { userId_channel: { userId: input.userId, channel: 'TELEGRAM' } },
      select: { id: true, externalUserId: true, approvalButtons: true },
    });
    if (binding === null) {
      throw new AppError('channel_not_linked', 'No Telegram chat is linked to this account');
    }
    const enabled = input.request.enabled;
    if (binding.approvalButtons !== enabled) {
      const now = new Date();
      await this.prisma.$transaction(async (tx) => {
        await tx.channelBinding.update({
          where: { id: binding.id },
          data: { approvalButtons: enabled },
        });
        if (!enabled) {
          await tx.channelApprovalButton.deleteMany({ where: { bindingId: binding.id } });
        }
        await recordChannelEvent(tx, {
          channel: 'TELEGRAM',
          kind: 'approval_buttons',
          userId: input.userId,
          externalUserId: binding.externalUserId,
          detail: enabled ? 'on' : 'off',
          now,
        });
      });
      this.logger.info('Telegram approval buttons switched', {
        userId: input.userId,
        enabled,
      });
    }
    return this.status(input.userId);
  }

  async unlink(actor: {
    userId: string;
    sessionId: string;
  }): Promise<UnlinkTelegramChannelResponse> {
    this.refuseRun(actor);
    const now = new Date();
    const unlinked = await this.prisma.$transaction(async (tx) => {
      const binding = await tx.channelBinding.findUnique({
        where: { userId_channel: { userId: actor.userId, channel: 'TELEGRAM' } },
        select: { id: true, externalUserId: true },
      });
      await tx.channelPairingCode.deleteMany({
        where: { userId: actor.userId, channel: 'TELEGRAM' },
      });
      if (binding === null) return false;
      await tx.channelBinding.delete({ where: { id: binding.id } });
      // Messages still waiting behind a run are not posted any more, and
      // nothing waiting to be sent reaches the chat: the delivery reads the
      // link when it sends, and the link is gone.
      await tx.channelInboundUpdate.updateMany({
        where: {
          channel: 'TELEGRAM',
          externalUserId: binding.externalUserId,
          status: { in: ['PENDING', 'WAITING'] },
        },
        data: { status: 'IGNORED', outcome: 'unlinked', text: null, processedAt: now },
      });
      await recordChannelEvent(tx, {
        channel: 'TELEGRAM',
        kind: 'unlinked',
        userId: actor.userId,
        externalUserId: binding.externalUserId,
        detail: 'person',
        now,
      });
      return true;
    });
    if (unlinked) this.logger.info('Telegram chat unlinked', { userId: actor.userId });
    return { unlinked };
  }

  private refuseRun(actor: { sessionId: string }): void {
    if (actor.sessionId.startsWith(SERVICE_SESSION_PREFIX)) {
      throw new AppError(
        'channel_from_run',
        "A run of the built-in AI cannot change a person's messenger link",
      );
    }
    this.refuseConfined();
  }

  /**
   * A link starts runs with the whole account's authority, so a credential
   * confined to pages or to one workspace (ADR-044, ADR-071) may neither make
   * one nor change one, and reading it would name a workspace past its reach.
   */
  private refuseConfined(): void {
    if (currentPageScopeRestriction() !== null || currentConfinedWorkspace() !== null) {
      throw new AppError(
        'channel_confined',
        'A credential confined to pages or to one workspace cannot reach a messenger link',
      );
    }
  }
}
