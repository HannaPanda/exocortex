import { defineConfig, devices } from '@playwright/test';

import { BASIC_AUTH_CREDENTIALS } from './support/basic-auth';
import { loadRepositoryEnv } from './support/env';

loadRepositoryEnv();

/**
 * Takes the screenshots in the README (issue #190) from a running deployment.
 *
 * Not a test and not part of any gate: it is run by hand when the interface
 * has changed enough that the pictures no longer show it, and every picture it
 * writes is looked at by a person before it is committed. The recipe, the
 * throwaway account it needs and the clean-up afterwards are in
 * `docs/local-development.md` under "README screenshots".
 *
 * Separate from `playwright.config.ts` because it shares nothing with the
 * suite: no seeded accounts, no global setup and teardown, its own account in
 * a workspace of its own, and an English browser.
 */
const baseURL = process.env.E2E_BASE_URL ?? 'https://exocortex.app';

export default defineConfig({
  testDir: './readme',
  // One AI answer is waited for; everything else is quick.
  timeout: 600_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL,
    httpCredentials: BASIC_AUTH_CREDENTIALS,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    locale: 'en-US',
    timezoneId: 'Europe/Berlin',
    colorScheme: 'light',
    reducedMotion: 'reduce',
  },
  projects: [
    {
      name: 'chromium',
      // 1280 × 800 CSS pixels at 1.25 make pictures 1600 pixels wide: sharp
      // enough to read on GitHub, small enough to keep the README light.
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1.25,
      },
    },
  ],
});
