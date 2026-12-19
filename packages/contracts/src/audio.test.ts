import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { type AudioFormat, measureAudioSeconds, sniffAudioFormat } from './audio';

/**
 * Formats and lengths read from the bytes (issue #211, ADR-136). The
 * fixtures are 2.5 s of a tone written by ffmpeg in every container a voice
 * message arrives in: Telegram's Ogg/Opus, a browser recorder's WebM (with
 * the unknown sizes and no Duration a live recorder writes), Safari's MP4,
 * Telegram's round video, and the files a person may attach.
 */

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(process.cwd(), 'src/__fixtures__/audio', name)));
}

const CASES: { file: string; format: AudioFormat; seconds: number; tolerance: number }[] = [
  { file: 'tone.ogg', format: 'ogg', seconds: 2.5, tolerance: 0.05 },
  { file: 'tone.webm', format: 'webm', seconds: 2.5, tolerance: 0.05 },
  { file: 'tone-live.webm', format: 'webm', seconds: 2.5, tolerance: 0.1 },
  { file: 'tone.m4a', format: 'mp4', seconds: 2.5, tolerance: 0.05 },
  { file: 'round-video.mp4', format: 'mp4', seconds: 2.5, tolerance: 0.1 },
  { file: 'tone.mp3', format: 'mp3', seconds: 2.5, tolerance: 0.2 },
  { file: 'tone.wav', format: 'wav', seconds: 2.5, tolerance: 0.01 },
  { file: 'tone.flac', format: 'flac', seconds: 2.5, tolerance: 0.01 },
  { file: 'tone.aac', format: 'aac', seconds: 2.5, tolerance: 0.2 },
];

describe('sniffAudioFormat and measureAudioSeconds', () => {
  for (const { file, format, seconds, tolerance } of CASES) {
    it(`reads ${file} as ${format} of about ${String(seconds)} s`, () => {
      const bytes = fixture(file);
      expect(sniffAudioFormat(bytes)).toBe(format);
      const measured = measureAudioSeconds(bytes, format);
      expect(measured).not.toBeNull();
      expect(Math.abs((measured ?? 0) - seconds)).toBeLessThanOrEqual(tolerance);
    });
  }

  it('names nothing that is not audio', () => {
    expect(sniffAudioFormat(new TextEncoder().encode('Hallo Welt'))).toBeNull();
    expect(sniffAudioFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBeNull();
    expect(sniffAudioFormat(new Uint8Array())).toBeNull();
  });

  it('answers null rather than throwing for a damaged container', () => {
    const ogg = fixture('tone.ogg').slice(0, 40);
    expect(measureAudioSeconds(ogg, 'ogg')).toBeNull();
    expect(measureAudioSeconds(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0xff]), 'webm')).toBeNull();
    expect(measureAudioSeconds(new Uint8Array(12), 'mp4')).toBeNull();
    expect(measureAudioSeconds(new Uint8Array(3), 'mp3')).toBeNull();
  });
});
