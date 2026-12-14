import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type APIRequestContext, expect, type Locator, type Page, test } from '@playwright/test';

import { BASIC_AUTH_CREDENTIALS } from '../support/basic-auth';
import { recordWorkspace } from '../support/created-workspaces';
import { apiSignIn, requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * Videos from an iPhone, which are QuickTime files (issue #403).
 *
 * Every film is made here with ffmpeg in the `.mov` container, its index at
 * the end as an iPhone writes it:
 *
 * - H.264 with AAC, which Playwright's Chromium plays (measured 2026-12-14):
 *   uploaded over REST, over an MCP upload ticket and, above 20 MB so that it
 *   goes in parts (ADR-113), through the editor, then played and sought
 * - HEVC with AAC, an iPhone's default, whose picture Chromium on Linux cannot
 *   decode: it plays the sound and shows 0 x 0 pixels
 * - Motion JPEG, which no browser plays inside a `.mov`
 * - text named `.mov`, which is no video at all
 *
 * The workspace is a throwaway one the teardown removes, and its files with it.
 */
let api: APIRequestContext;
let anonymousApi: APIRequestContext;
let origin: string;
let workspaceId: string;
let documentId: string;
let directory: string;
const films: Record<'small' | 'large' | 'hevc' | 'mjpeg', string> = {
  small: '',
  large: '',
  hevc: '',
  mjpeg: '',
};

function ffmpeg(output: string, video: string[], options: { sound: boolean; size: string }): void {
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=duration=20:size=${options.size}:rate=25`,
    ...(options.sound ? ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=20'] : []),
    ...video,
    ...(options.sound ? ['-c:a', 'aac'] : []),
    '-f',
    'mov',
    '-y',
    output,
  ]);
}

function makeFilms(): void {
  directory = mkdtempSync(join(tmpdir(), 'exo-mov-'));
  films.small = join(directory, 'IMG_0001.MOV');
  ffmpeg(films.small, ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-b:v', '300k'], {
    sound: true,
    size: '320x240',
  });
  // A constant 12 Mbit/s for twenty seconds: about 30 MB, past the 20 MB at
  // which the browser sends a file in parts.
  films.large = join(directory, 'IMG_0002.MOV');
  ffmpeg(
    films.large,
    [
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-b:v',
      '12M',
      '-minrate',
      '12M',
      '-maxrate',
      '12M',
      '-bufsize',
      '2M',
      '-x264-params',
      'nal-hrd=cbr',
    ],
    { sound: true, size: '1280x720' },
  );
  films.hevc = join(directory, 'IMG_0003.MOV');
  ffmpeg(
    films.hevc,
    ['-c:v', 'libx265', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1', '-x265-params', 'log-level=error'],
    { sound: true, size: '320x240' },
  );
  films.mjpeg = join(directory, 'IMG_0004.MOV');
  ffmpeg(films.mjpeg, ['-c:v', 'mjpeg'], { sound: false, size: '320x240' });
}

interface Uploaded {
  attachment: { id: string; mimeType: string; filename: string; byteSize: number };
}

async function uploadOverRest(name: string, buffer: Buffer): Promise<Uploaded> {
  const upload = await api.post(`${origin}/api/workspaces/${workspaceId}/attachments`, {
    multipart: { file: { name, mimeType: 'video/quicktime', buffer }, documentId },
    headers: { origin },
  });
  expect(upload.status(), await upload.text()).toBe(201);
  return (await upload.json()) as Uploaded;
}

async function writePage(markdown: string): Promise<void> {
  const written = await api.post(`${origin}/api/documents/${documentId}/content`, {
    data: { markdown, mode: 'replace' },
    headers: { origin },
  });
  expect(written.ok(), await written.text()).toBe(true);
}

test.beforeAll(async ({ playwright, baseURL }) => {
  requireSeedCredentials();
  origin = baseURL as string;
  api = await playwright.request.newContext({ httpCredentials: BASIC_AUTH_CREDENTIALS });
  anonymousApi = await playwright.request.newContext({ httpCredentials: BASIC_AUTH_CREDENTIALS });
  await apiSignIn(api, 'johanna', origin);
  makeFilms();

  const workspace = await api.post(`${origin}/api/workspaces`, {
    data: { name: `iPhone-Video ${Date.now().toString(36)}` },
    headers: { origin },
  });
  expect(workspace.status(), await workspace.text()).toBe(201);
  workspaceId = ((await workspace.json()) as { id: string }).id;
  recordWorkspace(workspaceId);

  const created = await api.post(`${origin}/api/workspaces/${workspaceId}/documents`, {
    data: { title: 'Videos vom iPhone', type: 'PAGE' },
    headers: { origin },
  });
  expect(created.status(), await created.text()).toBe(201);
  documentId = ((await created.json()) as { id: string }).id;
});

test.afterAll(async () => {
  await api.dispose();
  await anonymousApi.dispose();
  rmSync(directory, { recursive: true, force: true });
});

/** The part of `HTMLVideoElement` this file touches; the e2e project has no DOM types. */
interface Player {
  duration: number;
  currentTime: number;
  muted: boolean;
  seeking: boolean;
  readyState: number;
  videoWidth: number;
}

async function openPage(page: Page): Promise<void> {
  await page.goto(`/arbeitsbereich/${workspaceId}/seite/${documentId}`);
  await expect(page.getByTestId('editor-surface')).toBeVisible({ timeout: 60_000 });
}

/** Waits for the film's length, seeks near its end and waits until it plays there. */
async function seekNearEnd(video: Locator): Promise<void> {
  await expect
    .poll(() => video.evaluate((element) => (element as unknown as Player).duration), {
      timeout: 30_000,
    })
    .toBeGreaterThan(19);
  // Seek inside the poll: the editor may rebuild the block once the
  // collaboration session has synced, and a new player starts at zero.
  await expect
    .poll(
      () =>
        video.evaluate((element) => {
          const player = element as unknown as Player;
          player.muted = true;
          if (player.currentTime < 17 && !player.seeking) player.currentTime = 18;
          return (
            !player.seeking &&
            player.readyState >= 2 &&
            player.currentTime > 17 &&
            player.videoWidth > 0
          );
        }),
      { timeout: 30_000, intervals: [500, 1_000, 2_000] },
    )
    .toBe(true);
}

test.describe('a video from an iPhone', () => {
  test.describe.configure({ mode: 'serial', timeout: 180_000 });
  test.use({
    storageState: storageStatePath('johanna'),
    httpCredentials: BASIC_AUTH_CREDENTIALS,
  });

  test('is accepted over REST as QuickTime and answers a range', async () => {
    const film = readFileSync(films.small);
    const { attachment } = await uploadOverRest('IMG_0001.MOV', film);
    expect(attachment.mimeType).toBe('video/quicktime');
    expect(attachment.byteSize).toBe(film.byteLength);

    const part = await api.get(`${origin}/api/attachments/${attachment.id}/download`, {
      headers: { range: 'bytes=0-99' },
    });
    expect(part.status()).toBe(206);
    expect(part.headers()['content-type']).toBe('video/quicktime');
    expect(Buffer.compare(await part.body(), film.subarray(0, 100))).toBe(0);
  });

  test('is refused when only its name says it is a video', async () => {
    const upload = await api.post(`${origin}/api/workspaces/${workspaceId}/attachments`, {
      multipart: {
        file: {
          name: 'IMG_0005.MOV',
          mimeType: 'video/quicktime',
          buffer: Buffer.from('Das ist kein Film, nur ein Text mit falscher Endung.\n'),
        },
        documentId,
      },
      headers: { origin },
    });
    expect(upload.status()).toBe(415);
    expect(((await upload.json()) as { code: string }).code).toBe('unsupported_media_type');
  });

  test('arrives through an MCP upload ticket', async () => {
    const token = await api.post(`${origin}/api/me/api-tokens`, {
      data: {
        name: `iPhone-Video ${Date.now().toString(36)}`,
        scopes: ['read', 'write'],
        expiresInDays: 1,
      },
      headers: { origin },
    });
    expect(token.status(), await token.text()).toBe(201);
    const { secret, token: created } = (await token.json()) as {
      secret: string;
      token: { id: string };
    };
    try {
      let uploadUrl: string | null = null;
      // A mutating tool may ask for the same call again as its confirmation.
      for (let attempt = 0; attempt < 2 && uploadUrl === null; attempt += 1) {
        const response = await anonymousApi.post(`${origin}/api/mcp`, {
          headers: { authorization: `Bearer ${secret}` },
          data: {
            jsonrpc: '2.0',
            id: attempt + 1,
            method: 'tools/call',
            params: {
              name: 'exo_attachment_upload_ticket',
              arguments: { workspaceId, documentId },
            },
          },
        });
        expect(response.status(), await response.text()).toBe(200);
        const { result } = (await response.json()) as {
          result: { structuredContent?: { uploadUrl?: string }; isError?: boolean };
        };
        expect(result.isError ?? false).toBe(false);
        uploadUrl = result.structuredContent?.uploadUrl ?? null;
      }
      expect(uploadUrl).not.toBeNull();

      // What the tool tells the agent's script to do: `curl -F file=@…`.
      const redeemed = await anonymousApi.post(uploadUrl!, {
        multipart: {
          file: {
            name: 'IMG_0006.MOV',
            mimeType: 'application/octet-stream',
            buffer: readFileSync(films.small),
          },
        },
      });
      expect(redeemed.status(), await redeemed.text()).toBe(201);
      const { attachment } = (await redeemed.json()) as Uploaded;
      expect(attachment.mimeType).toBe('video/quicktime');
      expect(attachment.filename).toBe('IMG_0006.MOV');
    } finally {
      await api.delete(`${origin}/api/me/api-tokens/${created.id}`, { headers: { origin } });
    }
  });

  test('goes into the video block from the editor in parts, plays and seeks', async ({ page }) => {
    await openPage(page);
    await page.getByTestId('editor-surface').click();
    await page.keyboard.type('/video');
    await expect(page.getByTestId('slash-option-video')).toBeVisible();
    await page.getByTestId('slash-option-video').click();

    const completed = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/api\/large-uploads\/[^/]+\/complete$/.test(response.url()),
      { timeout: 120_000 },
    );
    await page.setInputFiles('[data-testid="block-file-input"]', films.large);
    const answer = await completed;
    expect(answer.ok(), await answer.text()).toBe(true);
    const { attachment } = (await answer.json()) as Uploaded;
    expect(attachment.mimeType).toBe('video/quicktime');

    const statuses: number[] = [];
    page.on('response', (response) => {
      if (response.url().includes(`/api/attachments/${attachment.id}/download`)) {
        statuses.push(response.status());
      }
    });
    const figure = page.locator('figure[data-media="video"]');
    const video = figure.locator('video');
    await expect(video).toHaveAttribute('src', `/api/attachments/${attachment.id}/download`, {
      timeout: 60_000,
    });
    await seekNearEnd(video);
    expect(statuses).toContain(206);
    // A film that plays is left alone.
    await expect(figure.locator('.exocortex-video-notice')).toHaveCount(0);
  });

  test('says so, with a download, where the browser cannot show the film', async ({ page }) => {
    const hevc = (await uploadOverRest('IMG_0003.MOV', readFileSync(films.hevc))).attachment;
    const mjpeg = (await uploadOverRest('IMG_0004.MOV', readFileSync(films.mjpeg))).attachment;
    await writePage(
      `:::video /api/attachments/${hevc.id}/download IMG_0003.MOV\n:::\n\n` +
        `:::video /api/attachments/${mjpeg.id}/download IMG_0004.MOV\n:::\n`,
    );
    await openPage(page);
    const blocks = page.locator('figure[data-media="video"]');
    await expect(blocks).toHaveCount(2, { timeout: 60_000 });

    // Nothing of a Motion JPEG `.mov` plays anywhere: the player gives way to
    // the notice and its download.
    const unplayable = blocks.nth(1);
    await expect(unplayable).toHaveAttribute('data-playback', 'unplayable', { timeout: 30_000 });
    await expect(unplayable.locator('video')).toBeHidden();
    const notice = unplayable.locator('.exocortex-video-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('kann dein Browser nicht abspielen');
    await expect(notice.getByRole('link', { name: 'Herunterladen' })).toHaveAttribute(
      'href',
      `/api/attachments/${mjpeg.id}/download?direct=1`,
    );

    // HEVC depends on the platform's decoder. Whichever way it goes, there is
    // never a silent black field: either a picture, or the notice beside the
    // sound.
    const hevcBlock = blocks.nth(0);
    await expect
      .poll(
        async () => {
          if ((await hevcBlock.getAttribute('data-playback')) === 'soundOnly') return 'notice';
          const width = await hevcBlock
            .locator('video')
            .evaluate((element) => (element as unknown as Player).videoWidth);
          return width > 0 ? 'picture' : 'waiting';
        },
        { timeout: 30_000 },
      )
      .not.toBe('waiting');
    if ((await hevcBlock.getAttribute('data-playback')) === 'soundOnly') {
      await expect(hevcBlock.locator('video')).toBeVisible();
      await expect(hevcBlock.locator('.exocortex-video-notice')).toContainText('nur den Ton');
    }
  });
});
