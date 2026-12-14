import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type APIRequestContext, type Browser, expect, type Page, test } from '@playwright/test';

import { BASIC_AUTH_CREDENTIALS } from '../support/basic-auth';
import { recordWorkspace } from '../support/created-workspaces';
import { apiSignIn, requireSeedCredentials, SEED_USERS } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

/**
 * A private video on a page, played, sought and handed to one person
 * (issue #272, step 4, ADR-126).
 *
 * The film is made here with ffmpeg (WebM, because Playwright's Chromium has
 * no H.264), twenty seconds of a test pattern with its index at the end, so a
 * player has to ask for the end of the file before it can seek at all. The
 * workspace is a throwaway one the teardown removes, and with it the file.
 */
let johannaApi: APIRequestContext;
let stefanApi: APIRequestContext;
let anonymousApi: APIRequestContext;
let origin: string;
let workspaceId: string;
let documentId: string;
let attachmentId: string;
let film: Buffer;

function makeFilm(): Buffer {
  const directory = mkdtempSync(join(tmpdir(), 'exo-video-'));
  try {
    const path = join(directory, 'film.webm');
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=20:size=320x240:rate=25',
      '-c:v',
      'libvpx',
      '-b:v',
      '300k',
      '-y',
      path,
    ]);
    return readFileSync(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test.beforeAll(async ({ playwright, baseURL }) => {
  requireSeedCredentials();
  origin = baseURL as string;
  const httpCredentials = BASIC_AUTH_CREDENTIALS;
  johannaApi = await playwright.request.newContext({ httpCredentials });
  stefanApi = await playwright.request.newContext({ httpCredentials });
  anonymousApi = await playwright.request.newContext({ httpCredentials });
  await apiSignIn(johannaApi, 'johanna', origin);
  await apiSignIn(stefanApi, 'stefan', origin);

  film = makeFilm();

  const workspace = await johannaApi.post(`${origin}/api/workspaces`, {
    data: { name: `Video ${Date.now().toString(36)}` },
    headers: { origin },
  });
  expect(workspace.status(), await workspace.text()).toBe(201);
  workspaceId = ((await workspace.json()) as { id: string }).id;
  recordWorkspace(workspaceId);

  const created = await johannaApi.post(`${origin}/api/workspaces/${workspaceId}/documents`, {
    data: { title: 'Privates Video', type: 'PAGE' },
    headers: { origin },
  });
  expect(created.status(), await created.text()).toBe(201);
  documentId = ((await created.json()) as { id: string }).id;

  const upload = await johannaApi.post(`${origin}/api/workspaces/${workspaceId}/attachments`, {
    multipart: {
      file: { name: 'Film mit Ü.webm', mimeType: 'video/webm', buffer: film },
      documentId,
    },
    headers: { origin },
  });
  expect(upload.status(), await upload.text()).toBe(201);
  const uploaded = (await upload.json()) as { attachment: { id: string; mimeType: string } };
  expect(uploaded.attachment.mimeType).toBe('video/webm');
  attachmentId = uploaded.attachment.id;

  const written = await johannaApi.post(`${origin}/api/documents/${documentId}/content`, {
    data: {
      markdown: `:::video /api/attachments/${attachmentId}/download film.webm\n:::\n`,
      mode: 'replace',
    },
    headers: { origin },
  });
  expect(written.ok(), await written.text()).toBe(true);
});

test.afterAll(async () => {
  await johannaApi.dispose();
  await stefanApi.dispose();
  await anonymousApi.dispose();
});

/** The part of `HTMLVideoElement` this file touches; the e2e project has no DOM types. */
interface Player {
  duration: number;
  currentTime: number;
  muted: boolean;
  seeking: boolean;
  readyState: number;
}

function downloadPath(): string {
  return `${origin}/api/attachments/${attachmentId}/download`;
}

/**
 * Opens `path`, waits for the player to know the film's length, seeks to
 * near its end and waits until it can play there. Returns the statuses of
 * every answer the film's address gave, so the caller can see the ranges.
 */
async function playAndSeek(page: Page, path: string): Promise<number[]> {
  const statuses: number[] = [];
  page.on('response', (response) => {
    if (response.url().includes(`/api/attachments/${attachmentId}/download`)) {
      statuses.push(response.status());
    }
  });
  await page.goto(path);
  const video = page.locator('figure[data-media="video"] video');
  await expect(video).toBeVisible({ timeout: 60_000 });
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
          return !player.seeking && player.readyState >= 2 && player.currentTime > 17;
        }),
      { timeout: 30_000, intervals: [500, 1_000, 2_000] },
    )
    .toBe(true);
  return statuses;
}

