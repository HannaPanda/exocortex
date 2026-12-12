import { describe, expect, it } from 'vitest';

import { type KnowledgeMapActivityEvent } from '@exocortex/contracts';

import {
  parseScreensaverMode,
  REPLAY_MAX_GAP_MS,
  REPLAY_MIN_GAP_MS,
  REPLAY_SPEEDUP,
  replaySteps,
} from './map-replay';

const START = Date.parse('2026-12-11T12:00:00.000Z');

function event(
  documentId: string,
  secondsAfter: number,
  kind: KnowledgeMapActivityEvent['kind'] = 'read',
): KnowledgeMapActivityEvent {
  return {
    documentId,
    kind,
    actor: 'assistant',
    at: new Date(START + secondsAfter * 1_000).toISOString(),
  };
}

const everywhere = (): boolean => true;

describe('the time lapse (issue #191)', () => {
  it('plays a day in about two and a half minutes', () => {
    expect((24 * 60 * 60 * 1_000) / REPLAY_SPEEDUP).toBe(150_000);
  });

  it('keeps the real order and speeds the gaps up', () => {
    const steps = replaySteps(
      [event('b', 576), event('a', 0), event('c', 576 * 2, 'write')],
      everywhere,
    );
    expect(steps.map((step) => step.documentId)).toEqual(['a', 'b', 'c']);
    expect(steps.map((step) => step.delayMs)).toEqual([0, 1_000, 1_000]);
    expect(steps[2]?.kind).toBe('write');
  });

  it('skips a long quiet stretch instead of playing it', () => {
    const steps = replaySteps([event('a', 0), event('b', 8 * 60 * 60)], everywhere);
    expect(steps[1]?.delayMs).toBe(REPLAY_MAX_GAP_MS);
  });

  it('spreads a burst of one moment into a quick ripple', () => {
    const steps = replaySteps([event('a', 0), event('b', 0), event('c', 0)], everywhere);
    expect(steps.map((step) => step.delayMs)).toEqual([0, REPLAY_MIN_GAP_MS, REPLAY_MIN_GAP_MS]);
  });

  it('leaves out pages that are not on the map', () => {
    const steps = replaySteps([event('gone', 0), event('here', 60)], (id) => id === 'here');
    expect(steps).toEqual([expect.objectContaining({ documentId: 'here', delayMs: 0 })]);
  });
});

describe('the stored screensaver mode', () => {
  it('reads what was stored and falls back to the real day', () => {
    expect(parseScreensaverMode('"simulated"')).toBe('simulated');
    expect(parseScreensaverMode('"replay"')).toBe('replay');
    expect(parseScreensaverMode('"other"')).toBe('replay');
    expect(parseScreensaverMode('{')).toBe('replay');
  });
});
