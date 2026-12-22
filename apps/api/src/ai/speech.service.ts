import { Readable } from 'node:stream';
import { type ReadableStream as NodeReadableStream } from 'node:stream/web';

import { Inject, Injectable } from '@nestjs/common';

import {
  createSpeechEngine,
  speakWithVoice,
  type SpeechEngine,
  SpeechEngineError,
} from '@exocortex/ai';
import {
  AiConnectionSecretUnreadableError,
  assertPolicy,
  canReadWorkspace,
  credentialHint,
  encryptCredential,
  loadSpeechGate,
  parseCredentialKey,
  readSpeechKey,
  recordSpeechRun,
  type SpeechGate,
  WorkspaceAccessService,
} from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  aiConnectionSecretPurpose,
  speakableText,
  SPEECH_DEFAULT_VOICE,
  SPEECH_FIRST_PART_CHARS,
  SPEECH_PART_MAX_CHARS,
  SPEECH_PROVIDER,
  SPEECH_TEXT_MAX_CHARS,
  speechConsentCovers,
  type SpeechRequest,
  type SpeechServerKey,
  type SpeechStatus,
  type SpeechTelegram,
  type SpeechTerms,
  type SpeechVoicesResponse,
  splitSpeech,
  type UpdateSpeechRequest,
} from '@exocortex/contracts';
import { type Prisma, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { type ExocortexCredential } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { API_ENV, LOGGER } from '../common/logger.provider';
import { PRISMA } from '../platform/platform-tokens';
import { SettingsService } from '../platform/settings.service';

import { requireRunReader, RUN_ACCESS_SELECT } from './run-access';

/** The engine for one key: ElevenLabs in production, a double in tests. */
export const SPEECH_ENGINE_FACTORY = Symbol('EXOCORTEX_SPEECH_ENGINE_FACTORY');
export type SpeechEngineFactory = (input: { providerId: string; apiKey: string }) => SpeechEngine;
export const createDefaultSpeechEngine: SpeechEngineFactory = createSpeechEngine;

/** One piece of sound, handed on while it is made. */
export interface SpokenPart {
  audio: Readable;
  part: number;
  parts: number;
}

const TELEGRAM_FROM = { OFF: 'off', ON_VOICE: 'on_voice', ALWAYS: 'always' } as const;
const TELEGRAM_TO: Record<SpeechTelegram, keyof typeof TELEGRAM_FROM> = {
  off: 'OFF',
  on_voice: 'ON_VOICE',
  always: 'ALWAYS',
};

/**
 * Reading answers out for the browser and the app (issue #436, ADR-143).
 *
 * The one place in the API that opens a connection to a model provider for
 * more than a key check: the sound has to start before it is finished, and a
 * job queue hands over results, not streams. The key is read immediately
 * before the call it pays for and kept nowhere; neither the text nor the
 * sound is stored or logged. What remains is one `ai_run` of kind SPEECH with
 * a number of characters.
 *
 * Consent is the person's at the browser. A run of the built-in AI is refused:
 * nobody listens to one, and it would spend the characters unheard.
 */
@Injectable()
export class SpeechService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly access: WorkspaceAccessService,
    private readonly settings: SettingsService,
    @Inject(SPEECH_ENGINE_FACTORY) private readonly engineFor: SpeechEngineFactory,
  ) {}

  private encryptionKey(): Buffer | null {
    try {
      return parseCredentialKey(this.env.CREDENTIAL_ENCRYPTION_KEY);
    } catch {
      return null;
    }
  }

  private async gate(userId: string, workspaceId: string | null): Promise<SpeechGate> {
    if (workspaceId !== null) {
      assertPolicy(canReadWorkspace(await this.access.findRole(workspaceId, userId)));
    }
    const settings =
      workspaceId === null
        ? await this.settings.get()
        : await this.settings.getForWorkspace(workspaceId);
    return loadSpeechGate(this.prisma, { userId, workspaceId, settings });
  }

  async status(userId: string, workspaceId: string | null): Promise<SpeechStatus> {
    const gate = await this.gate(userId, workspaceId);
    return {
      allowed: gate.allowed,
      terms: gate.terms,
      consent: gate.consent,
      consentCurrent: gate.consentCurrent,
      blockedBy: gate.blockedBy,
      voice: (gate.profile?.voiceId ?? null) === null ? null : gate.voice,
      defaultVoice: SPEECH_DEFAULT_VOICE,
      telegram: TELEGRAM_FROM[gate.profile?.telegram ?? 'ON_VOICE'],
      limits: { textMaxChars: SPEECH_TEXT_MAX_CHARS, partMaxChars: SPEECH_PART_MAX_CHARS },
    };
  }

  // -------------------------------------------------------------------------
  // Consent and choices
  // -------------------------------------------------------------------------

  private refuseToken(credential: ExocortexCredential | undefined): void {
    if (credential !== 'session') {
      throw new AppError(
        'speech_consent_browser_only',
        'Consent to reading out is given and withdrawn by the person, signed in at the browser',
      );
    }
  }

  async grantConsent(input: {
    userId: string;
    credential: ExocortexCredential | undefined;
    terms: SpeechTerms;
  }): Promise<SpeechStatus> {
    this.refuseToken(input.credential);
    const { terms } = await this.gate(input.userId, null);
    // The person consents to what they read, never to what replaced it since.
    if (terms === null || !speechConsentCovers(input.terms, terms)) {
      throw new AppError(
        'speech_terms_changed',
        'The terms of reading out changed; read them again',
        {
          terms,
        },
      );
    }
    await this.upsertProfile(input.userId, {
      consentProvider: terms.provider,
      consentModel: terms.model,
      consentAccount: input.terms.account,
      consentAt: new Date(),
    });
    return this.status(input.userId, null);
  }

  async revokeConsent(input: {
    userId: string;
    credential: ExocortexCredential | undefined;
  }): Promise<SpeechStatus> {
    this.refuseToken(input.credential);
    await this.prisma.speechProfile.updateMany({
      where: { userId: input.userId },
      data: { consentProvider: null, consentModel: null, consentAccount: null, consentAt: null },
    });
    return this.status(input.userId, null);
  }

  private async upsertProfile(
    userId: string,
    data: Omit<Prisma.SpeechProfileUncheckedCreateInput, 'userId'>,
  ): Promise<void> {
    await this.prisma.speechProfile.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
  }

  private refuseRun(credential: ExocortexCredential | undefined): void {
    if (credential === 'service_token') {
      throw new AppError('speech_from_run', "Reading out is a person's, not a run's");
    }
  }

  async update(
    userId: string,
    credential: ExocortexCredential | undefined,
    request: UpdateSpeechRequest,
  ): Promise<SpeechStatus> {
    this.refuseRun(credential);
    let voice: { voiceId: string | null; voiceName: string | null } | undefined;
    if (request.voiceId === null) voice = { voiceId: null, voiceName: null };
    else if (request.voiceId !== undefined) {
      const chosen = (await this.voices(userId)).voices.find(({ id }) => id === request.voiceId);
      if (chosen === undefined) {
        throw new AppError('speech_voice_not_found', 'The paying account has no such voice');
      }
      voice = { voiceId: chosen.id, voiceName: chosen.name };
    }
    await this.upsertProfile(userId, {
      ...voice,
      ...(request.telegram === undefined ? {} : { telegram: TELEGRAM_TO[request.telegram] }),
    });
    return this.status(userId, null);
  }

  // -------------------------------------------------------------------------
  // The engine
  // -------------------------------------------------------------------------

  private refuseBlocked(gate: SpeechGate): NonNullable<SpeechGate['connection']> {
    if (gate.blockedBy !== null || gate.connection === null) {
      throw new AppError('speech_blocked', 'Nothing can be read out now', {
        blockedBy: gate.blockedBy ?? 'unavailable',
      });
    }
    return gate.connection;
  }

  private engine(connection: NonNullable<SpeechGate['connection']>): SpeechEngine {
    let apiKey: string;
    try {
      apiKey = readSpeechKey(connection, this.encryptionKey());
    } catch (error: unknown) {
      if (!(error instanceof AiConnectionSecretUnreadableError)) throw error;
      throw new AppError(
        'credential_storage_unavailable',
        'The stored key cannot be read on this deployment; enter it again',
      );
    }
    return this.engineFor({ providerId: this.env.AI_PROVIDER, apiKey });
  }

  private refusal(error: unknown): AppError {
    if (!(error instanceof SpeechEngineError)) throw error;
    // The status says enough; the provider's words may quote the text.
    this.logger.warn('Text to speech refused', { failure: error.failure, status: error.status });
    switch (error.failure) {
      case 'voice_not_found':
        return new AppError('speech_voice_not_found', 'The paying account has no such voice');
      case 'key_refused':
      case 'quota':
        return new AppError('speech_key_refused', 'The paying account refused the call', {
          reason: error.failure,
        });
      case 'rate_limited':
      case 'failed':
      case 'timed_out':
        return new AppError('speech_provider_failed', 'Text to speech did not answer', {
          reason: error.failure,
        });
    }
  }

  /** The voices of the account that pays. No text goes anywhere, so it needs no consent. */
  async voices(userId: string): Promise<SpeechVoicesResponse> {
    const gate = await this.gate(userId, null);
    if (gate.blockedBy === 'consent_required') gate.blockedBy = null;
    const connection = this.refuseBlocked(gate);
    try {
      return { voices: await this.engine(connection).voices() };
    } catch (error: unknown) {
      if (error instanceof AppError) throw error;
      throw this.refusal(error);
    }
  }

  /** What is read out, cut into its pieces, and the workspace it belongs to. */
  private async subject(
    userId: string,
    request: SpeechRequest,
  ): Promise<{ workspaceId: string; parts: string[]; part: number }> {
    if ('text' in request) {
      const parts = splitSpeech(
        speakableText(request.text),
        SPEECH_TEXT_MAX_CHARS,
        SPEECH_TEXT_MAX_CHARS,
      );
      return { workspaceId: request.workspaceId, parts, part: 0 };
    }
    // Whoever may read the answer may hear it, on their own consent: a chat's
    // run is its asker's alone, a work item's is its workspace's (ADR-108).
    const run = await requireRunReader(
      this.access,
      await this.prisma.aiRun.findUnique({
        where: { id: request.runId },
        select: { ...RUN_ACCESS_SELECT, status: true, resultText: true },
      }),
      userId,
    );
    if (run.status !== 'COMPLETED') throw AppError.notFound('Finished run');
    return {
      workspaceId: run.workspaceId,
      parts: splitSpeech(
        speakableText(run.resultText ?? ''),
        SPEECH_FIRST_PART_CHARS,
        SPEECH_PART_MAX_CHARS,
      ),
      part: request.part,
    };
  }

  async speak(input: {
    userId: string;
    credential: ExocortexCredential | undefined;
    request: SpeechRequest;
    correlationId: string;
  }): Promise<SpokenPart> {
    this.refuseRun(input.credential);
    const subject = await this.subject(input.userId, input.request);
    if (subject.parts.length === 0) {
      throw new AppError('speech_empty', 'The text holds nothing to read out');
    }
    const text = subject.parts[subject.part];
    if (text === undefined) throw AppError.notFound('Part of the answer');

    const gate = await this.gate(input.userId, subject.workspaceId);
    const connection = this.refuseBlocked(gate);
    const model = gate.terms?.model ?? '';
    const engine = this.engine(connection);
    const abort = new AbortController();
    const startedAt = new Date();
    const record = (failure: string | null): void => {
      void recordSpeechRun(this.prisma, {
        userId: input.userId,
        workspaceId: subject.workspaceId,
        provider: engine.provider,
        model,
        // A refused call spoke nothing and costs nothing.
        characters: failure === 'refused' ? 0 : text.length,
        connection,
        status: failure === null ? 'COMPLETED' : 'FAILED',
        errorCode: failure === null ? null : 'ai_provider_unavailable',
        startedAt,
        correlationId: input.correlationId,
      }).catch((error: unknown) => {
        this.logger.error('Could not record the usage of a reading', error, {
          workspaceId: subject.workspaceId,
        });
      });
    };

    let stream: ReadableStream<Uint8Array>;
    try {
      const { voiceId } = input.request;
      const call = { text, voiceId: voiceId ?? gate.voice.id, model, signal: abort.signal };
      // A voice named in the request is meant; only the stored choice gives way.
      stream = await (voiceId === undefined
        ? speakWithVoice(engine, call, SPEECH_DEFAULT_VOICE.id)
        : engine.speak(call));
    } catch (error: unknown) {
      record('refused');
      throw this.refusal(error);
    }
    const audio = Readable.fromWeb(stream as NodeReadableStream<Uint8Array>);
    let failure: string | null = null;
    audio.once('error', (error: unknown) => {
      failure = 'broken_off';
      this.logger.warn('Text to speech broke off', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
    });
    // Also when the listener stops half way: what was asked for is paid.
    audio.once('close', () => {
      abort.abort();
      record(failure);
    });
    return { audio, part: subject.part, parts: subject.parts.length };
  }

  // -------------------------------------------------------------------------
  // The server's key (admins)
  // -------------------------------------------------------------------------

  private async serverKeyRow() {
    return this.prisma.aiProviderConnection.findFirst({
      where: { scope: 'SYSTEM', provider: SPEECH_PROVIDER },
      select: { id: true, hint: true, updatedAt: true, lastUsedAt: true },
    });
  }

  async serverKey(): Promise<SpeechServerKey> {
    const row = await this.serverKeyRow();
    return {
      configured: row !== null,
      hint: row?.hint ?? '',
      updatedAt: row?.updatedAt.toISOString() ?? null,
      lastUsedAt: row?.lastUsedAt?.toISOString() ?? null,
      available: this.encryptionKey() !== null,
    };
  }

  /** Stores the key every member may be read to with; it goes in and never comes back. */
  async setServerKey(
    actorUserId: string,
    credential: ExocortexCredential | undefined,
    secret: string,
  ): Promise<SpeechServerKey> {
    this.refuseRun(credential);
    const key = this.encryptionKey();
    if (key === null) {
      throw new AppError(
        'credential_storage_unavailable',
        'This deployment has no usable CREDENTIAL_ENCRYPTION_KEY, so keys cannot be stored',
      );
    }
    const encrypted = encryptCredential({
      key,
      purpose: aiConnectionSecretPurpose({
        scope: 'SYSTEM',
        ownerUserId: null,
        workspaceId: null,
        provider: SPEECH_PROVIDER,
      }),
      plaintext: secret,
    });
    const columns = {
      secretCiphertext: encrypted.ciphertext,
      secretIv: encrypted.iv,
      secretAuthTag: encrypted.authTag,
      secretKeyVersion: encrypted.keyVersion,
      secretBinding: 'CONNECTION' as const,
      hint: credentialHint(secret),
      status: 'ACTIVE' as const,
      statusChangedAt: null,
      lastUsedAt: null,
      createdById: actorUserId,
    };
    const existing = await this.serverKeyRow();
    if (existing === null) {
      await this.prisma.aiProviderConnection.create({
        data: {
          scope: 'SYSTEM',
          provider: SPEECH_PROVIDER,
          label: 'ElevenLabs',
          purposes: ['speech'],
          ...columns,
        },
      });
    } else {
      await this.prisma.aiProviderConnection.update({ where: { id: existing.id }, data: columns });
    }
    this.logger.info('Server key for reading out stored', { actorUserId });
    return this.serverKey();
  }

  async removeServerKey(
    actorUserId: string,
    credential: ExocortexCredential | undefined,
  ): Promise<SpeechServerKey> {
    this.refuseRun(credential);
    await this.prisma.aiProviderConnection.deleteMany({
      where: { scope: 'SYSTEM', provider: SPEECH_PROVIDER },
    });
    this.logger.info('Server key for reading out removed', { actorUserId });
    return this.serverKey();
  }
}
