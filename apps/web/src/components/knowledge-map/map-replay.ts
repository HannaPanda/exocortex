import { type KnowledgeMapActivityEvent, type KnowledgeMapActor } from '@exocortex/contracts';

import { type PulseKind } from './map-model';

/**
 * The screensaver's time lapse (issue #191): what really happened on the map
 * in the last day, played again in the order it happened and much faster.
 *
 * Pure: the events and the pages on the map go in, a list of steps with the
 * pause before each comes out, so a test can read the schedule without a
 * clock.
 */

/** How the screensaver fills the room: the real accesses, or the imagined walkers. */
export type ScreensaverMode = 'replay' | 'simulated';

export const SCREENSAVER_MODES: readonly ScreensaverMode[] = ['replay', 'simulated'];

/** The person's choice until they make one: the real day, with the walkers as the fallback. */
export const DEFAULT_SCREENSAVER_MODE: ScreensaverMode = 'replay';

export function parseScreensaverMode(raw: string): ScreensaverMode {
  try {
    const value: unknown = JSON.parse(raw);
    return value === 'simulated' || value === 'replay' ? value : DEFAULT_SCREENSAVER_MODE;
  } catch {
    return DEFAULT_SCREENSAVER_MODE;
  }
}

/** A day in two and a half minutes: 24 h × 60 × 60 / 150 s. */
export const REPLAY_SPEEDUP = 576;
/**
 * The longest pause the time lapse keeps. A quiet night is skipped rather
 * than played as minutes of nothing; what stays is that there was a pause.
 */
export const REPLAY_MAX_GAP_MS = 2_500;
/**
 * The shortest pause between two steps, so twenty writes of one save are a
 * quick ripple rather than one flash on twenty points at once.
 */
export const REPLAY_MIN_GAP_MS = 90;
/** The rest after the last step before the day starts over. */
export const REPLAY_LOOP_REST_MS = 4_000;

export interface ReplayStep {
  /** The pause before this step, in milliseconds of the replay. */
  delayMs: number;
  documentId: string;
  kind: PulseKind;
  actor: KnowledgeMapActor;
  /** When it really happened, in milliseconds since the epoch. */
  at: number;
}

/**
 * The steps of one pass, oldest first. Events on pages the map does not hold
 * (archived since, or not yet loaded) are left out; a pause is the real gap
 * sped up, at least `REPLAY_MIN_GAP_MS` and at most `REPLAY_MAX_GAP_MS`.
 */
export function replaySteps(
  events: readonly KnowledgeMapActivityEvent[],
  onMap: (documentId: string) => boolean,
): ReplayStep[] {
  const steps: ReplayStep[] = [];
  let previous: number | null = null;
  const ordered = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const event of ordered) {
    if (!onMap(event.documentId)) continue;
    const at = Date.parse(event.at);
    if (Number.isNaN(at)) continue;
    const gap = previous === null ? 0 : (at - previous) / REPLAY_SPEEDUP;
    previous = at;
    steps.push({
      delayMs:
        steps.length === 0
          ? 0
          : Math.min(REPLAY_MAX_GAP_MS, Math.max(REPLAY_MIN_GAP_MS, Math.round(gap))),
      documentId: event.documentId,
      kind: event.kind,
      actor: event.actor,
      at,
    });
  }
  return steps;
}
