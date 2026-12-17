import { defineConfig } from '@playwright/test';

import { LAB_ORIGIN } from './src/lab-constants.mjs';

/**
 * The lab's suite (issue #181): HTTP and WebSocket cases against the lab,
 * run by `lab.sh test` inside the runner container, which shares the
 * application's network namespace. Never against a deployment: the origin is
 * fixed to the lab's own, and there is no variable to point it elsewhere.
 *
 * No browser yet. The browser cases (XSS, CSRF, sessions in a real page) are
 * stage 3 of the issue and will be a project of their own here.
 */
const reportDir = process.env.LAB_REPORT_DIR ?? '/tmp/security-lab-reports';

export default defineConfig({
  testDir: './suite',
  testMatch: /.*\.spec\.ts$/,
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
});
