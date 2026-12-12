'use client';

import * as React from 'react';

import { type KnowledgeMapActor } from '@exocortex/contracts';

import { fetchKnowledgeMapActivity } from '@/lib/api/knowledge-map-queries';

import { type MapGraph, type PulseKind } from './map-model';
import { REPLAY_LOOP_REST_MS, replaySteps, type ScreensaverMode } from './map-replay';
import {
  DWELL_MS,
  dwellTarget,
  neighbourhoodOf,
  newWalker,
  nextDelay,
  stepWalker,
  type Walker,
  WALKER_STYLES,
} from './map-screensaver';

/** What the screensaver is showing right now, so the room can say it in words. */
export type ScreensaverShowing =
  | { source: 'loading' }
  | { source: 'simulated'; fellBack: boolean }
  | {
      source: 'replay';
      at: number | null;
      actor: KnowledgeMapActor | null;
      kind: PulseKind | null;
    };

/** How often the walkers are asked whether it is their turn. */
const TICK_MS = 150;
/** Above this many pages a second researcher joins, so a big room is not quiet. */
const CROWDED = 120;

/**
 * Fills the screensaver while `active`: the real day in time lapse (issue
 * #191) or the imagined walkers (issue #189).
 *
 * In `replay` the last 24 hours of the workspace's activity are asked for and
 * played in order, about a day in two and a half minutes, quiet stretches
 * skipped, and then again with the day as it is by then. A day with nothing
 * on the map (or an answer that does not come) hands the room to the walkers,
 * so the screensaver is never empty.
 *
 * Only light: each step goes to `onPulse` exactly as a run's tool call would,
 * and nothing is sent to the server, written to the live feed or remembered.
 * The walkers keep their place when the map is refetched underneath them, and
 * start somewhere new when their page is gone.
 *
 * Every one to five minutes it also dwells on a page, as if somebody had
 * clicked it: `onDwell` selects it, so the rest dims and the camera flies over.
 */
export function useMapScreensaver({
  active,
  mode,
  workspaceId,
  graph,
  onPulse,
  onDwell,
}: {
  active: boolean;
  mode: ScreensaverMode;
  workspaceId: string;
  graph: MapGraph | null;
  onPulse: (documentId: string, kind: PulseKind) => void;
  onDwell: (documentId: string) => void;
}): ScreensaverShowing | null {
  const around = React.useMemo(() => (graph === null ? null : neighbourhoodOf(graph)), [graph]);
  const latest = React.useRef({ around, onPulse, onDwell });
  React.useEffect(() => {
    latest.current = { around, onPulse, onDwell };
  }, [around, onPulse, onDwell]);

  // Which of the two fills the room: the walkers when asked for, or when the
  // replay found nothing to play. Reset whenever the screensaver starts.
  // Only the replay keeps state; it is put back to `loading` when a pass ends.
  const [replay, setReplay] = React.useState<ScreensaverShowing>({ source: 'loading' });
  const showing: ScreensaverShowing =
    mode === 'simulated' ? { source: 'simulated', fellBack: false } : replay;
  const walking = active && showing.source === 'simulated';

  React.useEffect(() => {
    if (!active || mode !== 'replay') return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pass = async (): Promise<void> => {
      let steps: ReturnType<typeof replaySteps> = [];
      try {
        const answer = await fetchKnowledgeMapActivity(workspaceId);
        const ids = new Set(latest.current.around?.ids ?? []);
        steps = replaySteps(answer.events, (id) => ids.has(id));
      } catch {
        steps = [];
      }
      if (stopped) return;
      if (steps.length === 0) {
        setReplay({ source: 'simulated', fellBack: true });
        return;
      }
      setReplay({ source: 'replay', at: null, actor: null, kind: null });
      let index = 0;
      const next = (): void => {
        if (stopped) return;
        const step = steps[index];
        if (step === undefined) {
          timer = setTimeout(() => void pass(), REPLAY_LOOP_REST_MS);
          return;
        }
        index += 1;
        latest.current.onPulse(step.documentId, step.kind);
        setReplay({ source: 'replay', at: step.at, actor: step.actor, kind: step.kind });
        timer = setTimeout(next, steps[index]?.delayMs ?? 0);
      };
      next();
    };
    void pass();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      setReplay({ source: 'loading' });
    };
  }, [active, mode, workspaceId]);

  React.useEffect(() => {
    if (!active) return;
    let dwelling: string | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (): void => {
      const [least, most] = DWELL_MS;
      timer = setTimeout(
        () => {
          const { around: current, onDwell: dwell } = latest.current;
          const next = current === null ? null : dwellTarget(current, dwelling, Math.random);
          if (next !== null) {
            dwelling = next;
            dwell(next);
          }
          schedule();
        },
        least + Math.random() * (most - least),
      );
    };
    schedule();
    return () => clearTimeout(timer);
  }, [active]);

  React.useEffect(() => {
    if (!walking) return;
    const crowded = (latest.current.around?.ids.length ?? 0) > CROWDED;
    const styles = crowded ? [...WALKER_STYLES, 'researcher' as const] : WALKER_STYLES;
    const start = performance.now();
    // Staggered, so the first second is not five lights at once.
    let walkers: { walker: Walker; due: number }[] = styles.map((style, index) => ({
      walker: newWalker(style),
      due: start + index * 400,
    }));
    const timer = setInterval(() => {
      const { around: current, onPulse: pulse } = latest.current;
      if (current === null) return;
      const now = performance.now();
      walkers = walkers.map((entry) => {
        if (now < entry.due) return entry;
        const step = stepWalker(entry.walker, current, Math.random);
        if (step === null) return { ...entry, due: now + 1_000 };
        pulse(step.visit.nodeId, step.visit.kind);
        return { walker: step.walker, due: now + nextDelay(entry.walker.style, Math.random) };
      });
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [walking]);

  return active ? showing : null;
}
