import { type EditorWords } from './editor-words';

/**
 * What a video block says when the browser cannot show the film (issue #403).
 *
 * A QuickTime file from an iPhone is accepted at upload, but whether it plays
 * is the browser's business and depends on the codec inside: Safari plays
 * every one, Chromium and Firefox play H.264, and HEVC (what an iPhone records
 * by default) only where the platform decodes it. Nothing is converted, so the
 * block has to say so instead of leaving a black rectangle.
 *
 * The decision is taken from what the player actually did, never in advance:
 * `canPlayType('video/quicktime')` answers an empty string in Chromium, which
 * nevertheless plays an H.264 `.mov` served under exactly that type, so asking
 * first would refuse films that work. Measured on 2026-12-14 with ffmpeg-made
 * files in Playwright's Chromium and Firefox:
 *
 * - no stream the browser decodes (HEVC without sound in Chromium, Motion JPEG
 *   everywhere): `error` with `MEDIA_ERR_SRC_NOT_SUPPORTED`
 * - a picture it cannot decode beside sound it can (HEVC plus AAC in Chromium,
 *   the usual iPhone film): no error at all, the sound plays and the picture
 *   stays black at 0 x 0 pixels
 *
 * The first case replaces the player with the notice, the second puts the
 * notice under a player that still plays the sound.
 */
export type VideoPlaybackProblem = 'unplayable' | 'soundOnly';

/** `MediaError.MEDIA_ERR_DECODE` and `MEDIA_ERR_SRC_NOT_SUPPORTED`. */
const FORMAT_ERROR_CODES: ReadonlySet<number> = new Set([3, 4]);

/**
 * Whether the address answers at all.
 *
 * A browser reports a file that is gone (404) or no longer shared (403) with
 * the same `MEDIA_ERR_SRC_NOT_SUPPORTED` as a codec it lacks, and telling a
 * reader to download a file that is not there would be the wrong advice. One
 * byte is asked for, which every file route answers with a 206 (ADR-126).
 */
async function answers(src: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(src, {
      headers: { Range: 'bytes=0-0' },
      credentials: 'same-origin',
      signal,
    });
    void response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

function buildNotice(
  problem: VideoPlaybackProblem,
  saveHref: string,
  words: EditorWords['media'],
): HTMLElement {
  const notice = window.document.createElement('div');
  notice.className = 'exocortex-video-notice';
  // Announced once when it appears; it is not an alert, nothing went wrong
  // that the reader caused or can fix in place.
  notice.setAttribute('role', 'status');

  const text = window.document.createElement('p');
  text.className = 'exocortex-video-notice-text';
  text.textContent = words.video[problem];

  const hint = window.document.createElement('p');
  hint.className = 'exocortex-video-notice-hint';
  hint.textContent = words.video.hint;

  const download = window.document.createElement('a');
  download.className = 'exocortex-video-notice-download';
  download.href = saveHref;
  download.rel = 'noopener noreferrer';
  download.download = '';
  download.textContent = words.download;

  notice.append(text, hint, download);
  return notice;
}

/**
 * Watches `player` inside `figure` and shows the notice when the film cannot
 * be seen. Answers the clean-up, for the node view's `destroy`.
 */
export function watchVideoPlayback(
  figure: HTMLElement,
  player: HTMLVideoElement,
  src: string,
  saveHref: string,
  words: EditorWords['media'],
): () => void {
  const controller = new AbortController();
  let shown = false;

  const show = (problem: VideoPlaybackProblem): void => {
    if (shown || controller.signal.aborted) return;
    shown = true;
    figure.dataset.playback = problem;
    const notice = buildNotice(problem, saveHref, words);
    if (problem === 'unplayable') {
      // Nothing of it plays, so the empty player goes; the notice takes its
      // place rather than sitting under a black box with a dead play button.
      // The failed load has already stopped asking for bytes.
      player.hidden = true;
    }
    figure.append(notice);
  };

  const onError = (): void => {
    const code = player.error?.code;
    if (code === undefined || !FORMAT_ERROR_CODES.has(code) || src.length === 0) return;
    void answers(src, controller.signal).then((reachable) => {
      if (reachable) show('unplayable');
    });
  };

  const onMetadata = (): void => {
    if (player.videoWidth === 0 && player.videoHeight === 0) show('soundOnly');
  };

  player.addEventListener('error', onError);
  player.addEventListener('loadedmetadata', onMetadata);

  return () => {
    controller.abort();
    player.removeEventListener('error', onError);
    player.removeEventListener('loadedmetadata', onMetadata);
  };
}
