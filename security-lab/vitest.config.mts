import { defineConfig } from 'vitest/config';

/**
 * The lab's own unit tests: the pieces that decide something without the lab
 * running (the memory budget, the configuration it generates, the coverage
 * map). They run in `pnpm test:unit` like every other workspace's. The suite
 * against the running lab is Playwright's (`playwright.config.ts`).
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
