import { randomBytes } from 'node:crypto';
import { text } from 'node:stream/consumers';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MockSpeechEngine, SpeechEngineError } from '@exocortex/ai';
import { encryptCredential, WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv, loadDotEnv } from '@exocortex/config';
import {
  aiConnectionSecretPurpose,
  settingsSchema,
  SPEECH_DEFAULT_VOICE,
  type SpeechTerms,
} from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';

import { type SettingsService } from '../platform/settings.service';

import { SpeechService } from './speech.service';

/**
 * Reading answers out against the real database (issue #436, ADR-143): who
 * pays, what a consent covers, whose answer is read, and what is left behind.
 * The engine is a double whose sound is the text it was given.
 */
loadDotEnv();

const key = randomBytes(32);
const SERVER_KEY = 'test-server-elevenlabs-0001';
const OWN_KEY = 'test-own-elevenlabs-key-0002';
const ANSWER = `# Plan\n\n${'Das ist ein Satz. '.repeat(60)}\n\n\`\`\`\ngeheimer code\n\`\`\``;

const keysUsed: string[] = [];
let engineError: SpeechEngineError | null = null;
class Engine extends MockSpeechEngine {
  override speak(input: Parameters<MockSpeechEngine['speak']>[0]) {
    return engineError === null ? super.speak(input) : Promise.reject(engineError);
  }
}

let overrides: Record<string, unknown> = {};
let prisma: PrismaClient;
let service: SpeechService;
let anna: string;
let bert: string;
let workspaceId: string;
let runId: string;

const settings = () => settingsSchema.parse({ 'ai.speechAllowed': true, ...overrides });
const server: SpeechTerms = {
  provider: 'elevenlabs',
  model: 'eleven_flash_v2_5',
  account: 'SYSTEM',
};
const consent = (terms: SpeechTerms = server, userId = anna) =>
  service.grantConsent({ userId, credential: 'session', terms });
const speak = (request: Parameters<SpeechService['speak']>[0]['request'], userId = anna) =>
  service.speak({ userId, credential: 'session', request, correlationId: 'c' });

async function ownConnection(userId: string, status: 'ACTIVE' | 'DISABLED' = 'ACTIVE') {
  const secret = encryptCredential({
    key,
    purpose: aiConnectionSecretPurpose({
      scope: 'USER',
      ownerUserId: userId,
      workspaceId: null,
      provider: 'elevenlabs',
    }),
    plaintext: OWN_KEY,
  });
  await prisma.aiProviderConnection.create({
    data: {
      scope: 'USER',
      ownerUserId: userId,
      provider: 'elevenlabs',
      label: 'ElevenLabs',
      status,
      purposes: ['speech'],
      secretCiphertext: secret.ciphertext,
      secretIv: secret.iv,
      secretAuthTag: secret.authTag,
      secretKeyVersion: secret.keyVersion,
      secretBinding: 'CONNECTION',
      hint: '0002',
      createdById: userId,
    },
  });
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  service = new SpeechService(
    prisma,
    { CREDENTIAL_ENCRYPTION_KEY: key.toString('base64'), AI_PROVIDER: 'mock' } as unknown as ApiEnv,
    createLogger({ name: 'speech-test', level: 'silent' }),
    new WorkspaceAccessService(prisma),
    {
      get: async () => settings(),
      getForWorkspace: async () => settings(),
    } as unknown as SettingsService,
    ({ apiKey }) => {
      keysUsed.push(apiKey);
      return new Engine();
    },
  );
  const suffix = Date.now().toString(36);
  const [first, second] = await Promise.all(
    ['anna', 'bert'].map((name) =>
      prisma.user.create({
        data: { email: `speech-${name}-${suffix}@exocortex.test`, name, emailVerified: true },
      }),
    ),
  );
  anna = first!.id;
  bert = second!.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: 'Vorlesen',
      slug: `speech-${suffix}`,
      members: {
        create: [
          { userId: anna, role: 'OWNER' },
          { userId: bert, role: 'MEMBER' },
        ],
      },
    },
  });
  workspaceId = workspace.id;
  const run = await prisma.aiRun.create({
    data: {
      workspaceId,
      createdById: anna,
      status: 'COMPLETED',
      provider: 'mock',
      model: 'mock',
      messages: [],
      resultText: ANSWER,
      correlationId: 'c',
    },
  });
  runId = run.id;
});

beforeEach(async () => {
  overrides = {};
  engineError = null;
  keysUsed.length = 0;
  await prisma.aiProviderConnection.deleteMany({ where: { provider: 'elevenlabs' } });
  await prisma.speechProfile.deleteMany({ where: { userId: { in: [anna, bert] } } });
  await prisma.aiRun.deleteMany({ where: { workspaceId, kind: 'SPEECH' } });
});

afterAll(async () => {
  await prisma.aiProviderConnection.deleteMany({ where: { provider: 'elevenlabs' } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: [anna, bert] } } });
  await prisma.$disconnect();
});

