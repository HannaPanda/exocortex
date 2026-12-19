import { AUDIO_FORMATS, type TranscriptionErrorCode } from '@exocortex/contracts';

/**
 * The pure half of voice input in the composer (issue #211, ADR-136): which
 * container to record in, what a file is, how a length is written, and the
 * phases a recording goes through. The hook in `use-voice-input.ts` drives
 * the browser's `MediaRecorder` with these.
 */

/**
 * Recording types in order of preference: Ogg/Opus where the browser writes
 * it (Firefox), WebM/Opus otherwise (Chromium), MP4 last (Safari). All three
 * are containers the API reads a length from.
 */
const RECORDER_TYPES = [
  'audio/ogg;codecs=opus',
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
] as const;

/** The first type the browser records, or `undefined` to let it choose. */
export function recorderMimeType(isTypeSupported: (type: string) => boolean): string | undefined {
  return RECORDER_TYPES.find((type) => {
    try {
      return isTypeSupported(type);
    } catch {
      return false;
    }
  });
}

/** The file name a recording is sent under, from the type it was recorded in. */
export function recordingFilename(mimeType: string): string {
  if (mimeType.startsWith('audio/ogg')) return 'sprachnachricht.ogg';
  if (mimeType.startsWith('audio/mp4')) return 'sprachnachricht.m4a';
  return 'sprachnachricht.webm';
}

const AUDIO_EXTENSIONS = new Set([...AUDIO_FORMATS, 'oga', 'opus', 'm4a', 'mpeg', 'mpga']);

/** Whether a picked, pasted or dropped file is a voice message rather than an attachment. */
export function isAudioFile(file: Pick<File, 'name' | 'type'>): boolean {
  if (file.type.startsWith('audio/')) return true;
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return file.type === '' && AUDIO_EXTENSIONS.has(extension);
}

/** `m:ss`, the way a recorder shows its running time. */
export function formatElapsed(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, '0')}`;
}

export type VoicePhase = 'idle' | 'starting' | 'recording' | 'transcribing';

/** Why the microphone or the call did not give words; each has a sentence in `ai.composer.voice.errors`. */
export type VoiceError =
  | TranscriptionErrorCode
  | 'microphone_denied'
  | 'microphone_missing'
  | 'recorder_unsupported'
  | 'request_failed';

export interface VoiceState {
  phase: VoicePhase;
  /** When the recording started, in `Date.now()` milliseconds; null outside one. */
  startedAt: number | null;
  error: VoiceError | null;
}

export type VoiceAction =
  | { type: 'start' }
  | { type: 'recording'; at: number }
  | { type: 'transcribing' }
  | { type: 'done' }
  | { type: 'cancel' }
  | { type: 'fail'; error: VoiceError }
  | { type: 'dismiss' };

export const VOICE_IDLE: VoiceState = { phase: 'idle', startedAt: null, error: null };

/**
 * The phases, as a reducer: only a recording can be stopped or cancelled, a
 * new start clears an old error, and every end goes back to idle.
 */
export function voiceReducer(state: VoiceState, action: VoiceAction): VoiceState {
  switch (action.type) {
    case 'start':
      return state.phase === 'idle' ? { phase: 'starting', startedAt: null, error: null } : state;
    case 'recording':
      return state.phase === 'starting'
        ? { ...state, phase: 'recording', startedAt: action.at }
        : state;
    case 'transcribing':
      return { phase: 'transcribing', startedAt: null, error: null };
    case 'done':
    case 'cancel':
      return VOICE_IDLE;
    case 'fail':
      return { phase: 'idle', startedAt: null, error: action.error };
    case 'dismiss':
      return { ...state, error: null };
  }
}

/** Where the person's words go in the field: after what is there, on its own when the field is empty. */
export function withTranscript(current: string, text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return current;
  if (current.trim().length === 0) return trimmed;
  return /\s$/.test(current) ? `${current}${trimmed}` : `${current} ${trimmed}`;
}
