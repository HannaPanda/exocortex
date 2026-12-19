import { describe, expect, it } from 'vitest';

import {
  formatElapsed,
  isAudioFile,
  recorderMimeType,
  recordingFilename,
  VOICE_IDLE,
  voiceReducer,
  withTranscript,
} from './voice-recorder';

/** Voice input in the composer (issue #211, ADR-136): the parts that need no browser. */

describe('recorderMimeType', () => {
  it('prefers Ogg, then WebM, then MP4, and lets the browser choose otherwise', () => {
    expect(recorderMimeType(() => true)).toBe('audio/ogg;codecs=opus');
    expect(recorderMimeType((type) => type.startsWith('audio/webm'))).toBe(
      'audio/webm;codecs=opus',
    );
    expect(recorderMimeType((type) => type === 'audio/mp4')).toBe('audio/mp4');
    expect(recorderMimeType(() => false)).toBeUndefined();
    expect(
      recorderMimeType(() => {
        throw new Error('no');
      }),
    ).toBeUndefined();
  });

  it('names the file after its container', () => {
    expect(recordingFilename('audio/ogg;codecs=opus')).toBe('sprachnachricht.ogg');
    expect(recordingFilename('audio/mp4')).toBe('sprachnachricht.m4a');
    expect(recordingFilename('audio/webm;codecs=opus')).toBe('sprachnachricht.webm');
  });
});

describe('isAudioFile', () => {
  it('takes audio by type, and by name only when the browser gave none', () => {
    expect(isAudioFile({ name: 'memo.ogg', type: 'audio/ogg' })).toBe(true);
    expect(isAudioFile({ name: 'memo.m4a', type: '' })).toBe(true);
    expect(isAudioFile({ name: 'bild.png', type: 'image/png' })).toBe(false);
    expect(isAudioFile({ name: 'notiz.md', type: '' })).toBe(false);
  });
});

describe('the phases of a recording', () => {
  it('goes idle, starting, recording, transcribing, idle', () => {
    let state = voiceReducer(VOICE_IDLE, { type: 'start' });
    expect(state.phase).toBe('starting');
    state = voiceReducer(state, { type: 'recording', at: 1_000 });
    expect(state).toMatchObject({ phase: 'recording', startedAt: 1_000 });
    state = voiceReducer(state, { type: 'transcribing' });
    expect(state.phase).toBe('transcribing');
    expect(voiceReducer(state, { type: 'done' })).toEqual(VOICE_IDLE);
  });

  it('cancels back to idle and keeps an error until the next start', () => {
    const recording = voiceReducer(voiceReducer(VOICE_IDLE, { type: 'start' }), {
      type: 'recording',
      at: 1,
    });
    expect(voiceReducer(recording, { type: 'cancel' })).toEqual(VOICE_IDLE);
    const failed = voiceReducer(recording, { type: 'fail', error: 'microphone_denied' });
    expect(failed).toMatchObject({ phase: 'idle', error: 'microphone_denied' });
    expect(voiceReducer(failed, { type: 'start' })).toMatchObject({
      phase: 'starting',
      error: null,
    });
  });

  it('does not start a second recording over a running one', () => {
    const recording = voiceReducer(voiceReducer(VOICE_IDLE, { type: 'start' }), {
      type: 'recording',
      at: 1,
    });
    expect(voiceReducer(recording, { type: 'start' })).toBe(recording);
  });
});

describe('text and time', () => {
  it('appends the transcript after what was typed', () => {
    expect(withTranscript('', ' Hallo Welt ')).toBe('Hallo Welt');
    expect(withTranscript('Frage:', 'wie spät ist es')).toBe('Frage: wie spät ist es');
    expect(withTranscript('Frage: ', 'jetzt')).toBe('Frage: jetzt');
    expect(withTranscript('bleibt', '   ')).toBe('bleibt');
  });

  it('writes the running time as m:ss', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(65.9)).toBe('1:05');
    expect(formatElapsed(600)).toBe('10:00');
  });
});
