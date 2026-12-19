import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { type WorkspaceAccessService } from '@exocortex/auth';
import { settingsSchema } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { type SettingsService } from '../platform/settings.service';

import { TranscriptionService } from './transcription.service';

/**
 * Voice messages at the API (issue #211, ADR-136): consent is the person's
 * at the browser, a run cannot speak, and a refused voice message never
 * reaches the storage.
 */

const USER = 'user_0000000001';
const WORKSPACE = 'workspace_00000001';
const TERMS = { provider: 'openrouter', model: 'openai/whisper-large-v3-turbo', noRetention: true };
const OGG = readFileSync(
  join(process.cwd(), '../../packages/contracts/src/__fixtures__/audio/tone.ogg'),
);

function service(options: { allowed?: boolean; consent?: boolean } = {}) {
  const settings = settingsSchema.parse({
    'ai.transcriptionAllowed': options.allowed ?? true,
    'ai.transcriptionEnabled': true,
  });
  const upserts: unknown[] = [];
  const prisma = {
    transcriptionConsent: {
      findUnique: vi.fn(async () =>
        options.consent === true ? { ...TERMS, userId: USER, grantedAt: new Date() } : null,
      ),
      upsert: vi.fn(async (input: unknown) => {
        upserts.push(input);
        return {};
      }),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    transcription: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'tr_1',
        status: 'PENDING',
        errorCode: null,
        storageKey: null,
        aiRunId: null,
        createdAt: new Date(),
        finishedAt: null,
        durationSeconds: null,
        format: null,
        ...data,
      })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'tr_1',
        userId: USER,
        workspaceId: WORKSPACE,
        source: 'BROWSER',
        byteSize: 1,
        storageKey: null,
        aiRunId: null,
        createdAt: new Date(),
        finishedAt: new Date(),
        durationSeconds: null,
        format: null,
        ...data,
      })),
    },
    aiProviderConnection: {
      findMany: vi.fn(async () => [
        {
          id: 'aic_system_openrouter',
          scope: 'SYSTEM',
          ownerUserId: null,
          workspaceId: null,
          provider: 'openrouter',
          status: 'ACTIVE',
          purposes: ['transcription'],
        },
      ]),
    },
    user: { findUnique: vi.fn(async () => ({ aiProviderAllowlist: [] })) },
    setting: { findMany: vi.fn(async () => []) },
    workspaceSetting: { findMany: vi.fn(async () => []) },
  };
  const storage = { putObject: vi.fn() } as unknown as ObjectStorage;
  const queues = { enqueueAndWait: vi.fn() } as unknown as QueueRegistry;
  const access = {
    findRole: vi.fn(async () => 'EDITOR'),
  } as unknown as WorkspaceAccessService;
  const settingsService = {
    get: vi.fn(async () => settings),
    getForWorkspace: vi.fn(async () => settings),
  } as unknown as SettingsService;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;
  return {
    transcriptions: new TranscriptionService(
      prisma as unknown as PrismaClient,
      queues,
      storage,
      logger,
      access,
      settingsService,
    ),
    prisma,
    storage,
    queues,
    upserts,
  };
}

describe('consent to voice messages', () => {
  it('is given and withdrawn only at the browser', async () => {
    const { transcriptions, upserts } = service();
    for (const credential of ['api_token', 'service_token', undefined] as const) {
      await expect(
        transcriptions.grantConsent({ userId: USER, credential, terms: TERMS }),
      ).rejects.toMatchObject({ code: 'transcription_consent_browser_only' });
      await expect(
        transcriptions.revokeConsent({ userId: USER, credential }),
      ).rejects.toMatchObject({ code: 'transcription_consent_browser_only' });
    }
    expect(upserts).toEqual([]);
  });

  it('covers only the terms in force, and refuses ones that changed', async () => {
    const { transcriptions, upserts } = service();
    await expect(
      transcriptions.grantConsent({
        userId: USER,
        credential: 'session',
        terms: { ...TERMS, model: 'openai/whisper-1' },
      }),
    ).rejects.toMatchObject({ code: 'transcription_terms_changed' });
    await transcriptions.grantConsent({ userId: USER, credential: 'session', terms: TERMS });
    expect(upserts).toEqual([
      expect.objectContaining({ create: expect.objectContaining({ userId: USER, ...TERMS }) }),
    ]);
  });
});

describe('POST /api/ai/transcriptions', () => {
  it('refuses a run of the built-in AI', async () => {
    const { transcriptions, storage } = service({ consent: true });
    await expect(
      transcriptions.transcribe({
        userId: USER,
        credential: 'service_token',
        workspaceId: WORKSPACE,
        body: OGG,
        declaredSeconds: null,
        correlationId: 'c',
      }),
    ).rejects.toMatchObject({ code: 'transcription_from_run' });
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it('stores nothing and queues nothing without a consent or with the switch off', async () => {
    for (const options of [{ consent: false }, { consent: true, allowed: false }]) {
      const { transcriptions, storage, queues } = service(options);
      const response = await transcriptions.transcribe({
        userId: USER,
        credential: 'session',
        workspaceId: WORKSPACE,
        body: OGG,
        declaredSeconds: null,
        correlationId: 'c',
      });
      expect(response).toMatchObject({
        outcome: 'failed',
        error: { code: options.consent ? 'disabled' : 'consent_required' },
      });
      expect(storage.putObject).not.toHaveBeenCalled();
      expect(queues.enqueueAndWait).not.toHaveBeenCalled();
    }
  });
});