describe('who may be read to', () => {
  it('needs the switch, a key and the consent, in this order', async () => {
    overrides = { 'ai.speechAllowed': false };
    expect((await service.status(anna, null)).blockedBy).toBe('disabled');
    overrides = {};
    expect(await service.status(anna, null)).toMatchObject({
      blockedBy: 'unavailable',
      terms: null,
    });
    await service.setServerKey(anna, 'session', SERVER_KEY);
    expect(await service.status(anna, null)).toMatchObject({
      blockedBy: 'consent_required',
      terms: server,
    });
    await expect(speak({ runId, part: 0 })).rejects.toMatchObject({
      code: 'speech_blocked',
      details: { blockedBy: 'consent_required' },
    });
    expect(await consent()).toMatchObject({ blockedBy: null, consentCurrent: true });
    expect(keysUsed).toEqual([]);
  });

  it('lets a workspace or the person leave ElevenLabs out', async () => {
    await service.setServerKey(anna, 'session', SERVER_KEY);
    await consent();
    await prisma.user.update({
      where: { id: anna },
      data: { aiProviderAllowlist: ['openrouter'] },
    });
    expect((await service.status(anna, null)).blockedBy).toBe('provider_not_allowed');
    await prisma.user.update({ where: { id: anna }, data: { aiProviderAllowlist: [] } });
    await prisma.workspaceSetting.create({
      data: { workspaceId, key: 'ai.providerElevenlabsAllowed', value: false },
    });
    expect((await service.status(anna, workspaceId)).blockedBy).toBe('provider_not_allowed');
    await expect(speak({ runId, part: 0 })).rejects.toMatchObject({ code: 'speech_blocked' });
    await prisma.workspaceSetting.deleteMany({ where: { workspaceId } });
  });

  it('takes the consent from the browser only, and only for the terms in force', async () => {
    await service.setServerKey(anna, 'session', SERVER_KEY);
    for (const credential of ['api_token', 'service_token', 'app_token', undefined] as const) {
      await expect(
        service.grantConsent({ userId: anna, credential, terms: server }),
      ).rejects.toMatchObject({ code: 'speech_consent_browser_only' });
      await expect(service.revokeConsent({ userId: anna, credential })).rejects.toMatchObject({
        code: 'speech_consent_browser_only',
      });
    }
    // Read as one's own account, but the server's would pay.
    await expect(consent({ ...server, account: 'USER' })).rejects.toMatchObject({
      code: 'speech_terms_changed',
    });
    await consent();
    overrides = { 'ai.speechModel': 'eleven_multilingual_v2' };
    expect((await service.status(anna, null)).blockedBy).toBe('consent_required');
  });

  it('refuses a run everything but reading the state', async () => {
    const credential = 'service_token' as const;
    const code = 'speech_from_run';
    await expect(
      service.speak({ userId: anna, credential, request: { runId, part: 0 }, correlationId: 'c' }),
    ).rejects.toMatchObject({ code });
    await expect(service.update(anna, credential, { telegram: 'always' })).rejects.toMatchObject({
      code,
    });
    await expect(service.setServerKey(anna, credential, SERVER_KEY)).rejects.toMatchObject({
      code,
    });
    await expect(service.removeServerKey(anna, credential)).rejects.toMatchObject({ code });
  });
});

