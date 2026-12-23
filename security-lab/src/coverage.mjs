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
 * `stage` says when the lab itself covers the class: 1 is the HTTP suite, 3
 * the dynamic part: the browser cases of stage 3a, and since stage 3b the
 * controlled name server (#178), the container broker (#180, a host check
 * like the isolation's, `scripts/sandbox-check.mjs`) and the injection
 * cases.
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
    id: 'xss',
    title: 'Stored content stays content in the browser (titles, text, import, comments, links)',
    stage: 3,
    lab: ['xss.browser.spec.ts'],
    elsewhere: [
      'packages/editor/src/markdown/markdown.test.ts',
      'packages/editor/src/markdown/chat-render.test.ts',
      'packages/editor/src/link-target.test.ts',
    ],
  },
  {
    id: 'csrf',
    title: 'A session cookie writes only for the deployment’s own pages (CSRF)',
    stage: 3,
    lab: ['csrf.spec.ts', 'csrf.browser.spec.ts'],
    elsewhere: ['apps/api/src/auth/request-origin.test.ts'],
  },
  {
    id: 'browser-session',
    title: 'An open tab after signing out and after a withdrawn grant',
    stage: 3,
    lab: ['session.browser.spec.ts'],
    elsewhere: [
      'apps/api/src/realtime/realtime.revocation.integration.test.ts',
      'apps/collaboration/src/collaboration.integration.test.ts',
    ],
  },
  {
    id: 'injection',
    title: 'Foreign text makes the built-in AI change nothing (ADR-030, ADR-096, ADR-107)',
    stage: 3,
    lab: ['injection.spec.ts'],
    elsewhere: [
      'packages/contracts/src/ai-trust.test.ts',
      'packages/contracts/src/ai-autonomy.test.ts',
      'apps/worker/src/tool-runner.test.ts',
      'apps/worker/src/external-tool-call.test.ts',
    ],
  },
  {
    id: 'own-key',
    title: 'The installation’s key pays for nothing where it may not (ADR-156)',
    stage: 1,
    lab: ['own-key.spec.ts'],
    elsewhere: [
      'packages/contracts/src/inference-policies.test.ts',
      'apps/worker/src/no-deployment-key.integration.test.ts',
    ],
  },
  {
    id: 'telegram',
    title:
      '#211: a linked Telegram chat widens nothing (webhook, senders, run rights, foreign text, approvals, approval buttons, files, voice messages, drawn pictures, unlinking, notify scope)',
    stage: 3,
    lab: ['telegram.spec.ts'],
    elsewhere: [
      'apps/api/src/channels/telegram-update.test.ts',
      'apps/api/src/channels/telegram-webhook.service.test.ts',
      'apps/api/src/channels/channel-links.service.test.ts',
      'apps/api/src/channels/channel-approvals.service.test.ts',
      'packages/contracts/src/channel-approvals.test.ts',
      'apps/api/src/attention/attention-approvals.test.ts',
      'apps/api/src/me/notification-preferences.service.test.ts',
      'apps/worker/src/channels/inbound.test.ts',
      'apps/worker/src/channels/delivery.test.ts',
      'apps/worker/src/channels/telegram-api.test.ts',
      'packages/logger/src/logger.test.ts',
      'apps/worker/src/channels/channels.integration.test.ts',
      'apps/worker/src/channels/notices.integration.test.ts',
      'packages/mcp-tools/src/tools/channels.test.ts',
      'packages/auth/src/api-token.test.ts',
      'apps/api/src/ai/transcription.service.test.ts',
      'apps/api/src/attention/attention-transition.test.ts',
      'apps/worker/src/transcription/transcribe.test.ts',
      'packages/contracts/src/transcription.test.ts',
    ],
  },
  {
    id: 'issue-177',
    title: '#177: an SVG is never active under the application origin',
    stage: 1,
    lab: ['regressions.spec.ts', 'svg.browser.spec.ts'],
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
    title:
      '#178 and webhooks: the address check holds across a DNS change, a redirect and every spelling',
    stage: 3,
    lab: ['ssrf.spec.ts'],
    elsewhere: [
      'packages/ai/src/public-address.test.ts',
      'apps/api/src/attachments/remote-file.test.ts',
    ],
  },
  {
    id: 'issue-180',
    title:
      '#180: the LaTeX container runs unprivileged, read-only and offline, and TeX stays inside',
    stage: 3,
    lab: ['scripts/sandbox-check.mjs'],
    elsewhere: [
      'packages/sandbox/src/broker.test.ts',
      'apps/worker/src/processors/container-sandbox.integration.test.ts',
    ],
  },
];

