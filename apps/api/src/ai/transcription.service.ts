import { Inject, Injectable } from '@nestjs/common';

import {
  assertPolicy,
  canReadWorkspace,
  loadTranscriptionGate,
  WorkspaceAccessService,
} from '@exocortex/auth';
import {
  AUDIO_FORMAT_MIME_TYPES,
  type AudioFormat,
  consentCovers,
  effectiveAudioSeconds,
  type GrantTranscriptionConsentRequest,
  measureAudioSeconds,
  QUEUE_NAMES,
  sniffAudioFormat,
  type TranscribeResponse,
  type TranscriptionConsent,
  type TranscriptionErrorCode,
  transcriptionErrorCodeSchema,
  transcriptionLimitRefusal,
  TRANSCRIPTION_MAX_BYTES,
  TRANSCRIPTION_MAX_SECONDS,
  type TranscriptionRecord,
  transcriptionResultSchema,
  type TranscriptionStatusResponse,
  transcriptionTermsOf,
  TRANSCRIPTION_WAIT_MS,
} from '@exocortex/contracts';
import { type PrismaClient, type Transcription } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry, QueueWaitTimeoutError } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { type ExocortexCredential } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { LOGGER } from '../common/logger.provider';
import { OBJECT_STORAGE, PRISMA, QUEUES } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';

/**
 * Voice messages in the browser's chat (issue #211, ADR-136).
 *
 * The person records or attaches audio; this stores it as one object, queues
 * the worker that reads the person's or a shared key, waits for the text and
 * answers it, so the composer can put it in front of the person to read and
 * correct before anything is sent. The object is deleted by the worker after
 * the call, and by the minute sweep when nobody got that far.
 *
 * Consenting and withdrawing are the person's at the browser: a token cannot,
 * an agent's or a run's, because a voice leaving the host is not a decision
 * a credential makes on somebody's behalf. Transcribing is refused to a run
 * of the built-in AI, which has text and no microphone.
 */

/** How many of the person's voice messages the status lists. */
const RECENT_LIMIT = 10;

