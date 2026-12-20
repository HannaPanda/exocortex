import { defineConfig } from 'vitest/config';

/**
 * The root suite holds what belongs to the repository rather than a package:
 * `scripts/gates.test.ts`, which runs the deploy gates against the real
 * repository, the arithmetic of the typecheck budget, the host's alert
 * scripts against a stand-in API (`scripts/notify-lib.test.ts`), the
 * forwarded address in every location of the nginx configurations
 * (`scripts/nginx-proxy-headers.test.ts`), the review gate of `deploy.sh`
 * against a stand-in for `claude` (`scripts/review.test.ts`), the Claude
 * Code guard of this host with its wait helper (`scripts/claude-guard.test.ts`),
 * and the push hook against a throwaway remote (`scripts/pre-push-hook.test.ts`).
 *
 * It is separate from the per-package suites because it is not about any one
 * package -- it is about the repository as a whole -- and because it is slow in
 * a way unit tests should never be: each case shells out to a gate, and the
 * migration gate starts a Postgres container.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['scripts/**/*.test.ts'],
    // Serial. Several cases write a probe file into the working tree and remove
    // it again; two of them running at once would see each other's probes.
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 180_000,
  },
});
