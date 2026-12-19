'use client';

import * as React from 'react';

import { TRANSCRIPTION_MAX_SECONDS } from '@exocortex/contracts';

import { ApiError } from '@/lib/api/client';
import { transcribeAudio } from '@/lib/api/transcription-queries';

import {
  recorderMimeType,
  recordingFilename,
  VOICE_IDLE,
  type VoiceError,
  voiceReducer,
  type VoiceState,
} from './voice-recorder';

/**
 * Recording a voice message, or reading an audio file, and turning it into
 * text for the composer (issue #211, ADR-136).
 *
 * The microphone is opened only on a click and closed as soon as the
 * recording ends or is cancelled. The audio goes to the API once, the text
 * comes back to `onText`, and the person reads and corrects it before
 * anything is sent. A recording stops by itself at the limit.
 */

export interface VoiceInput {
  state: VoiceState;
  /** Seconds since the recording started, ticking while it runs. */
  elapsed: number;
  start: () => void;
  /** Ends the recording and sends it to be transcribed. */
  stop: () => void;
  /** Ends the recording and throws it away. */
  cancel: () => void;
  /** Transcribes an audio file the person picked, pasted or dropped. */
  transcribeFile: (file: File) => void;
  dismiss: () => void;
}

function errorOf(error: unknown): VoiceError {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return 'microphone_denied';
    }
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
      return 'microphone_missing';
    }
  }
  if (error instanceof ApiError && error.code === 'payload_too_large') return 'too_large';
  return 'request_failed';
}

/** A file's length from its metadata, or null when the browser cannot tell within a moment. */
function durationOf(file: Blob): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const done = (value: number | null) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = window.setTimeout(() => done(null), 3_000);
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      window.clearTimeout(timer);
      done(Number.isFinite(audio.duration) ? audio.duration : null);
    };
    audio.onerror = () => {
      window.clearTimeout(timer);
      done(null);
    };
    audio.src = url;
  });
}

export function useVoiceInput(input: {
  workspaceId: string;
  onText: (text: string) => void;
}): VoiceInput {
  const [state, dispatch] = React.useReducer(voiceReducer, VOICE_IDLE);
  const [now, setNow] = React.useState(() => Date.now());
  const recorder = React.useRef<MediaRecorder | null>(null);
  const stream = React.useRef<MediaStream | null>(null);
  const chunks = React.useRef<Blob[]>([]);
  const discard = React.useRef(false);
  const startedAt = React.useRef<number | null>(null);
  const onText = React.useRef(input.onText);
  React.useEffect(() => {
    onText.current = input.onText;
  });
  const workspaceId = input.workspaceId;

  const release = React.useCallback(() => {
    for (const track of stream.current?.getTracks() ?? []) track.stop();
    stream.current = null;
    recorder.current = null;
  }, []);

  // The microphone never outlives the composer.
  React.useEffect(
    () => () => {
      discard.current = true;
      if (recorder.current !== null && recorder.current.state !== 'inactive')
        recorder.current.stop();
      release();
    },
    [release],
  );

  const send = React.useCallback(
    async (audio: Blob, filename: string, durationSeconds: number | null) => {
      dispatch({ type: 'transcribing' });
      try {
        const response = await transcribeAudio({ workspaceId, audio, filename, durationSeconds });
        if (response.outcome === 'ready') {
          onText.current(response.text);
          dispatch({ type: 'done' });
        } else {
          dispatch({ type: 'fail', error: response.error.code });
        }
      } catch (error) {
        dispatch({ type: 'fail', error: errorOf(error) });
      }
    },
    [workspaceId],
  );

  const stop = React.useCallback(() => {
    if (recorder.current === null || recorder.current.state === 'inactive') return;
    recorder.current.stop();
  }, []);

  // The clock while recording, and the stop at the limit.
  React.useEffect(() => {
    if (state.phase !== 'recording' || state.startedAt === null) return;
    const begun = state.startedAt;
    const timer = window.setInterval(() => {
      const at = Date.now();
      setNow(at);
      if ((at - begun) / 1000 >= TRANSCRIPTION_MAX_SECONDS) stop();
    }, 250);
    return () => window.clearInterval(timer);
  }, [state.phase, state.startedAt, stop]);

  const start = React.useCallback(() => {
    if (state.phase !== 'idle') return;
    if (typeof MediaRecorder === 'undefined' || navigator.mediaDevices === undefined) {
      dispatch({ type: 'fail', error: 'recorder_unsupported' });
      return;
    }
    dispatch({ type: 'start' });
    void (async () => {
      try {
        const opened = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mimeType = recorderMimeType((type) => MediaRecorder.isTypeSupported(type));
        const next = new MediaRecorder(opened, mimeType === undefined ? undefined : { mimeType });
        stream.current = opened;
        recorder.current = next;
        chunks.current = [];
        discard.current = false;
        next.ondataavailable = (event) => {
          if (event.data.size > 0) chunks.current.push(event.data);
        };
        next.onstop = () => {
          const type = next.mimeType || mimeType || 'audio/webm';
          const audio = new Blob(chunks.current, { type });
          const seconds =
            startedAt.current === null ? null : (Date.now() - startedAt.current) / 1000;
          chunks.current = [];
          release();
          if (discard.current) {
            dispatch({ type: 'cancel' });
            return;
          }
          void send(audio, recordingFilename(type), seconds);
        };
        next.start(1_000);
        startedAt.current = Date.now();
        setNow(startedAt.current);
        dispatch({ type: 'recording', at: startedAt.current });
      } catch (error) {
        release();
        dispatch({ type: 'fail', error: errorOf(error) });
      }
    })();
  }, [release, send, state.phase]);

  const cancel = React.useCallback(() => {
    discard.current = true;
    if (recorder.current !== null && recorder.current.state !== 'inactive') {
      recorder.current.stop();
      return;
    }
    release();
    dispatch({ type: 'cancel' });
  }, [release]);

  const transcribeFile = React.useCallback(
    (file: File) => {
      if (state.phase !== 'idle') return;
      void (async () => {
        dispatch({ type: 'transcribing' });
        await send(file, file.name, await durationOf(file));
      })();
    },
    [send, state.phase],
  );

  const dismiss = React.useCallback(() => dispatch({ type: 'dismiss' }), []);

  const elapsed =
    state.phase === 'recording' && state.startedAt !== null
      ? Math.max(0, (now - state.startedAt) / 1000)
      : 0;

  return { state, elapsed, start, stop, cancel, transcribeFile, dismiss };
}