export function toTranscriptionRecord(row: Transcription): TranscriptionRecord {
  const code = transcriptionErrorCodeSchema.safeParse(row.errorCode);
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    source: row.source === 'TELEGRAM' ? 'telegram' : 'browser',
    status:
      row.status === 'COMPLETED' ? 'completed' : row.status === 'FAILED' ? 'failed' : 'pending',
    errorCode: code.success ? code.data : null,
    format: (row.format as AudioFormat | null) ?? null,
    byteSize: row.byteSize,
    durationSeconds: row.durationSeconds,
    audioStored: row.storageKey !== null,
    aiRunId: row.aiRunId,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

@Injectable()
export class TranscriptionService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly access: WorkspaceAccessService,
    private readonly settings: SettingsService,
  ) {}

  private async requireWorkspace(workspaceId: string, userId: string): Promise<void> {
    const role = await this.access.findRole(workspaceId, userId);
    assertPolicy(canReadWorkspace(role));
  }

  async status(
    userId: string,
    workspaceId: string | undefined,
  ): Promise<TranscriptionStatusResponse> {
    const deployment = await this.settings.get();
    const terms = transcriptionTermsOf(deployment);
    let workspace: TranscriptionStatusResponse['workspace'] = null;
    let consent: TranscriptionConsent | null = null;
    if (workspaceId !== undefined) {
      await this.requireWorkspace(workspaceId, userId);
      const gate = await loadTranscriptionGate(this.prisma, {
        userId,
        workspaceId,
        settings: await this.settings.getForWorkspace(workspaceId),
      });
      consent = gate.consent;
      workspace = {
        id: workspaceId,
        enabled: gate.workspaceEnabled,
        payer: gate.payer,
        ready: gate.blockedBy === null,
        blockedBy: gate.blockedBy,
      };
    } else {
      const row = await this.prisma.transcriptionConsent.findUnique({ where: { userId } });
      consent =
        row === null
          ? null
          : {
              provider: row.provider,
              model: row.model,
              noRetention: row.noRetention,
              grantedAt: row.grantedAt.toISOString(),
            };
    }
    const recent = await this.prisma.transcription.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: RECENT_LIMIT,
    });
    return {
      allowed: deployment['ai.enabled'] && deployment['ai.transcriptionAllowed'],
      terms,
      consent,
      consentCurrent: consentCovers(consent, terms),
      workspace,
      limits: { maxSeconds: TRANSCRIPTION_MAX_SECONDS, maxBytes: TRANSCRIPTION_MAX_BYTES },
      recent: recent.map(toTranscriptionRecord),
    };
  }

  private refuseToken(credential: ExocortexCredential | undefined): void {
    if (credential !== 'session') {
      throw new AppError(
        'transcription_consent_browser_only',
        'Consent to voice messages is given and withdrawn by the person, signed in at the browser',
      );
    }
  }

  async grantConsent(input: {
    userId: string;
    credential: ExocortexCredential | undefined;
    terms: GrantTranscriptionConsentRequest;
  }): Promise<TranscriptionStatusResponse> {
    this.refuseToken(input.credential);
    const current = transcriptionTermsOf(await this.settings.get());
    // The person consents to what they read; terms that moved in between are
    // read again, never covered by a consent to the old ones.
    if (!consentCovers(input.terms, current)) {
      throw new AppError(
        'transcription_terms_changed',
        'The provider, model or retention for voice messages changed; read them again',
        { terms: current },
      );
    }
    await this.prisma.transcriptionConsent.upsert({
      where: { userId: input.userId },
      create: { userId: input.userId, ...current },
      update: { ...current, grantedAt: new Date() },
    });
    this.logger.info('Consent to voice messages given', {
      userId: input.userId,
      model: current.model,
      noRetention: current.noRetention,
    });
    return this.status(input.userId, undefined);
  }

  async revokeConsent(input: {
    userId: string;
    credential: ExocortexCredential | undefined;
  }): Promise<TranscriptionStatusResponse> {
    this.refuseToken(input.credential);
    const { count } = await this.prisma.transcriptionConsent.deleteMany({
      where: { userId: input.userId },
    });
    if (count > 0)
      this.logger.info('Consent to voice messages withdrawn', { userId: input.userId });
    return this.status(input.userId, undefined);
  }

  async get(userId: string, id: string): Promise<TranscriptionRecord> {
    const row = await this.prisma.transcription.findUnique({ where: { id } });
    // Another person's voice message reads like one that does not exist.
    if (row === null || row.userId !== userId) throw AppError.notFound('Transcription');
    return toTranscriptionRecord(row);
  }

  private async fail(
    row: Transcription,
    code: TranscriptionErrorCode,
    extra: { format?: string | null; durationSeconds?: number | null } = {},
  ): Promise<TranscribeResponse> {
    const settled = await this.prisma.transcription.update({
      where: { id: row.id },
      data: { status: 'FAILED', errorCode: code, finishedAt: new Date(), ...extra },
    });
    return { outcome: 'failed', error: { code }, transcription: toTranscriptionRecord(settled) };
  }

  async transcribe(input: {
    userId: string;
    credential: ExocortexCredential | undefined;
    workspaceId: string;
    body: Buffer;
    declaredSeconds: number | null;
    correlationId: string;
  }): Promise<TranscribeResponse> {
    if (input.credential === 'service_token') {
      throw new AppError(
        'transcription_from_run',
        'A run of the built-in AI has text; voice messages are a person’s input',
      );
    }
    await this.requireWorkspace(input.workspaceId, input.userId);
    const gate = await loadTranscriptionGate(this.prisma, {
      userId: input.userId,
      workspaceId: input.workspaceId,
      settings: await this.settings.getForWorkspace(input.workspaceId),
    });
    const format = sniffAudioFormat(input.body);
    const seconds =
      format === null
        ? input.declaredSeconds
        : effectiveAudioSeconds(measureAudioSeconds(input.body, format), input.declaredSeconds);
    const row = await this.prisma.transcription.create({
      data: {
        userId: input.userId,
        workspaceId: input.workspaceId,
        source: 'BROWSER',
        byteSize: input.body.byteLength,
        durationSeconds: seconds,
        format,
      },
    });
    // Nothing is stored before every check holds: a refused voice message
    // never reaches the storage, let alone a provider.
    if (gate.blockedBy !== null) return this.fail(row, gate.blockedBy);
    if (format === null) return this.fail(row, 'unsupported_format');
    const limit = transcriptionLimitRefusal({ byteSize: input.body.byteLength, seconds });
    if (limit !== null) return this.fail(row, limit);

    const key = `transcriptions/${input.userId}/${row.id}`;
    await this.storage.putObject({
      key,
      body: input.body,
      contentType: AUDIO_FORMAT_MIME_TYPES[format],
    });
    await this.prisma.transcription.update({ where: { id: row.id }, data: { storageKey: key } });

    let raw: unknown;
    try {
      raw = await this.queues.enqueueAndWait(
        QUEUE_NAMES.transcription,
        { correlationId: input.correlationId, transcriptionId: row.id },
        { timeoutMs: TRANSCRIPTION_WAIT_MS },
      );
    } catch (error) {
      if (!(error instanceof QueueWaitTimeoutError)) throw error;
      this.logger.warn('Voice message timed out', { transcriptionId: row.id });
      const current = await this.prisma.transcription.findUniqueOrThrow({ where: { id: row.id } });
      return {
        outcome: 'failed',
        error: { code: 'timed_out' },
        transcription: toTranscriptionRecord(current),
      };
    }
    const result = transcriptionResultSchema.parse(raw);
    const settled = await this.prisma.transcription.findUniqueOrThrow({ where: { id: row.id } });
    const record = toTranscriptionRecord(settled);
    return result.outcome === 'ready'
      ? { outcome: 'ready', text: result.text, transcription: record }
      : { outcome: 'failed', error: { code: result.code }, transcription: record };
  }
}
