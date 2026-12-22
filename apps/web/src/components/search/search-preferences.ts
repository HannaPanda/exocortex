'use client';

import * as React from 'react';

import { usePersistentState } from '@/lib/use-persistent-state';

/** The preview switch as stored: on unless somebody switched it off. */
function parsePreviewPreference(raw: string): boolean {
  return JSON.parse(raw) !== false;
}

/**
 * The short AI answer's switch as stored (issue #298): off unless somebody
 * switched it on, because every answer is a paid model call.
 */
function parseAnswerPreference(raw: string): boolean {
  return JSON.parse(raw) === true;
}

/** Whether a hit is shown beside the list, in the search area and in `Strg + K` alike. */
export function useSearchPreviewSwitch(): [boolean, (next: boolean) => void] {
  return usePersistentState('exocortex.search.preview', true, parsePreviewPreference);
}

/** Whether the short AI answer stands above the hits, in both places alike. */
export function useSearchAnswerSwitch(): [boolean, (next: boolean) => void] {
  return usePersistentState('exocortex.search.aiAnswer', false, parseAnswerPreference);
}

/** Tailwind's `lg`, where a preview has room beside the list. */
const WIDE = '(min-width: 64rem)';

function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia(WIDE);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** Whether there is room for a preview, so a phone does not load one it hides. */
export function useRoomForPreview(): boolean {
  return React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(WIDE).matches,
    () => false,
  );
}
