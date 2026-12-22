'use client';

import * as React from 'react';

import { fetchSpeechPart } from '@/lib/api/speech-queries';

/**
 * The one answer being read out in this tab (issue #436, ADR-143).
 *
 * It lives outside React, because the sound goes on while the message that
 * started it scrolls out of the chat, and because a second answer has to stop
 * the first. The answer comes in pieces: the first is short, the next is
 * fetched while one plays, and stopping fetches no more, so nobody pays for
 * what they do not hear.
 */
export type ReaderState =
  | { kind: 'idle' }
  | { kind: 'loading' | 'playing'; runId: string }
  | { kind: 'failed'; runId: string; error: unknown };

const IDLE: ReaderState = { kind: 'idle' };
let state: ReaderState = IDLE;
let current: { abort: AbortController; audio: HTMLAudioElement } | null = null;
const listeners = new Set<() => void>();

function set(next: ReaderState): void {
  state = next;
  for (const listener of listeners) listener();
}

function release(): void {
  current?.abort.abort();
  current?.audio.pause();
  current = null;
}

export function stopReading(): void {
  release();
  set(IDLE);
}

/** Plays one piece to its end; rejects when the browser cannot. */
function play(audio: HTMLAudioElement, sound: Blob, signal: AbortSignal): Promise<void> {
  const url = URL.createObjectURL(sound);
  return new Promise<void>((resolve, reject) => {
    const settle = (finish: () => void) => () => {
      URL.revokeObjectURL(url);
      finish();
    };
    audio.onended = settle(resolve);
    audio.onerror = settle(() => reject(new Error('playback')));
    signal.addEventListener('abort', settle(resolve), { once: true });
    audio.src = url;
    audio.play().catch(settle(() => reject(new Error('playback'))));
  });
}

/** Called from a click, so that the browser lets the sound start on its own a moment later. */
export async function startReading(runId: string): Promise<void> {
  release();
  const audio = new Audio();
  audio.load();
  const abort = new AbortController();
  current = { abort, audio };
  const { signal } = abort;
  set({ kind: 'loading', runId });
  try {
    let next: ReturnType<typeof fetchSpeechPart> | null = fetchSpeechPart(runId, 0, signal);
    for (let part = 0; next !== null; part += 1) {
      const { audio: sound, parts }: Awaited<ReturnType<typeof fetchSpeechPart>> = await next;
      if (signal.aborted) return;
      next = part + 1 < parts ? fetchSpeechPart(runId, part + 1, signal) : null;
      // Its failure is read when its turn comes; until then it is not unhandled.
      next?.catch(() => undefined);
      set({ kind: 'playing', runId });
      await play(audio, sound, signal);
      if (signal.aborted) return;
    }
    current = null;
    set(IDLE);
  } catch (error: unknown) {
    if (signal.aborted) return;
    release();
    set({ kind: 'failed', runId, error });
  }
}

export function useReaderState(): ReaderState {
  return React.useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => IDLE,
  );
}
