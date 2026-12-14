// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildEditorExtensions } from './extensions';

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
  vi.unstubAllGlobals();
});

const SRC = '/api/attachments/film1/download';

/**
 * The video block when the browser cannot show the film (issue #403).
 *
 * jsdom decodes nothing, so what a real player does is played back here by
 * hand: the browser's error, or metadata with a picture of 0 x 0 pixels. Which
 * real file causes which is written down in `video-playback.ts`, and the
 * browser half is in `e2e/tests/video-streaming.spec.ts`.
 */
describe('video block', () => {
  function insertVideo(): { figure: HTMLElement; player: HTMLVideoElement } {
    editor = new Editor({ extensions: buildEditorExtensions(), content: '<p></p>' });
    editor.commands.insertMedia('video', { src: SRC, name: 'IMG_0001.MOV' });
    const figure = editor.view.dom.querySelector('figure.exocortex-media-video');
    const player = figure?.querySelector('video');
    if (!(figure instanceof window.HTMLElement) || !(player instanceof window.HTMLVideoElement)) {
      throw new Error('no video block');
    }
    return { figure, player };
  }

  /** The browser refusing the file with a `MediaError` of this code. */
  function failWith(player: HTMLVideoElement, code: number): void {
    Object.defineProperty(player, 'error', { configurable: true, value: { code } });
    player.dispatchEvent(new window.Event('error'));
  }

  function answering(status: number): ReturnType<typeof vi.fn> {
    const fetch = vi.fn(async () => new Response(status === 206 ? 'x' : null, { status }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  it('replaces a player that cannot play the file with a notice and a download', async () => {
    const fetch = answering(206);
    const { figure, player } = insertVideo();

    failWith(player, 4);
    await settle();

    // One byte, to tell a codec the browser lacks from a file that is gone.
    expect(fetch).toHaveBeenCalledWith(
      SRC,
      expect.objectContaining({ headers: { Range: 'bytes=0-0' } }),
    );
    expect(figure.dataset.playback).toBe('unplayable');
    expect(player.hidden).toBe(true);
    const notice = figure.querySelector('.exocortex-video-notice');
    expect(notice?.getAttribute('role')).toBe('status');
    expect(notice?.querySelector('.exocortex-video-notice-text')?.textContent).toBe(
      'Dieses Video kann dein Browser nicht abspielen.',
    );
    const download = notice?.querySelector('a');
    expect(download?.textContent).toBe('Herunterladen');
    // Saved straight from the storage, like every other file (ADR-126).
    expect(download?.getAttribute('href')).toBe(`${SRC}?direct=1`);
    expect(download?.hasAttribute('download')).toBe(true);
  });

  it('keeps the player for the sound when only the picture cannot be shown', () => {
    const { figure, player } = insertVideo();

    // jsdom reports a 0 x 0 picture, which is what Chromium does for HEVC
    // beside AAC: the sound plays, the picture stays black.
    player.dispatchEvent(new window.Event('loadedmetadata'));

    expect(figure.dataset.playback).toBe('soundOnly');
    expect(player.hidden).toBe(false);
    expect(figure.querySelector('.exocortex-video-notice-text')?.textContent).toContain(
      'nur den Ton',
    );
    expect(figure.querySelectorAll('.exocortex-video-notice')).toHaveLength(1);
  });

  it('says nothing about a film that plays', () => {
    const { figure, player } = insertVideo();
    Object.defineProperty(player, 'videoWidth', { configurable: true, value: 1920 });
    Object.defineProperty(player, 'videoHeight', { configurable: true, value: 1080 });

    player.dispatchEvent(new window.Event('loadedmetadata'));

    expect(figure.dataset.playback).toBeUndefined();
    expect(figure.querySelector('.exocortex-video-notice')).toBeNull();
  });

  it('does not blame the browser for a file that is gone or no longer shared', async () => {
    answering(404);
    const { figure, player } = insertVideo();

    failWith(player, 4);
    await settle();

    expect(figure.querySelector('.exocortex-video-notice')).toBeNull();
    expect(player.hidden).toBe(false);
  });

  it('does not blame the format for a broken connection', async () => {
    const fetch = answering(206);
    const { figure, player } = insertVideo();

    // MEDIA_ERR_NETWORK: a withdrawn grant mid-film ends up here (ADR-126).
    failWith(player, 2);
    await settle();

    expect(fetch).not.toHaveBeenCalled();
    expect(figure.querySelector('.exocortex-video-notice')).toBeNull();
  });

  it('shows nothing once the block is gone', async () => {
    answering(206);
    const { figure, player } = insertVideo();

    failWith(player, 4);
    editor?.destroy();
    editor = null;
    await settle();

    expect(figure.querySelector('.exocortex-video-notice')).toBeNull();
  });
});
