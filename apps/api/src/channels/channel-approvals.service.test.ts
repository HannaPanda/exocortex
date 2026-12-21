import { describe, expect, it, vi } from 'vitest';

import { type AttentionItemResponse } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { type AttentionService } from '../attention/attention.service';
import { AppError } from '../common/app-error';

import { ChannelApprovalsService } from './channel-approvals.service';

/**
 * Redeeming a pressed approval button (issue #211, ADR-137) against an
 * in-memory stand-in for the three tables it reads. What the security lab
 * plays over the whole path, this pins down rule by rule: the claim comes
 * first, every refusal is the same answer, and the item is answered as the
 * person through the service the browser uses, never by anything else.
 */

const logger = { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
const HASH = 'h'.repeat(64);

interface World {
  row: Record<string, unknown> | null;
  button: Record<string, unknown> | null;
  binding: Record<string, unknown> | null;
  resolve: AttentionService['resolve'];
}

function world(overrides: Partial<World> = {}) {
  const events: Record<string, unknown>[] = [];
  const state: World = {
    row: {
      channel: 'TELEGRAM',
      kind: 'callback',
      externalUserId: '4242',
      externalChatId: '4242',
      chatType: 'private',
      callbackDataHash: HASH,
    },
    button: {
      id: 'btn_1',
      bindingId: 'bind_1',
      userId: 'user_1',
      attentionItemId: 'att_1',
      optionId: 'yes',
      expiresAt: new Date(Date.now() + 60_000),
    },
    binding: {
      userId: 'user_1',
      externalUserId: '4242',
      externalChatId: '4242',
      approvalButtons: true,
      user: { disabledAt: null },
    },
    resolve: vi.fn(
      async () =>
        ({
          attentionItem: { status: 'resolved', resolution: { optionId: 'yes' } },
        }) as unknown as AttentionItemResponse,
    ),
    ...overrides,
  };
  let button = state.button;
  const prisma = {
    channelInboundUpdate: { findUnique: vi.fn(async () => state.row) },
    channelApprovalButton: {
      findUnique: vi.fn(async () => button),
      deleteMany: vi.fn(async ({ where }: { where: { id?: string } }) => {
        if (where.id === undefined) return { count: 0 };
        if (button === null || button['id'] !== where.id) return { count: 0 };
        button = null;
        return { count: 1 };
      }),
    },
    channelBinding: { findUnique: vi.fn(async () => state.binding) },
    channelEvent: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        events.push(data);
      }),
    },
  };
  (prisma as unknown as { $transaction: unknown }).$transaction = vi.fn(
    async (work: (tx: unknown) => Promise<unknown>) => work(prisma),
  );
  const resolve = vi.fn(state.resolve);
  const service = new ChannelApprovalsService(prisma as unknown as PrismaClient, logger, {
    resolve,
  } as unknown as AttentionService);
  const answer = (tokenUserId = 'user_1') =>
    service.answer({ updateRowId: 'upd_1', tokenUserId, correlationId: 'c' });
  return { answer, resolve, events, buttonLeft: () => button };
}

const INVALID = { outcome: 'invalid', attentionItemId: null, optionId: null };

describe('ChannelApprovalsService', () => {
  it('answers the item as the person, through the browser’s service, once', async () => {
    const w = world();
    expect(await w.answer()).toEqual({
      outcome: 'answered',
      attentionItemId: 'att_1',
      optionId: 'yes',
    });
    expect(w.resolve).toHaveBeenCalledWith({
      attentionItemId: 'att_1',
      actor: { kind: 'human', userId: 'user_1', agentLabel: null },
      // Named as the button it is (issue #425): an approval takes the browser
      // or this one-time press, never a token.
      via: 'approval_button',
      request: { optionId: 'yes' },
      correlationId: 'c',
      // An approved call is not waited for; its notice is drawn again (issue #441).
      channelUpdateRowId: 'upd_1',
    });
    expect(w.buttonLeft()).toBeNull();
    // The same press again (a replay with a new update id): nothing left to claim.
    expect(await w.answer()).toEqual(INVALID);
    expect(w.resolve).toHaveBeenCalledTimes(1);
  });

  it('refuses alike, after the claim, whatever is wrong', async () => {
    const later = new Date(Date.now() - 1);
    const cases: [string, Partial<World>, string?][] = [
      ['expired', { button: { ...world().buttonLeft()!, expiresAt: later } }],
      ['another account’s button', {}, 'user_2'],
      ['another sender', { binding: { ...baseBinding(), externalUserId: '9999' } }],
      ['another chat', { row: { ...baseRow(), externalChatId: '-100', chatType: 'group' } }],
      ['locked account', { binding: { ...baseBinding(), user: { disabledAt: new Date() } } }],
      ['switched off', { binding: { ...baseBinding(), approvalButtons: false } }],
      ['link gone', { binding: null }],
      ['no such button', { button: null }],
      ['not a press', { row: { ...baseRow(), kind: 'text' } }],
    ];
    for (const [label, overrides, tokenUserId] of cases) {
      const w = world(overrides);
      expect(await w.answer(tokenUserId), label).toEqual(INVALID);
      expect(w.resolve, label).not.toHaveBeenCalled();
      // A button that was found is gone, whatever the refusal: it never answers again.
      if (label !== 'not a press') expect(w.buttonLeft(), label).toBeNull();
    }
  });

  it('passes the service’s own refusals on as the same "no longer valid"', async () => {
    for (const code of ['attention_item_settled', 'not_found', 'attention_human_only'] as const) {
      const w = world({
        resolve: vi.fn(async () => {
          throw new AppError(code, 'refused');
        }),
      });
      expect(await w.answer(), code).toEqual(INVALID);
      expect(w.events.at(-1), code).toMatchObject({ kind: 'approval_refused', detail: code });
    }
  });

  it('names an approval whose pages moved as stale: nothing approved (ADR-068)', async () => {
    const w = world({
      resolve: vi.fn(
        async () =>
          ({
            attentionItem: { status: 'obsolete', resolution: { reason: 'subject_changed' } },
          }) as unknown as AttentionItemResponse,
      ),
    });
    expect((await w.answer()).outcome).toBe('stale');
  });
});

function baseRow(): Record<string, unknown> {
  return {
    channel: 'TELEGRAM',
    kind: 'callback',
    externalUserId: '4242',
    externalChatId: '4242',
    chatType: 'private',
    callbackDataHash: HASH,
  };
}

function baseBinding(): Record<string, unknown> {
  return {
    userId: 'user_1',
    externalUserId: '4242',
    externalChatId: '4242',
    approvalButtons: true,
    user: { disabledAt: null },
  };
}
