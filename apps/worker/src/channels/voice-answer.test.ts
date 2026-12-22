import { randomBytes } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { MockSpeechEngine } from '@exocortex/ai';
import { encryptCredential } from '@exocortex/auth';
import {
  aiConnectionSecretPurpose,
  settingsSchema,
  SPEECH_TELEGRAM_MAX_CHARS,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { type TelegramClient } from './telegram-api';
import { sendVoiceAnswer, wantsVoiceAnswer } from './voice-answer';

/** An answer as a voice message on Telegram (issue #436, ADR-143). */

const USER = 'user_0000000001';
const key = randomBytes(32);
const secret = encryptCredential({
  key,
  purpose: aiConnectionSecretPurpose({
    scope: 'SYSTEM',
    ownerUserId: null,
    workspaceId: null,
    provider: 'elevenlabs',
  }),
  plaintext: 'test-server-key-0001',
});

function setup(
  input: {
    telegram?: 'OFF' | 'ON_VOICE' | 'ALWAYS';
    consent?: boolean;
    spoken?: boolean;
    answer?: string;
    owner?: string;
    sendOk?: boolean;
  } = {},
) {
  const consent = input.consent ?? true;
  const created: Record<string, unknown>[] = [];
  const prisma = {
    speechProfile: {
      findUnique: vi.fn(async () => ({
        telegram: input.telegram ?? 'ALWAYS',
        consentProvider: consent ? 'elevenlabs' : null,
        consentModel: consent ? 'eleven_flash_v2_5' : null,
        consentAccount: consent ? 'SYSTEM' : null,
        consentAt: consent ? new Date() : null,
        voiceId: 'mockvoicede1',
        voiceName: 'Mock',
      })),
    },
    channelInboundUpdate: {
      findFirst: vi.fn(async () => (input.spoken === true ? { id: 'u' } : null)),
    },
    aiRun: {
      findUnique: vi.fn(async () => ({
        createdById: input.owner ?? USER,
        workspaceId: 'ws',
        status: 'COMPLETED',
        resultText: input.answer ?? '**Hallo** Welt',
      })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
      }),
    },
    aiProviderConnection: {
      findMany: vi.fn(async () => [
        {
          id: 'aic_speech',
          scope: 'SYSTEM',
          ownerUserId: null,
          workspaceId: null,
          provider: 'elevenlabs',
          status: 'ACTIVE',
          purposes: ['speech'],
          credentialRef: null,
          secretCiphertext: secret.ciphertext,
          secretIv: secret.iv,
          secretAuthTag: secret.authTag,
          secretKeyVersion: secret.keyVersion,
          secretBinding: 'CONNECTION',
        },
      ]),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    user: { findUnique: vi.fn(async () => ({ aiProviderAllowlist: [], locale: 'de' })) },
    setting: { findMany: vi.fn(async () => []) },
    workspaceSetting: { findMany: vi.fn(async () => []) },
  } as unknown as PrismaClient;
  const sendFile = vi.fn<TelegramClient['sendFile']>(async () =>
    input.sendOk === false ? { ok: false, retry: false, reason: 'telegram_400' } : { ok: true },
  );
  const keys: string[] = [];
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;
  return {
    prisma,
    created,
    sendFile,
    keys,
    send: () =>
      sendVoiceAnswer(
        {
          prisma,
          logger,
          encryptionKey: key,
          readSettings: async () => settingsSchema.parse({ 'ai.speechAllowed': true }),
          engineFor: (apiKey) => {
            keys.push(apiKey);
            return new MockSpeechEngine();
          },
        },
        { sendFile } as unknown as TelegramClient,
        { chatId: '777', runId: 'run', userId: USER, correlationId: 'c' },
      ),
  };
}

const bytesOf = (test: ReturnType<typeof setup>) =>
  Buffer.from(test.sendFile.mock.calls[0]![0].bytes).toString('utf8');

describe('when an answer is also a voice message', () => {
  const wants = (input: Parameters<typeof setup>[0]) =>
    wantsVoiceAnswer(setup(input).prisma, { userId: USER, runId: 'run' });

  it('follows the choice, and what the person sent', async () => {
    expect(await wants({ telegram: 'ALWAYS' })).toBe(true);
    expect(await wants({ telegram: 'OFF', spoken: true })).toBe(false);
    expect(await wants({ telegram: 'ON_VOICE' })).toBe(false);
    expect(await wants({ telegram: 'ON_VOICE', spoken: true })).toBe(true);
  });

  it('is never without a consent', async () => {
    expect(await wants({ telegram: 'ALWAYS', consent: false })).toBe(false);
  });
});

describe('sending it', () => {
  it('reads the words out with the stored key and counts them', async () => {
    const test = setup();
    expect(await test.send()).toBeNull();
    expect(test.keys).toEqual(['test-server-key-0001']);
    expect(test.sendFile.mock.calls[0]![0]).toMatchObject({
      chatId: '777',
      as: 'voice',
      mimeType: 'audio/mpeg',
    });
    expect(bytesOf(test)).toBe('MOCK-MP3:mockvoicede1:Hallo Welt');
    expect(test.created).toMatchObject([
      { kind: 'SPEECH', characters: 10, billingScope: 'SYSTEM', status: 'COMPLETED' },
    ]);
    expect(JSON.stringify(test.created)).not.toContain('Hallo Welt');
  });

  it('stops at the limit and says that the rest is in the text', async () => {
    const test = setup({ answer: 'Das ist ein Satz. '.repeat(1_000) });
    expect(await test.send()).toBeNull();
    const [run] = test.created;
    expect(run?.['characters']).toBeLessThan(SPEECH_TELEGRAM_MAX_CHARS + 100);
    expect(bytesOf(test)).toMatch(/Der Rest steht im Text\.$/u);
  });

  it('sends nothing without a consent, or of somebody else’s run', async () => {
    const refused = setup({ consent: false });
    expect(await refused.send()).toBe('consent_required');
    const foreign = setup({ owner: 'somebody' });
    expect(await foreign.send()).toBe('run_unreadable');
    for (const test of [refused, foreign]) {
      expect(test.sendFile).not.toHaveBeenCalled();
      expect(test.keys).toEqual([]);
    }
  });

  it('names Telegram’s refusal and does not try again', async () => {
    const test = setup({ sendOk: false });
    expect(await test.send()).toBe('telegram_400');
    expect(test.sendFile).toHaveBeenCalledTimes(1);
  });
});
