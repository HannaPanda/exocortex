import { expect, type Page, test } from '@playwright/test';

import { AI_RUN_FINISH_TIMEOUT_MS, AI_TEST_TIMEOUT_MS } from '../support/ai-run';
import { requireSeedCredentials } from '../support/fixtures';
import { storageStatePath } from '../support/global-setup';

test.use({ storageState: storageStatePath('johanna') });

test.beforeAll(() => {
  requireSeedCredentials();
});

/**
 * Issue #436: a finished answer is read out, piece after piece, after the
 * person consented. The answer is a real run's; the speech routes are answered
 * here, so no character is paid for and the account's own consent stays as it
 * is.
 */

const TERMS = { provider: 'elevenlabs', model: 'eleven_flash_v2_5', account: 'SYSTEM' };
const conversations: string[] = [];

test.afterEach(async ({ request, baseURL }) => {
  for (const id of conversations.splice(0)) {
    await request.delete(`/api/ai/conversations/${id}/permanent`, {
      headers: { origin: baseURL as string },
    });
  }
});

/** A silent sound of this many milliseconds, as a browser plays it. */
function silence(ms: number): Buffer {
  const samples = 8 * ms;
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + samples, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8_000, 24);
  head.writeUInt32LE(8_000, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write('data', 36);
  head.writeUInt32LE(samples, 40);
  return Buffer.concat([head, Buffer.alloc(samples, 128)]);
}

/** Answers the speech routes; returns the parts asked for. */
async function fakeSpeech(page: Page): Promise<number[]> {
  const asked: number[] = [];
  let consented = false;
  const status = () => ({
    allowed: true,
    terms: TERMS,
    consent: consented ? { ...TERMS, grantedAt: new Date().toISOString() } : null,
    consentCurrent: consented,
    blockedBy: consented ? null : 'consent_required',
    voice: null,
    defaultVoice: { id: 'mockvoicede1', name: 'Mock' },
    telegram: 'on_voice',
    limits: { textMaxChars: 5_000, partMaxChars: 2_500 },
  });
  await page.route('**/api/me/speech', (route) => route.fulfill({ json: status() }));
  await page.route('**/api/me/speech/consent', async (route) => {
    expect(route.request().postDataJSON()).toEqual(TERMS);
    consented = true;
    await route.fulfill({ json: status() });
  });
  await page.route('**/api/ai/speech', async (route) => {
    const { part } = route.request().postDataJSON() as { part: number };
    asked.push(part);
    await route.fulfill({
      headers: { 'x-speech-part': String(part), 'x-speech-parts': '3' },
      contentType: 'audio/wav',
      // The second one is long, so that there is something to stop.
      body: silence(part === 1 ? 20_000 : 200),
    });
  });
  return asked;
}

test('reads an answer out once the person consented, and stops when told to', async ({ page }) => {
  test.setTimeout(AI_TEST_TIMEOUT_MS);
  page.on('response', (response) => {
    if (
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/ai/conversations' &&
      response.ok()
    ) {
      void response
        .json()
        .then((body: { conversation: { id: string } }) => conversations.push(body.conversation.id));
    }
  });
  const asked = await fakeSpeech(page);
  await page.goto('/arbeitsbereich');
  await page.waitForURL(/\/arbeitsbereich\/[a-z0-9]+$/, { timeout: 60_000 });
  const field = page.getByTestId('chat-start-input');
  await expect(field).toBeVisible({ timeout: 30_000 });
  await field.fill('Antworte nur mit dem Wort: Vorgelesen');
  await field.press('Enter');

  const button = page.getByTestId('chat-read-aloud').last();
  await expect(button).toBeVisible({ timeout: AI_RUN_FINISH_TIMEOUT_MS });
  await button.click();
  // Nothing is sent before the consent.
  await expect(page.getByTestId('speech-consent-dialog')).toContainText(TERMS.model);
  expect(asked).toEqual([]);
  await page.getByTestId('speech-consent-grant').click();

  // The first piece ends by itself, the second plays, the third is only fetched ahead.
  await expect.poll(() => asked).toEqual([0, 1, 2]);
  await expect(button).toHaveAttribute('data-state', 'playing');
  await button.click();
  await expect(button).toHaveAttribute('data-state', 'idle');
  expect(asked).toEqual([0, 1, 2]);
});
