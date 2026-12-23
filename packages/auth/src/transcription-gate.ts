import {
  consentCovers,
  type Settings,
  type TranscriptionConsent,
  type TranscriptionErrorCode,
  transcriptionInferencePolicy,
  type TranscriptionPayer,
  type TranscriptionTerms,
  transcriptionTermsOf,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { resolveStoredAiConnection } from './ai-connections';

/**
 * Whether one person's voice message in one workspace may be transcribed
 * now (issue #211, ADR-136), asked by the API before it stores any audio and
 * by the worker again before it fetches or sends any.
 *
 * Three things, in this order, and the first that fails is the answer:
 *
 * 1. the deployment takes voice messages (`ai.enabled` and
 *    `ai.transcriptionAllowed`; off means off for everybody);
 * 2. the person's consent covers the terms in force (provider, model,
 *    retention), so nothing goes anywhere they did not agree to;
 * 3. a connection may pay: the person's own, or where the workspace switched
 *    voice messages on (`ai.transcriptionEnabled`) the workspace's and then
 *    the deployment's. Decided by the one resolver without reading a secret.
 *
 * Reads no audio and no key; the caller hands in the workspace's settings.
 */

export interface TranscriptionGate {
  allowed: boolean;
  terms: TranscriptionTerms;
  consent: TranscriptionConsent | null;
  consentCurrent: boolean;
  workspaceEnabled: boolean;
  payer: TranscriptionPayer;
  /** The first reason a voice message would not be transcribed now, or null when it would. */
  blockedBy: TranscriptionErrorCode | null;
}

/** The resolver's refusal, in the words a voice message is refused with. */
export function transcriptionRefusalOf(code: string): TranscriptionErrorCode {
  if (code === 'deployment_key_not_allowed') return 'own_key_required';
  return code === 'no_connection' || code === 'principal_required' || code === 'workspace_required'
    ? 'unavailable'
    : 'connection_refused';
}

/** The stored consent of one person, as the wire names it. */
export async function loadTranscriptionConsent(
  prisma: PrismaClient,
  userId: string,
): Promise<TranscriptionConsent | null> {
  const row = await prisma.transcriptionConsent.findUnique({ where: { userId } });
  return row === null
    ? null
    : {
        provider: row.provider,
        model: row.model,
        noRetention: row.noRetention,
        grantedAt: row.grantedAt.toISOString(),
      };
}

export async function loadTranscriptionGate(
  prisma: PrismaClient,
  input: { userId: string; workspaceId: string; settings: Settings },
): Promise<TranscriptionGate> {
  const { settings } = input;
  const terms = transcriptionTermsOf(settings);
  const allowed = settings['ai.enabled'] && settings['ai.transcriptionAllowed'];
  const workspaceEnabled = settings['ai.transcriptionEnabled'];
  const consent = await loadTranscriptionConsent(prisma, input.userId);
  const consentCurrent = consentCovers(consent, terms);

  const { resolution } = await resolveStoredAiConnection(
    prisma,
    {
      principal: { kind: 'user', userId: input.userId },
      workspaceId: input.workspaceId,
      purpose: 'transcription',
      provider: terms.provider,
    },
    transcriptionInferencePolicy(workspaceEnabled),
  );
  const payer: TranscriptionPayer = resolution.ok
    ? { scope: resolution.scope, refusal: null }
    : { scope: null, refusal: resolution.code };

  let blockedBy: TranscriptionErrorCode | null = null;
  if (!allowed) blockedBy = 'disabled';
  else if (!consentCurrent) blockedBy = 'consent_required';
  else if (!resolution.ok) blockedBy = transcriptionRefusalOf(resolution.code);

  return { allowed, terms, consent, consentCurrent, workspaceEnabled, payer, blockedBy };
}
