import { speakWithVoice, type SpeechEngine, SpeechEngineError } from '@exocortex/ai';
import {
  AiConnectionSecretUnreadableError,
  loadSpeechGate,
  readSpeechKey,
  recordSpeechRun,
} from '@exocortex/auth';
import {
  type Settings,
  speakableText,
  SPEECH_DEFAULT_VOICE,
  SPEECH_PART_MAX_CHARS,
  SPEECH_TELEGRAM_MAX_CHARS,
  splitSpeech,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { channelTranslator, localeOf } from './replies';
import { type TelegramClient } from './telegram-api';

/**
 * A run's answer as a voice message on Telegram (issue #436, ADR-143), after
 * the words have arrived.
 *
 * It is an addition and never holds the answer up: whatever fails, the text
 * is out, so nothing here is tried twice. A second try would also be paid
 * twice. The gate is asked now, not when the answer was queued, and the sound
 * exists only in this process until Telegram has it.
 */

/** Making the sound may take this long; other deliveries wait behind it. */
const MAKE_TIMEOUT_MS = 60_000;

export interface VoiceAnswerDependencies {
  readSettings: (workspaceId: string) => Promise<Settings>;
  engineFor: (apiKey: string) => SpeechEngine;
  encryptionKey: Buffer | null;
}

/** Whether this person's answer to this run is also a voice message. */
export async function wantsVoiceAnswer(
  prisma: PrismaClient,
  input: { userId: string; runId: string },
): Promise<boolean> {
  const profile = await prisma.speechProfile.findUnique({
    where: { userId: input.userId },
    select: { telegram: true, consentAt: true },
  });
  // Without a consent there is nothing to say; the gate checks what it covers.
  if (profile === null || profile.consentAt === null || profile.telegram === 'OFF') return false;
  if (profile.telegram === 'ALWAYS') return true;
  const spoken = await prisma.channelInboundUpdate.findFirst({
    where: { runId: input.runId, userId: input.userId, kind: 'voice' },
    select: { id: true },
  });
  return spoken !== null;
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return chunks;
    chunks.push(value);
  }
}

/** The pieces that fit the limit, and a word that the rest is in the text when some do not. */
async function spokenParts(
  prisma: PrismaClient,
  userId: string,
  parts: readonly string[],
): Promise<string[]> {
  const spoken: string[] = [];
  let length = 0;
  for (const part of parts) {
    if (length + part.length > SPEECH_TELEGRAM_MAX_CHARS) break;
    spoken.push(part);
    length += part.length;
  }
  if (spoken.length < parts.length) {
    const t = channelTranslator(await localeOf(prisma, userId));
    spoken.push(t('telegram.voiceRest'));
  }
  return spoken;
}

/** MP3 frames stand on their own, so the pieces are one sound in a row. */
async function makeSound(
  engine: SpeechEngine,
  parts: readonly string[],
  voice: { voiceId: string; model: string },
): Promise<{ chunks: Uint8Array[]; characters: number; failure: string | null }> {
  const signal = AbortSignal.timeout(MAKE_TIMEOUT_MS);
  const chunks: Uint8Array[] = [];
  let characters = 0;
  try {
    for (const text of parts) {
      const sound = await speakWithVoice(
        engine,
        { text, ...voice, signal },
        SPEECH_DEFAULT_VOICE.id,
      );
      // A refused call spoke nothing and costs nothing; one that broke off did.
      characters += text.length;
      chunks.push(...(await collect(sound)));
    }
  } catch (error: unknown) {
    const failure = error instanceof SpeechEngineError ? error.failure : 'broken_off';
    return { chunks, characters, failure };
  }
  return { chunks, characters, failure: null };
}

/** Reads the answer out and sends it. Answers null when it went, otherwise why not. */
export async function sendVoiceAnswer(
  dependencies: { prisma: PrismaClient; logger: Logger } & VoiceAnswerDependencies,
  telegram: TelegramClient,
  input: { chatId: string; runId: string; userId: string; correlationId: string },
): Promise<string | null> {
  const { prisma, logger } = dependencies;
  const run = await prisma.aiRun.findUnique({
    where: { id: input.runId },
    select: { createdById: true, workspaceId: true, status: true, resultText: true },
  });
  if (run === null || run.createdById !== input.userId || run.status !== 'COMPLETED') {
    return 'run_unreadable';
  }
  const parts = splitSpeech(
    speakableText(run.resultText ?? ''),
    SPEECH_PART_MAX_CHARS,
    SPEECH_PART_MAX_CHARS,
  );
  if (parts.length === 0) return 'empty';
  const gate = await loadSpeechGate(prisma, {
    userId: input.userId,
    workspaceId: run.workspaceId,
    settings: await dependencies.readSettings(run.workspaceId),
  });
  if (gate.blockedBy !== null || gate.connection === null || gate.terms === null) {
    return gate.blockedBy ?? 'unavailable';
  }
  let engine: SpeechEngine;
  try {
    engine = dependencies.engineFor(readSpeechKey(gate.connection, dependencies.encryptionKey));
  } catch (error: unknown) {
    if (error instanceof AiConnectionSecretUnreadableError) return 'key_unreadable';
    throw error;
  }

  const spoken = await spokenParts(prisma, input.userId, parts);
  const startedAt = new Date();
  const { chunks, characters, failure } = await makeSound(engine, spoken, {
    voiceId: gate.voice.id,
    model: gate.terms.model,
  });
  await recordSpeechRun(prisma, {
    userId: input.userId,
    workspaceId: run.workspaceId,
    provider: engine.provider,
    model: gate.terms.model,
    characters,
    connection: gate.connection,
    status: failure === null ? 'COMPLETED' : 'FAILED',
    errorCode: failure === null ? null : 'ai_provider_unavailable',
    startedAt,
    correlationId: input.correlationId,
  }).catch((error: unknown) => {
    logger.error('Could not record the usage of a voice answer', error, { runId: input.runId });
  });
  if (failure !== null) return failure;

  const result = await telegram.sendFile({
    chatId: input.chatId,
    as: 'voice',
    bytes: Buffer.concat(chunks),
    filename: 'antwort.mp3',
    mimeType: 'audio/mpeg',
  });
  return result.ok ? null : result.reason;
}
