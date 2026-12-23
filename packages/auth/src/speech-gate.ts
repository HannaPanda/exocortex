import {
  INFERENCE_POLICIES,
  type Settings,
  SPEECH_DEFAULT_VOICE,
  SPEECH_PROVIDER,
  type SpeechBlock,
  type SpeechConsent,
  speechConsentCovers,
  speechModelOf,
  type SpeechTerms,
} from '@exocortex/contracts';
import { type PrismaClient, type SpeechProfile } from '@exocortex/database';

import {
  readAiConnectionSecret,
  resolveStoredAiConnection,
  type StoredAiConnection,
} from './ai-connections';

/**
 * Whether one person's answer may be read out now, and on whose account
 * (issue #436, ADR-143). Asked by the API for the browser and the app and by
 * the worker for Telegram, immediately before each call, so a consent
 * withdrawn, a key removed or a switch turned off stops the next piece.
 *
 * In this order, the first that fails is the answer: the deployment allows it;
 * a key may pay (the person's own, then the server's); the person consented to
 * the provider, the model and that account.
 */
export interface SpeechGate {
  allowed: boolean;
  terms: SpeechTerms | null;
  consent: SpeechConsent | null;
  consentCurrent: boolean;
  blockedBy: SpeechBlock | null;
  profile: SpeechProfile | null;
  voice: { id: string; name: string };
  /** The connection that pays; set exactly when `terms` is. */
  connection: StoredAiConnection | null;
}

function consentOf(profile: SpeechProfile | null): SpeechConsent | null {
  if (
    profile === null ||
    profile.consentProvider === null ||
    profile.consentModel === null ||
    profile.consentAccount === null ||
    profile.consentAt === null ||
    profile.consentAccount === 'WORKSPACE'
  ) {
    return null;
  }
  return {
    provider: profile.consentProvider,
    model: profile.consentModel,
    account: profile.consentAccount,
    grantedAt: profile.consentAt.toISOString(),
  };
}

function blockOf(code: string): SpeechBlock {
  if (code === 'no_connection') return 'unavailable';
  if (code === 'deployment_key_not_allowed') return 'own_key_required';
  return code.startsWith('provider_not_allowed') ? 'provider_not_allowed' : 'connection_refused';
}

export async function loadSpeechGate(
  prisma: PrismaClient,
  input: { userId: string; workspaceId: string | null; settings: Settings },
): Promise<SpeechGate> {
  const { settings, userId } = input;
  const allowed = settings['ai.enabled'] && settings['ai.speechAllowed'];
  const [profile, { resolution, connection }] = await Promise.all([
    prisma.speechProfile.findUnique({ where: { userId } }),
    resolveStoredAiConnection(
      prisma,
      {
        principal: { kind: 'user', userId },
        workspaceId: input.workspaceId,
        purpose: 'speech',
        provider: SPEECH_PROVIDER,
      },
      INFERENCE_POLICIES.speech,
    ),
  ]);
  const consent = consentOf(profile);
  const terms: SpeechTerms | null =
    resolution.ok && resolution.scope !== 'WORKSPACE'
      ? { provider: SPEECH_PROVIDER, model: speechModelOf(settings), account: resolution.scope }
      : null;
  const consentCurrent = terms !== null && speechConsentCovers(consent, terms);

  let blockedBy: SpeechBlock | null = null;
  if (!allowed) blockedBy = 'disabled';
  else if (terms === null) blockedBy = resolution.ok ? 'unavailable' : blockOf(resolution.code);
  else if (!consentCurrent) blockedBy = 'consent_required';

  return {
    allowed,
    terms,
    consent,
    consentCurrent,
    blockedBy,
    profile,
    voice:
      profile?.voiceId === null || profile?.voiceId === undefined
        ? SPEECH_DEFAULT_VOICE
        : { id: profile.voiceId, name: profile.voiceName ?? profile.voiceId },
    connection: terms === null ? null : connection,
  };
}

/** The key that pays, for the one call that is made next. Throws like every unreadable secret. */
export function readSpeechKey(
  connection: StoredAiConnection,
  encryptionKey: Buffer | null,
): string {
  return readAiConnectionSecret({ connection, encryptionKey, environment: {} });
}

/**
 * One call as the usage report sees it: who asked, who paid and how many
 * characters, never the text. The provider names no price, so none is kept.
 */
export async function recordSpeechRun(
  prisma: PrismaClient,
  record: {
    userId: string;
    workspaceId: string;
    provider: string;
    model: string;
    characters: number;
    connection: Pick<StoredAiConnection, 'id' | 'scope'>;
    status: 'COMPLETED' | 'FAILED';
    errorCode: string | null;
    startedAt: Date;
    correlationId: string;
  },
): Promise<void> {
  const finishedAt = new Date();
  await prisma.aiRun.create({
    data: {
      kind: 'SPEECH',
      workspaceId: record.workspaceId,
      createdById: record.userId,
      status: record.status,
      provider: record.provider,
      model: record.model,
      messages: [{ role: 'user', content: 'Vorlesen' }],
      characters: record.characters,
      connectionId: record.connection.id,
      billingScope: record.connection.scope,
      routingReason: 'policy',
      errorCode: record.errorCode,
      durationMs: finishedAt.getTime() - record.startedAt.getTime(),
      createdAt: record.startedAt,
      startedAt: record.startedAt,
      finishedAt,
      correlationId: record.correlationId,
    },
  });
  if (record.status === 'COMPLETED') {
    await prisma.aiProviderConnection.updateMany({
      where: { id: record.connection.id },
      data: { lastUsedAt: finishedAt },
    });
  }
}
