import { type ApplicationEvent } from '@exocortex/contracts';

/**
 * A run's events with text in them, split for delivery (issue #357).
 *
 * `ai.run.progress`, `ai.run.completed` and `ai.run.failed` carry the answer
 * and the diagnosis. For a run that belongs to the person who asked
 * (`recipientUserId` set by the worker) the whole event reaches only that
 * person's sockets; the rest of the room gets a copy that keeps the run id and
 * the status and drops everything a person wrote or a model answered. That
 * copy is what the page's "AI works here" hint (ADR-094) needs to hear that a
 * run is alive and when it ended; the hint never read more than the id. The
 * knowledge map and the hint follow pages through `ai.run.tool_call`, which
 * names a page and a tool and nothing else, and stays with the room.
 *
 * Returns `null` for every event that is not split this way.
 */
export function splitRunEvent(
  event: ApplicationEvent,
): { recipientUserId: string; forRoom: ApplicationEvent } | null {
  switch (event.type) {
    case 'ai.run.progress': {
      const recipientUserId = event.payload.recipientUserId;
      if (recipientUserId === null) return null;
      return {
        recipientUserId,
        forRoom: { ...event, payload: { ...event.payload, delta: '', recipientUserId: null } },
      };
    }
    case 'ai.run.completed': {
      const recipientUserId = event.payload.recipientUserId;
      if (recipientUserId === null) return null;
      return {
        recipientUserId,
        forRoom: {
          ...event,
          payload: { ...event.payload, text: '', usage: null, recipientUserId: null },
        },
      };
    }
    case 'ai.run.failed': {
      const recipientUserId = event.payload.recipientUserId;
      if (recipientUserId === null) return null;
      return {
        recipientUserId,
        forRoom: {
          ...event,
          payload: {
            ...event.payload,
            reason: '',
            detail: null,
            detailKey: null,
            detailArgs: null,
            recipientUserId: null,
          },
        },
      };
    }
    default:
      return null;
  }
}
