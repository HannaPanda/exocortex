/**
 * Which class of security property the lab tests, where, and where it is
 * already tested at service level (issue #181).
 *
 * The lab does not repeat the integration tests: those call the services with
 * a real database, and they run on every `build.sh --full-tests`. What the
 * lab adds is the whole path a request takes -- nginx, the guards, the token
 * scopes, the sockets, the processes as they are deployed -- so each class
 * names both halves, and the report prints them side by side. A unit test
 * (`coverage.test.ts`) holds every path here to a file that exists.
 *
 * `stage` says when the lab itself covers the class: 1 is this suite, 3 the
 * dynamic release suite still to come (browser, controlled DNS, the sandbox).
 */

/**
 * @typedef {object} CoverageClass
 * @property {string} id
 * @property {string} title
 * @property {1 | 3} stage
 * @property {string[]} lab          spec files under security-lab/suite
 * @property {string[]} elsewhere    tests that already cover it, repository-relative
 */

/** @type {readonly CoverageClass[]} */
export const COVERAGE = [
  {
    id: 'isolation',
    title: 'Lab isolation (network, configuration, mounts)',
    stage: 1,
    lab: ['isolation.spec.ts', 'scripts/host-checks.mjs'],
    elsewhere: [],
  },
  {
    id: 'tenant',
    title: 'Cross-tenant access and IDOR',
    stage: 1,
    lab: ['tenant.spec.ts'],
    elsewhere: [
      'apps/api/src/shares/shares.integration.test.ts',
      'apps/api/src/attachments/attachments.service.integration.test.ts',
      'apps/api/src/attachments/page-grant-files.integration.test.ts',
      'apps/api/src/comments/comments.integration.test.ts',
      'apps/api/src/ai/shared-page-chat.integration.test.ts',
      'apps/api/src/ai/conversations.service.integration.test.ts',
      'apps/api/src/me/ai-connections.service.integration.test.ts',
      'apps/worker/src/account-export/account-export.integration.test.ts',
      'e2e/tests/security.spec.ts',
    ],
  },
  {
    id: 'scopes',
    title: 'Token scopes, propose mode, page confinement, MCP over HTTP',
    stage: 1,
    lab: ['scopes.spec.ts'],
    elsewhere: [
      'apps/api/src/auth/token-scope.guard.integration.test.ts',
      'apps/api/src/auth/session.guard.integration.test.ts',
      'apps/api/src/changesets/changesets.integration.test.ts',
    ],
  },
  {
    id: 'revocation',
    title: 'Withdrawing shares, tokens, memberships and sessions',
    stage: 1,
    lab: ['revocation.spec.ts'],
    elsewhere: [
      'apps/api/src/shares/shares.integration.test.ts',
      'apps/api/src/auth/session.guard.integration.test.ts',
      'packages/auth/src/session-options.test.ts',
    ],
  },
  {
    id: 'realtime',
    title: 'Open Socket.IO and Hocuspocus connections after a withdrawal (ADR-029)',
    stage: 1,
    lab: ['realtime.spec.ts'],
    elsewhere: [
      'apps/api/src/realtime/realtime.revocation.integration.test.ts',
      'apps/api/src/realtime/realtime.gateway.test.ts',
      'apps/collaboration/src/collaboration.integration.test.ts',
    ],
  },
  {
    id: 'issue-177',
    title: '#177: an SVG is never active under the application origin',
    stage: 1,
    lab: ['regressions.spec.ts'],
    elsewhere: ['apps/api/src/attachments/file-response-headers.test.ts'],
  },
  {
    id: 'issue-179',
    title: '#179: no file of an archived page through a public link',
    stage: 1,
    lab: ['regressions.spec.ts'],
    elsewhere: ['apps/api/src/shares/shares.integration.test.ts'],
  },
  {
    id: 'issue-178',
    title: '#178: the address check holds across a DNS change',
    stage: 3,
    lab: ['regressions.spec.ts'],
    elsewhere: [
      'packages/ai/src/public-address.test.ts',
      'apps/api/src/attachments/remote-file.test.ts',
    ],
  },
  {
    id: 'issue-180',
    title: '#180: the LaTeX container runs unprivileged and read-only',
    stage: 3,
    lab: ['regressions.spec.ts'],
    elsewhere: [
      'packages/sandbox/src/broker.test.ts',
      'apps/worker/src/processors/container-sandbox.integration.test.ts',
    ],
  },
];
