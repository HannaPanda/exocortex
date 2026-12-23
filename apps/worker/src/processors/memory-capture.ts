import {
  type AiProvider,
  type DecisionProvider,
  distillAnswerMissing,
  MAX_DISTILL_NOTE_TOKENS,
  MAX_DISTILL_TRANSCRIPT_CHARS,
  MEMORY_DISTILL_PROMPT,
  parseMemoryNote,
  renderDistillContext,
  transcriptTail,
} from '@exocortex/ai';
import {
  type AiUsage,
  type MemoryCaptureJobResult,
  memoryRememberResponseSchema,
  type QUEUE_NAMES,
  type Settings,
} from '@exocortex/contracts';
import { type DecisionRecorder, type OpsRecorder } from '@exocortex/database';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';
import { type JobContext } from '@exocortex/queue';

import { needsOwnKey } from '../ai-key';
import { startMemoryGateShadow } from '../memory-gate';
import { type WorkspaceDecisions } from '../workspace-decisions';

/** The distiller gets its own timeout: nobody is waiting, but nothing may hang forever. */
const DISTILL_TIMEOUT_MS = 120_000;

export interface MemoryCaptureDependencies {
  provider: AiProvider;
  /**
   * The same provider resolved for the memory area's workspace (issue #406,
   * stage 4), so its list of allowed providers is asked; the deployment still
   * pays. Falls back to `provider` where absent (tests).
   */
  providerFor?: (workspaceId: string) => AiProvider;
  /**
   * Counts a job that could not finish (issue #385): the admins' daily
   * summary names how many. Absent in tests that do not care.
   */
  ops?: Pick<OpsRecorder, 'memoryJobFailed'>;
  /**
   * An API client acting as the given user. `null` when the deployment has no
   * service-token secret, which is the same seam that disables the tool loop.
   */
  apiClientFor: ((userId: string) => ExocortexApiClient) | null;
  settings: (workspaceId?: string) => Promise<Settings>;
  /**
   * Fallback model when no setting names one, usually `OPENROUTER_DEFAULT_MODEL`.
   * `null` leaves the choice to the provider, which has a default of its own.
   */
  defaultModel: string | null;
  /**
   * The decision engine for the gate's shadow (issue #108, ADR-127), paid like
   * the distiller. Absent in tests that do not care, which is the same as the
   * setting being off.
   */
  decisionsIn?: WorkspaceDecisions | null;
  recordDecision?: DecisionRecorder;
}

/**
 * Turns one finished working session into one memory note (issue #34, AP1).
 *
 * The raw transcript exists only here, in the job payload, for as long as the
 * job runs. What gets written is the model's summary, through
 * `POST /api/memory/remember` with a service token minted for the capturing
 * user, so an automatically written memory passes exactly the permission checks
 * a hand-typed page does (ADR-014).
 *
 * Every ending is returned as an outcome and kept as the job's return value,
 * which is what `GET /api/memory/capture/:jobId` reads (issue #188): the
 * request that queued the job answered long before anything here was decided.
 *
 * Nothing here throws for a foreseeable outcome. The caller is a hook inside
 * somebody's editor that has long since exited; a failed capture is a memory
 * that was not written, not an incident, and a retry would only pay for the
 * same prompt twice.
 */
export function createMemoryCaptureProcessor(dependencies: MemoryCaptureDependencies) {
  return async ({
    payload,
    logger,
  }: JobContext<typeof QUEUE_NAMES.memoryCapture>): Promise<MemoryCaptureJobResult> => {
    const settings = await dependencies.settings(payload.workspaceId);

    if (!settings['ai.enabled'] || !settings['memory.enabled']) {
      logger.info('Memory capture skipped: the feature is switched off', {
        project: payload.projectKey,
      });
      return { outcome: 'feature_disabled', documentId: null };
    }
    if (dependencies.apiClientFor === null) {
      logger.warn('Memory capture is unavailable: SERVICE_TOKEN_SECRET is not configured');
      return { outcome: 'service_token_missing', documentId: null };
    }

    const model =
      settings['memory.captureModelSlug'] ??
      settings['ai.compactionModelSlug'] ??
      settings['ai.defaultModelSlug'] ??
      dependencies.defaultModel ??
      undefined;

    // A capture that gave up is counted for the admins' evening summary (issue #385).
    const failed = (outcome: 'distill_failed' | 'write_failed'): MemoryCaptureJobResult => {
      dependencies.ops?.memoryJobFailed({ model: model ?? null });
      return { outcome, documentId: null };
    };

    const transcript = transcriptTail(payload.transcript, MAX_DISTILL_TRANSCRIPT_CHARS);
    const context = renderDistillContext({
      projectKey: payload.projectKey,
      client: payload.client,
      hint: payload.hint,
    });

    // Asked beside the distillation, recorded after it, acted on never
    // (issue #108): the capture below runs exactly as it did without it.
    const gate =
      dependencies.recordDecision === undefined
        ? null
        : startMemoryGateShadow({
            enabled: gateShadowOn(settings),
            decisions: await gateDecisions(dependencies, settings, payload.workspaceId),
            transcript,
            transcriptChars: payload.transcript.length,
            workspaceId: payload.workspaceId,
            correlationId: payload.correlationId,
            record: dependencies.recordDecision,
            logger,
          });
    const { result, usage } = await distilAndWrite({
      dependencies,
      apiClientFor: dependencies.apiClientFor,
      payload,
      logger,
      model,
      prompt: `${context}\n\n---\n\n${transcript}`,
      failed,
    });
    await gate?.finish(result, usage);
    return result;
  };
}

