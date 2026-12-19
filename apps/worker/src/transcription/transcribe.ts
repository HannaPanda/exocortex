import { AiTranscriptionTimeoutError, type Transcriber } from '@exocortex/ai';
import { loadTranscriptionGate, type TranscriptionGate } from '@exocortex/auth';
import {
  type AiUsage,
  type AudioFormat,
  effectiveAudioSeconds,
  measureAudioSeconds,
  type Settings,
  sniffAudioFormat,
  type TranscriptionErrorCode,
  transcriptionInferencePolicy,
  transcriptionLimitRefusal,
  type TranscriptionResult,
  transcriptionRouting,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import {
  AiConnectionRefusedError,
  type AiKeyResolver,
  billingOf,
  type ResolvedAiKey,
  type RunBilling,
  WorkspaceKeyUnreadableError,
} from '../ai-key';
import { imageRunData } from '../processors/image-run';

/**
 * Turning one voice message into text (issue #211, ADR-136), for the
 * browser's queue job and for Telegram alike.
 *
 * The gate is asked again here whatever the caller asked before: a consent
 * withdrawn, a switch turned off or a connection disabled while the audio
 * waited stops the call. Then the bytes are judged (a container this takes,
 * within `TRANSCRIPTION_MAX_SECONDS` and `_BYTES`), the one resolver chooses
 * who pays, the engine is called once, and one `ai_run` of kind
 * TRANSCRIPTION records the call, never the audio and never the text. The
 * caller owns the audio and deletes it whatever this answers.
 */

/** The engine is given this long; the browser waits `TRANSCRIPTION_WAIT_MS` for the whole job. */
export const TRANSCRIPTION_MODEL_TIMEOUT_MS = 120_000;

export interface TranscriptionDependencies {
  prisma: PrismaClient;
  logger: Logger;
  readSettings: (workspaceId: string) => Promise<Settings>;
  aiKeyFor: AiKeyResolver;
  /** The engine for one call, paid with `apiKey`. */
  transcriberFor: (apiKey: string) => Transcriber;
  now?: () => Date;
}

export interface TranscribeRequest {
  transcriptionId: string;
  userId: string;
  workspaceId: string;
  audio: Uint8Array;
  /** What the browser or Telegram said the length was; the container wins where it says. */
  declaredSeconds: number | null;
  correlationId: string;
}

/** Whether a voice message may be transcribed now, for a caller that has not fetched it yet. */
export async function transcriptionGateFor(
  dependencies: Pick<TranscriptionDependencies, 'prisma' | 'readSettings'>,
  input: { userId: string; workspaceId: string },
): Promise<TranscriptionGate> {
  return loadTranscriptionGate(dependencies.prisma, {
    ...input,
    settings: await dependencies.readSettings(input.workspaceId),
  });
}

/** Writes how a voice message ended; the row is the receipt the status route reads. */
export async function settleTranscription(
  prisma: PrismaClient,
  id: string,
  outcome: {
    status: 'COMPLETED' | 'FAILED';
    errorCode: TranscriptionErrorCode | null;
    format?: string | null;
    durationSeconds?: number | null;
    aiRunId?: string | null;
    finishedAt: Date;
  },
): Promise<void> {
  await prisma.transcription.updateMany({
    where: { id },
    data: {
      status: outcome.status,
      errorCode: outcome.errorCode,
      finishedAt: outcome.finishedAt,
      ...(outcome.format === undefined ? {} : { format: outcome.format }),
      ...(outcome.durationSeconds === undefined
        ? {}
        : { durationSeconds: outcome.durationSeconds }),
      ...(outcome.aiRunId === undefined ? {} : { aiRunId: outcome.aiRunId }),
    },
  });
}

interface CallRecord {
  request: TranscribeRequest;
  model: string;
  provider: string;
  usage: AiUsage | null;
  billing: RunBilling | null;
  status: 'COMPLETED' | 'FAILED' | 'TIMED_OUT';
  errorCode: string | null;
  seconds: number | null;
  startedAt: Date;
  finishedAt: Date;
}

/**
 * The `ai_run` of one call, written once when it is over like a picture
 * (ADR-090): its id is kept on the transcription row, so it is created here
 * rather than through the picture recorder, which answers nothing. Never
 * fails the voice message: the text is the person's either way.
 */
async function recordCall(
  dependencies: TranscriptionDependencies,
  record: CallRecord,
): Promise<string | null> {
  try {
    const prices = (await dependencies.prisma.aiModel.findUnique({
      where: { slug: record.model },
      select: { inputMicroUsdPerMTok: true, outputMicroUsdPerMTok: true },
    })) ?? { inputMicroUsdPerMTok: null, outputMicroUsdPerMTok: null };
    const data = imageRunData(
      {
        kind: 'TRANSCRIPTION',
        workspaceId: record.request.workspaceId,
        documentId: null,
        userId: record.request.userId,
        // What was heard is the person's message and nowhere else; the run
        // names only that there was a voice message and how long it was.
        prompt:
          record.seconds === null
            ? 'Sprachnachricht'
            : `Sprachnachricht (${String(Math.round(record.seconds))} s)`,
        provider: record.provider,
        model: record.model,
        usage: record.usage,
        billing: record.billing,
        status: record.status,
        errorCode: record.errorCode,
        diagnosis: null,
        startedAt: record.startedAt,
        finishedAt: record.finishedAt,
        correlationId: record.request.correlationId,
      },
      prices,
    );
    const created = await dependencies.prisma.aiRun.create({ data, select: { id: true } });
    return created.id;
  } catch (error: unknown) {
    dependencies.logger.error('Could not record the usage of a voice message', error, {
      workspaceId: record.request.workspaceId,
      model: record.model,
    });
    return null;
  }
}

/** Ends the request with `code`, recorded on the row. */
async function refuse(
  dependencies: TranscriptionDependencies,
  request: TranscribeRequest,
  code: TranscriptionErrorCode,
  extra: { format?: string | null; durationSeconds?: number | null; aiRunId?: string | null } = {},
): Promise<TranscriptionResult> {
  await settleTranscription(dependencies.prisma, request.transcriptionId, {
    status: 'FAILED',
    errorCode: code,
    finishedAt: dependencies.now?.() ?? new Date(),
    ...extra,
  });
  dependencies.logger.info('Voice message not transcribed', {
    transcriptionId: request.transcriptionId,
    code,
  });
  return { outcome: 'failed', code };
}

/** The audio's format and length, or the limit it breaks. */
function judgeAudio(
  request: TranscribeRequest,
):
  | { format: AudioFormat; seconds: number | null }
  | { code: TranscriptionErrorCode; format?: AudioFormat; seconds?: number | null } {
  const format = sniffAudioFormat(request.audio);
  if (format === null) return { code: 'unsupported_format' };
  const seconds = effectiveAudioSeconds(
    measureAudioSeconds(request.audio, format),
    request.declaredSeconds,
  );
  const limit = transcriptionLimitRefusal({ byteSize: request.audio.byteLength, seconds });
  return limit === null ? { format, seconds } : { code: limit, format, seconds };
}

/** The key that pays, or why none may. */
async function payingKey(
  dependencies: TranscriptionDependencies,
  request: TranscribeRequest,
  workspaceEnabled: boolean,
): Promise<ResolvedAiKey | TranscriptionErrorCode> {
  try {
    return await dependencies.aiKeyFor(request.workspaceId, {
      purpose: 'transcription',
      provider: 'openrouter',
      principal: { kind: 'user', userId: request.userId },
      policy: transcriptionInferencePolicy(workspaceEnabled),
    });
  } catch (error: unknown) {
    if (error instanceof WorkspaceKeyUnreadableError) return 'key_unreadable';
    if (error instanceof AiConnectionRefusedError) {
      return error.code === 'no_connection' ? 'unavailable' : 'connection_refused';
    }
    throw error;
  }
}

export async function transcribe(
  dependencies: TranscriptionDependencies,
  request: TranscribeRequest,
): Promise<TranscriptionResult> {
  const settings = await dependencies.readSettings(request.workspaceId);
  const gate = await loadTranscriptionGate(dependencies.prisma, {
    userId: request.userId,
    workspaceId: request.workspaceId,
    settings,
  });
  if (gate.blockedBy !== null) return refuse(dependencies, request, gate.blockedBy);

  const judged = judgeAudio(request);
  if ('code' in judged) {
    return refuse(dependencies, request, judged.code, {
      ...(judged.format === undefined ? {} : { format: judged.format }),
      ...(judged.seconds === undefined ? {} : { durationSeconds: judged.seconds }),
    });
  }
  const { format, seconds } = judged;
  const key = await payingKey(dependencies, request, gate.workspaceEnabled);
  if (typeof key === 'string') {
    return refuse(dependencies, request, key, { format, durationSeconds: seconds });
  }

  return callEngine(dependencies, request, { settings, key, format, seconds });
}

/** The one engine call, recorded as an `ai_run` whatever it answers. */
async function callEngine(
  dependencies: TranscriptionDependencies,
  request: TranscribeRequest,
  input: { settings: Settings; key: ResolvedAiKey; format: AudioFormat; seconds: number | null },
): Promise<TranscriptionResult> {
  const { settings, key, format, seconds } = input;
  const engine = dependencies.transcriberFor(key.apiKey);
  const model = settings['ai.transcriptionModel'];
  const billing = engine.provider === 'mock' ? null : billingOf(key.connection);
  const startedAt = dependencies.now?.() ?? new Date();
  try {
    const heard = await engine.transcribe({
      audio: request.audio,
      format,
      model,
      routing: transcriptionRouting(settings),
      timeoutMs: TRANSCRIPTION_MODEL_TIMEOUT_MS,
      correlationId: request.correlationId,
    });
    const measured = heard.seconds ?? seconds;
    const aiRunId = await recordCall(dependencies, {
      request,
      model,
      provider: engine.provider,
      usage: heard.usage,
      billing,
      status: 'COMPLETED',
      errorCode: null,
      seconds: measured,
      startedAt,
      finishedAt: dependencies.now?.() ?? new Date(),
    });
    if (heard.text.length === 0) {
      return refuse(dependencies, request, 'empty', { format, durationSeconds: measured, aiRunId });
    }
    await settleTranscription(dependencies.prisma, request.transcriptionId, {
      status: 'COMPLETED',
      errorCode: null,
      format,
      durationSeconds: measured,
      aiRunId,
      finishedAt: dependencies.now?.() ?? new Date(),
    });
    dependencies.logger.info('Voice message transcribed', {
      transcriptionId: request.transcriptionId,
      seconds: measured,
      characters: heard.text.length,
    });
    return { outcome: 'ready', text: heard.text };
  } catch (error: unknown) {
    const timedOut = error instanceof AiTranscriptionTimeoutError;
    const code: TranscriptionErrorCode = timedOut ? 'timed_out' : 'provider_failed';
    dependencies.logger.warn('Speech to text failed', {
      transcriptionId: request.transcriptionId,
      code,
      reason: error instanceof Error ? error.message : String(error),
    });
    const aiRunId = await recordCall(dependencies, {
      request,
      model,
      provider: engine.provider,
      usage: null,
      billing,
      status: timedOut ? 'TIMED_OUT' : 'FAILED',
      errorCode: timedOut ? 'ai_timeout' : 'ai_provider_unavailable',
      seconds,
      startedAt,
      finishedAt: dependencies.now?.() ?? new Date(),
    });
    return refuse(dependencies, request, code, { format, durationSeconds: seconds, aiRunId });
  }
}
