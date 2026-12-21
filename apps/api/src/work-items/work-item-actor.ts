import { type VerifiedSession } from '@exocortex/auth';
import { type WorkItemParticipantKind } from '@exocortex/contracts';

import { type ExocortexCredential } from '../auth/session.guard';
import { currentAgentSession, currentAiRunId } from '../common/correlation';

/**
 * Who is making a change to a work item, as far as the history is concerned.
 *
 * The account alone does not say it: Johanna's own token behind Claude Code is
 * her account, and so is the built-in AI acting for her. So the kind is read
 * from how the request arrived -- a service token is the worker's tool loop
 * (the assistant), a named agent session is an external agent (ADR-022), and
 * everything else is a person at the keyboard. None of this is used for a
 * permission; it is provenance, shown to whoever reads the history.
 */
export interface WorkItemActor {
  kind: WorkItemParticipantKind;
  userId: string;
  /** The agent client's own name for itself, unverified. */
  agentLabel: string | null;
  /**
   * The AI run making the change (issue #140), from the signed claim of its
   * service token. Unlike the rest this is trusted: it is what ties a
   * checkpoint to the run it pauses and the conversation it resumes in.
   */
  runId?: string;
}

/** `SessionGuard` gives a service token a session id of this shape. */
const SERVICE_SESSION_PREFIX = 'service:';

export function workItemActorOf(session: VerifiedSession): WorkItemActor {
  if (session.sessionId.startsWith(SERVICE_SESSION_PREFIX)) {
    const runId = currentAiRunId();
    return {
      kind: 'assistant',
      userId: session.userId,
      agentLabel: null,
      ...(runId === undefined ? {} : { runId }),
    };
  }
  const agent = currentAgentSession();
  if (agent !== undefined) {
    return { kind: 'agent', userId: session.userId, agentLabel: agent.clientLabel ?? null };
  }
  return { kind: 'human', userId: session.userId, agentLabel: null };
}

/**
 * How a decision reached the API (issue #425), for the two decisions that
 * are a person's in front of eXocortex itself: answering an approval
 * (ADR-068) and deciding a proposal (ADR-070, ADR-119). The kind above says
 * who the request claims to be; this says what the claim rests on.
 *
 * - `browser`: a cookie session, which only our own pages can make a write
 *   with (`request-origin.ts`).
 * - `approval_button`: a one-time button in the person's private messenger
 *   chat, claimed before anything else is asked (ADR-137). Named by the one
 *   caller that presses it, never derived from a request.
 * - `app_signature`: the person's own signed-in app, after they unlocked the
 *   device for this one decision and its attested key signed a one-time
 *   challenge (issue #438, ADR-140). Named by `AppDecisionsService` alone,
 *   after its own checks; the app token by itself is a `credential`.
 * - `credential`: any bearer token. A person's own token without an agent
 *   session looks exactly like an agent holding that token and announcing
 *   none, so it decides neither.
 * - `settlement`: eXocortex ending an eval attempt (ADR-074), which rejects
 *   what the attempt proposed and never applies anything.
 */
export type AnswerPath =
  'browser' | 'approval_button' | 'app_signature' | 'credential' | 'settlement';

/** The path of a request that arrived over HTTP: the browser or a token. */
export function answerPathOf(
  credential: ExocortexCredential | undefined,
): Extract<AnswerPath, 'browser' | 'credential'> {
  return credential === 'session' ? 'browser' : 'credential';
}