/** Not where the memory area does not allow OpenRouter (issue #406, stage 4). */
function gateShadowOn(settings: Settings): boolean {
  return (
    settings['ai.decisionsEnabled'] &&
    settings['memory.captureGateShadow'] &&
    settings['ai.providerOpenrouterAllowed']
  );
}

/** Who answers the gate's shadow for this memory area; nobody is asked while it is off. */
async function gateDecisions(
  dependencies: MemoryCaptureDependencies,
  settings: Settings,
  workspaceId: string,
): Promise<DecisionProvider | null> {
  if (!gateShadowOn(settings)) return null;
  return (await dependencies.decisionsIn?.(workspaceId)) ?? null;
}

interface DistilContext {
  dependencies: MemoryCaptureDependencies;
  apiClientFor: (userId: string) => ExocortexApiClient;
  payload: JobContext<typeof QUEUE_NAMES.memoryCapture>['payload'];
  logger: JobContext<typeof QUEUE_NAMES.memoryCapture>['logger'];
  model: string | undefined;
  /** The context block and the transcript tail, as the distiller reads them. */
  prompt: string;
  failed: (outcome: 'distill_failed' | 'write_failed') => MemoryCaptureJobResult;
}

/**
 * The distillation and the write, as they were before the gate's shadow
 * (issue #108): one model call, one page. Returns the outcome together with
 * what the call used, so the shadow can say what a skipped call would have
 * saved.
 */
async function distilAndWrite(
  context: DistilContext,
): Promise<{ result: MemoryCaptureJobResult; usage: AiUsage | null }> {
  const { dependencies, apiClientFor, payload, logger, model, failed } = context;
  let usage: AiUsage | null = null;
  const settle = (result: MemoryCaptureJobResult) => ({ result, usage });
  let answer: string;
  try {
    const result = await providerForWorkspace(dependencies, payload.workspaceId).generate({
      messages: [
        { role: 'system', content: MEMORY_DISTILL_PROMPT },
        { role: 'user', content: context.prompt },
      ],
      model,
      maxOutputTokens: MAX_DISTILL_NOTE_TOKENS,
      temperature: 0.2,
      correlationId: payload.correlationId,
      timeoutMs: DISTILL_TIMEOUT_MS,
    });
    answer = result.text;
    usage = result.usage;
    if (distillAnswerMissing(answer)) {
      logger.warn('Memory capture got no text from the model', {
        project: payload.projectKey,
        model,
        finishReason: result.finishReason,
        transcriptChars: payload.transcript.length,
      });
      return settle(failed('distill_failed'));
    }
  } catch (error) {
    // Nothing failed: this memory area has nobody to pay (issue #418).
    if (needsOwnKey(error)) return settle({ outcome: 'own_key_required', documentId: null });
    logger.warn('Memory capture failed to distil the session', {
      project: payload.projectKey,
      model,
      reason: error instanceof Error ? error.message : String(error),
    });
    return settle(failed('distill_failed'));
  }

  const note = parseMemoryNote(answer);
  if (note === null) {
    logger.info('Memory capture found nothing worth remembering', {
      project: payload.projectKey,
      client: payload.client,
    });
    return settle({ outcome: 'nothing_to_remember', documentId: null });
  }

  try {
    const written = await apiClientFor(payload.userId).request({
      method: 'POST',
      path: '/api/memory/remember',
      body: {
        project: payload.projectKey,
        title: note.title,
        text: note.body,
        client: payload.client,
        // One page per session, not one per day: a session is the unit a
        // person recognises again, and its bullet points only make sense
        // together.
        appendToday: false,
        // Dates the note by the session, not by the moment it was distilled.
        // They are the same thing for a live hook and days apart for a
        // transcript replayed after the fact.
        ...(payload.endedAt === null ? {} : { occurredAt: payload.endedAt }),
      },
      responseSchema: memoryRememberResponseSchema,
    });

    logger.info('Session captured as a memory', {
      project: payload.projectKey,
      client: payload.client,
      documentId: written.documentId,
      model,
      transcriptChars: payload.transcript.length,
      noteChars: note.body.length,
    });
    return settle({ outcome: 'written', documentId: written.documentId });
  } catch (error) {
    logger.warn('Memory capture could not write the note', {
      project: payload.projectKey,
      reason: error instanceof Error ? error.message : String(error),
    });
    return settle(failed('write_failed'));
  }
}

/** The provider resolved for the memory area's workspace, so its list of allowed providers is asked (issue #406). */
function providerForWorkspace(
  dependencies: { provider: AiProvider; providerFor?: (workspaceId: string) => AiProvider },
  workspaceId: string,
): AiProvider {
  return dependencies.providerFor?.(workspaceId) ?? dependencies.provider;
}
