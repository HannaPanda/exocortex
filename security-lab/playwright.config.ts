import { defineConfig, devices } from '@playwright/test';

import { LAB_ORIGIN } from './src/lab-constants.mjs';

/**
 * The lab's suite (issue #181), run by `lab.sh test` inside the runner
 * container, which shares the application's network namespace. Never against
 * a deployment: the origin is fixed to the lab's own, and there is no variable
 * to point it elsewhere.
 *
 * Two projects, independent of each other (a red HTTP case does not keep the
 * browser cases from running), each in file order:
 *
 *   http     HTTP and WebSocket cases (`*.spec.ts`), stage 1
 *   browser  the cases only a real browser can decide (`*.browser.spec.ts`):
 *            whether markup runs, which cookies a foreign page's request
 *            carries, what an open tab still reaches. Stage 3a. Chromium from
 *            the runner's own image, against the web build made for the lab's
 *            origin (`scripts/build-web.mjs`).
 */
const reportDir = process.env.LAB_REPORT_DIR ?? '/tmp/security-lab-reports';

export default defineConfig({
  testDir: './suite',
  globalSetup: './suite/global-setup.ts',
  // The checkout is mounted read-only in the runner; nothing may be written
  // beside the specs.
  outputDir: '/tmp/security-lab-results',
  // One worker, in order: the revocation cases withdraw things the others
  // rely on, and the shared host is not the place for parallel load.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: true,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [
    ['list'],
    ['junit', { outputFile: `${reportDir}/suite.junit.xml` }],
    ['json', { outputFile: `${reportDir}/suite.json` }],
  ],
  use: { baseURL: LAB_ORIGIN },
  projects: [
    {
      name: 'http',
      testMatch: /.*\.spec\.ts$/,
      testIgnore: /.*\.browser\.spec\.ts$/,
    },
    {
      name: 'browser',
      testMatch: /.*\.browser\.spec\.ts$/,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: LAB_ORIGIN,
        // German, as the cast's accounts are; the cases read no visible text
        // where an attribute or a status says the same.
        locale: 'de-DE',
        // No trace, video or screenshot: they would carry the synthetic
        // sessions into the report directory, which outlives the lab.
        trace: 'off',
        video: 'off',
        screenshot: 'off',
        launchOptions: {
          // The runner has no route out; a browser that tried one would only
          // wait for a timeout. Every request it makes goes to the lab.
          args: ['--disable-background-networking', '--disable-component-update'],
        },
      },
    },
  ],
});