/**
 * The static checks of stage 2, each with what it guards and the gate or test
 * it complements, so the report can say why a rule exists and nobody adds a
 * second gate for a question one already answers. `coverage.test.ts` holds
 * this list and the rule files to each other: a project rule or custom check
 * without an entry, or an entry without its rule, is red.
 *
 * @typedef {object} StaticCheck
 * @property {string} id
 * @property {'semgrep' | 'trivy'} tool
 * @property {string} title
 * @property {string[]} complements  repository-relative files
 */

/** @type {readonly StaticCheck[]} */
export const STATIC_COVERAGE = [
  {
    id: 'exo-prisma-outside-database',
    tool: 'semgrep',
    title: 'The Prisma client and the Postgres driver stay in packages/database',
    complements: ['scripts/check-dependency-boundaries.mjs'],
  },
  {
    id: 'exo-database-outside-server',
    tool: 'semgrep',
    title: '@exocortex/database only in the API, collaboration, worker and auth',
    complements: ['scripts/dependency-graph.mjs', 'scripts/check-dependency-boundaries.mjs'],
  },
  {
    id: 'exo-raw-sql-unsafe-interpolated',
    tool: 'semgrep',
    title: 'No value built into $queryRawUnsafe or $executeRawUnsafe',
    complements: [],
  },
  {
    id: 'exo-prisma-raw-interpolated',
    tool: 'semgrep',
    title: 'Every Prisma.raw fragment comes from a closed list',
    complements: ['packages/database/src/database-query.test.ts'],
  },
  {
    id: 'exo-fetch-from-request',
    tool: 'semgrep',
    title: 'No address from a request fetched without the address check (ADR-033, ADR-086)',
    complements: ['packages/ai/src/public-address.test.ts', 'packages/ai/src/mcp-client.test.ts'],
  },
  {
    id: 'exo-server-fetch-dynamic-url',
    tool: 'semgrep',
    title: 'Every server-side fetch of a computed address is accounted for',
    complements: ['packages/ai/src/mcp-client.test.ts'],
  },
  {
    id: 'exo-html-sink-unsanitized',
    tool: 'semgrep',
    title: 'No markup into the DOM without a sanitizer',
    complements: ['packages/editor/src/markdown/chat-render.test.ts'],
  },
  {
    id: 'exo-secret-in-log',
    tool: 'semgrep',
    title: 'No credential in a log call',
    complements: ['packages/logger/src/logger.test.ts'],
  },
  {
    id: 'exo-public-route',
    tool: 'semgrep',
    title: 'Every route outside SessionGuard is named and reasoned',
    complements: ['apps/api/src/auth/session.guard.integration.test.ts'],
  },
  {
    id: 'exo-route-outside-guards',
    tool: 'semgrep',
    title: 'No route mounted on Fastify past the guards without its own check',
    complements: [],
  },
  {
    id: 'exo-controller-outside-api',
    tool: 'semgrep',
    title: 'HTTP controllers only in the API',
    complements: [],
  },
  {
    id: 'exo-docker-socket-outside-sandbox',
    tool: 'semgrep',
    title: 'The Docker socket only in the container broker (ADR-081)',
    complements: ['packages/sandbox/src/broker.test.ts'],
  },
  {
    id: 'exo-regexp-not-linear',
    tool: 'semgrep',
    title: 'A pattern built at run time goes through the linear-time helper',
    complements: ['packages/contracts/src/linear-pattern.test.ts'],
  },
  ...[
    ['EXO-COMPOSE-001', 'No privileged container'],
    ['EXO-COMPOSE-002', 'No Docker or containerd socket in a compose service'],
    ['EXO-COMPOSE-003', 'Ports only on the loopback address'],
    ['EXO-COMPOSE-004', 'No namespace shared with the host'],
    ['EXO-COMPOSE-005', 'No capability that amounts to root'],
    ['EXO-COMPOSE-006', 'Seccomp, AppArmor and SELinux stay on'],
    ['EXO-COMPOSE-007', 'No sensitive host directory mounted'],
  ].map(([id, title]) => ({
    id,
    tool: /** @type {const} */ ('trivy'),
    title,
    complements: ['security-lab/src/compose-budget.test.ts'],
  })),
  ...[
    ['EXO-UNIT-001', 'No long-running service as root'],
    ['EXO-UNIT-002', 'The four application units keep their hardening (ADR-082)'],
    ['EXO-UNIT-003', 'The docker group only for the container broker (ADR-081)'],
    ['EXO-UNIT-004', 'The container broker keeps its confinement (ADR-081)'],
    ['EXO-UNIT-005', 'Every service sets NoNewPrivileges'],
    ['EXO-UNIT-006', 'Every root oneshot is visible'],
  ].map(([id, title]) => ({
    id,
    tool: /** @type {const} */ ('trivy'),
    title,
    complements: ['scripts/deploy.sh'],
  })),
];
