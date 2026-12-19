import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { type TranscribeInput, type Transcriber } from '@exocortex/ai';
import { settingsSchema } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type ObjectStorage } from '@exocortex/storage';

import { type AiKeyResolver } from '../ai-key';

import { createTranscriptionProcessor } from './processor';
import { transcribe, type TranscriptionDependencies } from './transcribe';

/**
 * Turning a voice message into text in the worker (issue #211, ADR-136),
 * against the real gate and resolver over an in-memory database: nothing is
 * sent without the switch, the consent and a payer; the limits hold before
 * the call; every call is an `ai_run` of kind TRANSCRIPTION without the
 * words; and the browser's audio is deleted whatever the call answered.
 */

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

const USER = 'user_0000000001';
const WORKSPACE = 'workspace_00000001';
const TERMS = { provider: 'openrouter', model: 'openai/whisper-large-v3-turbo', noRetention: true };
const OGG = new Uint8Array(
  readFileSync(join(process.cwd(), '../../packages/contracts/src/__fixtures__/audio/tone.ogg')),
);

interface Connection {
  id: string;
  scope: string;
  ownerUserId: string | null;
  workspaceId: string | null;
  provider: string;
  status: string;
  purposes: string[];
  credentialRef: string | null;
  secretCiphertext: null;
  secretIv: null;
  secretAuthTag: null;
  secretKeyVersion: null;
  secretBinding: null;
}

const SYSTEM_CONNECTION: Connection = {
  id: 'aic_system_openrouter',
  scope: 'SYSTEM',
  ownerUserId: null,
  workspaceId: null,
  provider: 'openrouter',
  status: 'ACTIVE',
  purposes: ['chat', 'transcription'],
  credentialRef: 'OPENROUTER_API_KEY',
  secretCiphertext: null,
  secretIv: null,
  secretAuthTag: null,
  secretKeyVersion: null,
  secretBinding: null,
};

function world(options: {
  consent?: typeof TERMS | null;
  allowed?: boolean;
  workspaceEnabled?: boolean;
  connections?: Connection[];
  heard?: string;
  fail?: boolean;
}) {
  const runs: Record<string, unknown>[] = [];
  const rows = new Map<string, Record<string, unknown>>();
  const prisma = {
    transcriptionConsent: {
      findUnique: vi.fn(async () =>
        options.consent === null
          ? null
          : { ...(options.consent ?? TERMS), userId: USER, grantedAt: new Date() },
      ),
    },
    aiProviderConnection: {
      findMany: vi.fn(async () => options.connections ?? [SYSTEM_CONNECTION]),
    },
    user: { findUnique: vi.fn(async () => ({ aiProviderAllowlist: [] })) },
    setting: { findMany: vi.fn(async () => []) },
    workspaceSetting: { findMany: vi.fn(async () => []) },
    aiModel: { findUnique: vi.fn(async () => null) },
    aiRun: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        runs.push(data);
        return { id: `run_${String(runs.length)}` };
      }),
    },
    transcription: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null),
      updateMany: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = rows.get(where.id);
          if (row !== undefined) Object.assign(row, data);
          return { count: row === undefined ? 0 : 1 };
        },
      ),
    },
  };
  const engineCalls: TranscribeInput[] = [];
  const engine: Transcriber = {
    provider: 'openrouter',
    transcribe: vi.fn(async (input: TranscribeInput) => {
      engineCalls.push(input);
      if (options.fail === true) throw new Error('upstream 500');
      return {
        text: options.heard ?? 'Hallo Welt',
        seconds: 2.5,
        usage: {
          inputTokens: 0,
          outputTokens: 3,
          cachedInputTokens: 0,
          provider: 'openrouter',
          model: input.model,
          providerCostMicroUsd: 14,
          durationMs: 300,
        },
      };
    }),
  };
  const aiKeyFor = vi.fn<AiKeyResolver>(async () => ({
    apiKey: 'k',
    usedOwnKey: false,
    connection: {
      id: 'aic_system_openrouter',
      scope: 'SYSTEM',
      provider: 'openrouter',
      ownerUserId: null,
      reason: 'policy',
    },
  }));
  const settings = settingsSchema.parse({
    'ai.transcriptionAllowed': options.allowed ?? true,
    'ai.transcriptionEnabled': options.workspaceEnabled ?? true,
  });
  const dependencies: TranscriptionDependencies = {
    prisma: prisma as unknown as PrismaClient,
    logger,
    readSettings: async () => Promise.resolve(settings),
    aiKeyFor,
    transcriberFor: () => engine,
  };
  rows.set('tr_1', {
    id: 'tr_1',
    userId: USER,
    workspaceId: WORKSPACE,
    status: 'PENDING',
    storageKey: null,
    durationSeconds: null,
  });
  const request = {
    transcriptionId: 'tr_1',
    userId: USER,
    workspaceId: WORKSPACE,
    audio: OGG,
    declaredSeconds: null,
    correlationId: 'c',
  };
  return { dependencies, prisma, rows, runs, engineCalls, aiKeyFor, request };
}