describe('who pays', () => {
  it('is the person’s own key before the server’s, and nobody when theirs is off', async () => {
    await service.setServerKey(anna, 'session', SERVER_KEY);
    await consent();
    await service.voices(anna);
    await ownConnection(anna);
    await service.voices(anna);
    expect(keysUsed).toEqual([SERVER_KEY, OWN_KEY]);
    // Another account than the one agreed to: asked again before a word goes out.
    expect(await service.status(anna, null)).toMatchObject({
      terms: { account: 'USER' },
      blockedBy: 'consent_required',
    });

    await prisma.aiProviderConnection.updateMany({
      where: { scope: 'USER', provider: 'elevenlabs' },
      data: { status: 'DISABLED' },
    });
    expect((await service.status(anna, null)).blockedBy).toBe('connection_refused');
  });

  it('asks again when the own key is gone and the server’s would step in', async () => {
    await ownConnection(anna);
    await consent({ ...server, account: 'USER' });
    expect((await service.status(anna, null)).blockedBy).toBeNull();
    await prisma.aiProviderConnection.deleteMany({ where: { scope: 'USER', ownerUserId: anna } });
    await service.setServerKey(anna, 'session', SERVER_KEY);
    expect((await service.status(anna, null)).blockedBy).toBe('consent_required');
  });

  it('keeps the server key encrypted, shows only its end, and replaces it in place', async () => {
    const stored = await service.setServerKey(anna, 'session', SERVER_KEY);
    expect(stored).toMatchObject({ configured: true, hint: '0001', available: true });
    await service.setServerKey(anna, 'session', 'test-server-elevenlabs-0009');
    const rows = await prisma.aiProviderConnection.findMany({
      where: { provider: 'elevenlabs', scope: 'SYSTEM' },
    });
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('test-server');
    expect(rows[0]).toMatchObject({ credentialRef: null, purposes: ['speech'], hint: '0009' });
    expect(await service.removeServerKey(anna, 'session')).toMatchObject({ configured: false });
  });

  it('never lets a speaking key do anything else, nor another key speak', async () => {
    await service.setServerKey(anna, 'session', SERVER_KEY);
    await expect(
      prisma.aiProviderConnection.updateMany({
        where: { provider: 'elevenlabs' },
        data: { purposes: ['speech', 'chat'] },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.aiProviderConnection.create({
        data: {
          scope: 'SYSTEM',
          provider: 'cline',
          label: 'x',
          credentialRef: 'CLINE_API_KEY',
          purposes: ['speech'],
        },
      }),
    ).rejects.toThrow();
  });
});

describe('reading out', () => {
  beforeEach(async () => {
    await service.setServerKey(anna, 'session', SERVER_KEY);
    await consent();
  });

  it('reads a run’s answer piece by piece and leaves a number behind', async () => {
    const first = await speak({ runId, part: 0 });
    const sound = await text(first.audio);
    expect(sound).toMatch(new RegExp(`^MOCK-MP3:${SPEECH_DEFAULT_VOICE.id}:Plan\\.\nDas ist`));
    expect(first.parts).toBe(2);
    const second = await text((await speak({ runId, part: 1 })).audio);
    expect(second).not.toContain('geheimer code');
    await expect(speak({ runId, part: 2 })).rejects.toMatchObject({ code: 'not_found' });

    await vi.waitFor(async () => {
      const runs = await prisma.aiRun.findMany({ where: { workspaceId, kind: 'SPEECH' } });
      expect(runs).toHaveLength(2);
      expect(runs[0]).toMatchObject({
        createdById: anna,
        status: 'COMPLETED',
        billingScope: 'SYSTEM',
        model: server.model,
        resultText: null,
      });
      expect(runs.every((run) => (run.characters ?? 0) > 0)).toBe(true);
      expect(JSON.stringify(runs)).not.toContain('Das ist ein Satz');
    });
  });

  it('reads nobody else’s chat answer, and no answer that is not finished', async () => {
    await consent(server, bert);
    await expect(speak({ runId, part: 0 }, bert)).rejects.toMatchObject({ code: 'not_found' });
    await prisma.aiRun.update({ where: { id: runId }, data: { status: 'RUNNING' } });
    await expect(speak({ runId, part: 0 })).rejects.toMatchObject({ code: 'not_found' });
    await prisma.aiRun.update({ where: { id: runId }, data: { status: 'COMPLETED' } });
  });

  it('counts what was asked for when the listener stops', async () => {
    const { audio } = await speak({ runId, part: 0 });
    audio.destroy();
    await vi.waitFor(async () => {
      expect(await prisma.aiRun.count({ where: { workspaceId, kind: 'SPEECH' } })).toBe(1);
    });
  });

  it('says what the provider refused without its words', async () => {
    engineError = new SpeechEngineError('quota', 401);
    await expect(speak({ workspaceId, text: 'Hallo' })).rejects.toMatchObject({
      code: 'speech_key_refused',
    });
    await vi.waitFor(async () => {
      const refused = await prisma.aiRun.findFirst({ where: { workspaceId, kind: 'SPEECH' } });
      expect(refused).toMatchObject({ status: 'FAILED', characters: 0 });
    });
    engineError = new SpeechEngineError('voice_not_found', 404);
    await expect(speak({ workspaceId, text: 'Hallo' })).rejects.toMatchObject({
      code: 'speech_voice_not_found',
    });
    engineError = null;
    await expect(speak({ workspaceId, text: '```\nx\n```' })).rejects.toMatchObject({
      code: 'speech_empty',
    });
  });

  it('takes a voice of the account and nothing else', async () => {
    await expect(
      service.update(anna, 'session', { voiceId: 'unknownvoice1' }),
    ).rejects.toMatchObject({ code: 'speech_voice_not_found' });
    expect(
      await service.update(anna, 'session', { voiceId: 'mockvoicede1', telegram: 'off' }),
    ).toMatchObject({ voice: { id: 'mockvoicede1', name: 'Mock Deutsch' }, telegram: 'off' });
    expect(await text((await speak({ workspaceId, text: 'Hallo' })).audio)).toBe(
      'MOCK-MP3:mockvoicede1:Hallo',
    );
    // Withdrawing the consent keeps the choices.
    expect(await service.revokeConsent({ userId: anna, credential: 'session' })).toMatchObject({
      consent: null,
      voice: { id: 'mockvoicede1' },
      telegram: 'off',
    });
  });
});