async function asStefan<T>(browser: Browser, run: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext({
    storageState: storageStatePath('stefan'),
    httpCredentials: BASIC_AUTH_CREDENTIALS,
  });
  try {
    return await run(await context.newPage());
  } finally {
    await context.close();
  }
}

test.describe('a private video', () => {
  test.describe.configure({ mode: 'serial', timeout: 180_000 });

  test('answers a range request with exactly those bytes', async () => {
    const whole = await johannaApi.get(downloadPath());
    expect(whole.status()).toBe(200);
    expect(whole.headers()['accept-ranges']).toBe('bytes');
    expect(Number(whole.headers()['content-length'])).toBe(film.byteLength);

    const size = film.byteLength;
    const tail = await johannaApi.get(downloadPath(), { headers: { range: 'bytes=-1000' } });
    expect(tail.status()).toBe(206);
    expect(tail.headers()['content-range']).toBe(
      `bytes ${String(size - 1000)}-${String(size - 1)}/${String(size)}`,
    );
    expect(Buffer.compare(await tail.body(), film.subarray(size - 1000))).toBe(0);

    const past = await johannaApi.get(downloadPath(), {
      headers: { range: `bytes=${String(size)}-` },
    });
    expect(past.status()).toBe(416);
    expect(past.headers()['content-range']).toBe(`bytes */${String(size)}`);
  });

  test('plays and seeks on its own page', async ({ browser }) => {
    const context = await browser.newContext({
      storageState: storageStatePath('johanna'),
      httpCredentials: BASIC_AUTH_CREDENTIALS,
    });
    try {
      const statuses = await playAndSeek(
        await context.newPage(),
        `/arbeitsbereich/${workspaceId}/seite/${documentId}`,
      );
      expect(statuses).toContain(206);
    } finally {
      await context.close();
    }
  });

  test('is saved straight from the storage through a short-lived signed address', async () => {
    const redirect = await johannaApi.get(`${downloadPath()}?direct=1`, { maxRedirects: 0 });
    expect(redirect.status()).toBe(302);
    expect(redirect.headers()['cache-control']).toBe('no-store');
    const location = redirect.headers().location ?? '';
    // Not this origin: the bytes come from the storage, not through the API.
    expect(new URL(location).origin).not.toBe(new URL(origin).origin);
    const saved = await anonymousApi.get(location);
    expect(saved.status()).toBe(200);
    expect(saved.headers()['content-disposition']).toMatch(/^attachment; /);
    expect(saved.headers()['content-type']).toBe('video/webm');
    expect(saved.headers()['cache-control']).toBe('private, no-store');
    expect(Buffer.compare(await saved.body(), film)).toBe(0);

    const answer = await johannaApi.get(`${origin}/api/attachments/${attachmentId}/download-url`);
    expect(answer.status(), await answer.text()).toBe(200);
    const signed = (await answer.json()) as { url: string; expiresAt: string; byteSize: number };
    expect(signed.byteSize).toBe(film.byteLength);
    const lifetime = Date.parse(signed.expiresAt) - Date.now();
    expect(lifetime).toBeGreaterThan(0);
    expect(lifetime).toBeLessThanOrEqual(300_000);
    // The storage answers a range itself.
    const part = await anonymousApi.get(signed.url, { headers: { range: 'bytes=0-99' } });
    expect(part.status()).toBe(206);
    expect(Buffer.compare(await part.body(), film.subarray(0, 100))).toBe(0);
  });

  test("downloads from the storage when a file block's link is clicked", async ({ browser }) => {
    const written = await johannaApi.post(`${origin}/api/documents/${documentId}/content`, {
      data: {
        markdown:
          `:::video /api/attachments/${attachmentId}/download film.webm\n:::\n\n` +
          `:::file /api/attachments/${attachmentId}/download film.webm\n:::\n`,
        mode: 'replace',
      },
      headers: { origin },
    });
    expect(written.ok(), await written.text()).toBe(true);

    const context = await browser.newContext({
      storageState: storageStatePath('johanna'),
      httpCredentials: BASIC_AUTH_CREDENTIALS,
      acceptDownloads: true,
    });
    try {
      const page = await context.newPage();
      await page.goto(`/arbeitsbereich/${workspaceId}/seite/${documentId}`);
      const link = page.locator('figure[data-media="fileAttachment"] a');
      await expect(link).toHaveAttribute(
        'href',
        `/api/attachments/${attachmentId}/download?direct=1`,
        { timeout: 60_000 },
      );
      const download = page.waitForEvent('download');
      await link.click();
      const saved = await download;
      // The name with its umlaut is the storage's answer (RFC 5987); the API
      // route would have sent the ASCII fallback, so this is the direct path.
      expect(saved.suggestedFilename()).toBe('Film mit Ü.webm');
      const path = await saved.path();
      expect(Buffer.compare(readFileSync(path), film)).toBe(0);
    } finally {
      await context.close();
    }
  });

  test('is refused to anyone it was not handed to', async () => {
    expect((await anonymousApi.get(downloadPath())).status()).toBe(401);
    const stranger = await stefanApi.get(downloadPath(), { headers: { range: 'bytes=0-99' } });
    expect([403, 404]).toContain(stranger.status());
    const url = `${origin}/api/attachments/${attachmentId}/download-url`;
    expect((await anonymousApi.get(url)).status()).toBe(401);
    expect([403, 404]).toContain((await stefanApi.get(url)).status());
    const direct = await stefanApi.get(`${downloadPath()}?direct=1`, { maxRedirects: 0 });
    expect([403, 404]).toContain(direct.status());
  });

  test('plays for the person the page is shared with, and stops with the grant', async ({
    browser,
  }) => {
    const granted = await johannaApi.post(`${origin}/api/documents/${documentId}/shares`, {
      data: {
        kind: 'USER',
        email: SEED_USERS.stefan.email,
        permission: 'READ',
        scope: 'PAGE_ONLY',
      },
      headers: { origin },
    });
    expect(granted.status(), await granted.text()).toBe(201);
    const shareId = ((await granted.json()) as { share: { id: string } }).share.id;

    const statuses = await asStefan(browser, (page) => playAndSeek(page, `/geteilt/${documentId}`));
    expect(statuses).toContain(206);
    const range = await stefanApi.get(downloadPath(), { headers: { range: 'bytes=0-99' } });
    expect(range.status()).toBe(206);
    const address = await stefanApi.get(`${origin}/api/attachments/${attachmentId}/download-url`);
    expect(address.status()).toBe(200);

    const revoked = await johannaApi.delete(`${origin}/api/shares/${shareId}`, {
      headers: { origin },
    });
    expect(revoked.status()).toBe(200);

    // The very next range request is refused: each one is authorized anew.
    const after = await stefanApi.get(downloadPath(), { headers: { range: 'bytes=100-199' } });
    expect([403, 404]).toContain(after.status());
    // And no new signed address: what one issued before can still do is
    // bounded by its five minutes (ADR-126).
    const again = await stefanApi.get(`${origin}/api/attachments/${attachmentId}/download-url`);
    expect([403, 404]).toContain(again.status());
  });
});