describe('transcribe', () => {
  it('turns speech into text, paid and recorded without the words', async () => {
    const w = world({});
    const result = await transcribe(w.dependencies, w.request);
    expect(result).toEqual({ outcome: 'ready', text: 'Hallo Welt' });
    expect(w.engineCalls[0]).toMatchObject({
      format: 'ogg',
      model: 'openai/whisper-large-v3-turbo',
      routing: { data_collection: 'deny', zdr: true },
    });
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]).toMatchObject({
      kind: 'TRANSCRIPTION',
      createdById: USER,
      connectionId: 'aic_system_openrouter',
      billingScope: 'SYSTEM',
      routingReason: 'policy',
      providerCostMicroUsd: 14,
    });
    expect(JSON.stringify(w.runs[0])).not.toContain('Hallo Welt');
    expect(w.rows.get('tr_1')).toMatchObject({ status: 'COMPLETED', aiRunId: 'run_1' });
  });

  it('sends nothing when the deployment has voice messages switched off', async () => {
    const w = world({ allowed: false });
    expect(await transcribe(w.dependencies, w.request)).toEqual({
      outcome: 'failed',
      code: 'disabled',
    });
    expect(w.engineCalls).toEqual([]);
    expect(w.aiKeyFor).not.toHaveBeenCalled();
  });

  it('sends nothing without a consent, or with one for another model', async () => {
    for (const consent of [null, { ...TERMS, model: 'openai/whisper-1' }]) {
      const w = world({ consent });
      expect(await transcribe(w.dependencies, w.request)).toEqual({
        outcome: 'failed',
        code: 'consent_required',
      });
      expect(w.engineCalls).toEqual([]);
      expect(w.runs).toEqual([]);
    }
  });

  it('sends nothing where the workspace is off and the person has no connection', async () => {
    const w = world({ workspaceEnabled: false });
    expect(await transcribe(w.dependencies, w.request)).toEqual({
      outcome: 'failed',
      code: 'unavailable',
    });
    expect(w.engineCalls).toEqual([]);
  });

  it('lets the person’s own connection pay where the workspace is off', async () => {
    const own: Connection = {
      ...SYSTEM_CONNECTION,
      id: 'own',
      scope: 'USER',
      ownerUserId: USER,
      credentialRef: null,
    };
    const w = world({ workspaceEnabled: false, connections: [SYSTEM_CONNECTION, own] });
    expect((await transcribe(w.dependencies, w.request)).outcome).toBe('ready');
    expect(w.aiKeyFor.mock.calls[0]?.[1]).toMatchObject({
      purpose: 'transcription',
      principal: { kind: 'user', userId: USER },
      policy: ['USER'],
    });
  });

  it('refuses what is no audio, or longer than ten minutes, before any call', async () => {
    const notAudio = world({});
    expect(
      await transcribe(notAudio.dependencies, {
        ...notAudio.request,
        audio: new TextEncoder().encode('kein Ton'),
      }),
    ).toEqual({ outcome: 'failed', code: 'unsupported_format' });
    // The container says 2.5 s; a declaration cannot lengthen what it says,
    // but where it says nothing the declaration counts.
    const tooLong = world({});
    const truncated = OGG.slice(0, 40);
    expect(
      await transcribe(tooLong.dependencies, {
        ...tooLong.request,
        audio: truncated,
        declaredSeconds: 601,
      }),
    ).toEqual({ outcome: 'failed', code: 'too_long' });
    expect(notAudio.engineCalls).toEqual([]);
    expect(tooLong.engineCalls).toEqual([]);
  });

  it('records a failed call and says so', async () => {
    const w = world({ fail: true });
    expect(await transcribe(w.dependencies, w.request)).toEqual({
      outcome: 'failed',
      code: 'provider_failed',
    });
    expect(w.runs[0]).toMatchObject({ kind: 'TRANSCRIPTION', status: 'FAILED' });
  });

  it('says empty when nothing was heard, after paying for the call', async () => {
    const w = world({ heard: '' });
    expect(await transcribe(w.dependencies, w.request)).toEqual({
      outcome: 'failed',
      code: 'empty',
    });
    expect(w.runs).toHaveLength(1);
  });
});

describe('the browser’s queue job', () => {
  function storage(bytes: Uint8Array) {
    const deleted: string[] = [];
    const store = {
      getObject: vi.fn(async () => {
        const { Readable } = await import('node:stream');
        return Readable.from([Buffer.from(bytes)]);
      }),
      deleteObject: vi.fn(async ({ key }: { key: string }) => {
        deleted.push(key);
      }),
    } as unknown as ObjectStorage;
    return { store, deleted };
  }

  it('deletes the audio after a call, whatever it answered', async () => {
    for (const options of [{}, { fail: true }, { consent: null }]) {
      const w = world(options);
      w.rows.set('tr_1', { ...w.rows.get('tr_1'), storageKey: `transcriptions/${USER}/tr_1` });
      const { store, deleted } = storage(OGG);
      const process = createTranscriptionProcessor({ ...w.dependencies, storage: store });
      await process({
        payload: { correlationId: 'c', transcriptionId: 'tr_1' },
      } as unknown as Parameters<typeof process>[0]);
      expect(deleted).toEqual([`transcriptions/${USER}/tr_1`]);
    }
  });

  it('never calls twice for a row that was settled already', async () => {
    const w = world({});
    w.rows.set('tr_1', { ...w.rows.get('tr_1'), status: 'COMPLETED', storageKey: null });
    const { store } = storage(OGG);
    const process = createTranscriptionProcessor({ ...w.dependencies, storage: store });
    const result = await process({
      payload: { correlationId: 'c', transcriptionId: 'tr_1' },
    } as unknown as Parameters<typeof process>[0]);
    expect(result).toEqual({ outcome: 'failed', code: 'abandoned' });
    expect(w.engineCalls).toEqual([]);
  });
});
