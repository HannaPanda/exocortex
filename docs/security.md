# Security

Every rule below is enforced on the server. Hidden UI elements are never an
authorization mechanism.

## Where each rule lives

| Rule                                                                                      | Enforced in                                                                                                                                                                                                                                                                                                                                                                                                                            | Verified by                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace access is checked server-side                                                   | `WorkspaceAccessService.requireRole`, `canReadWorkspace`                                                                                                                                                                                                                                                                                                                                                                               | `security.spec.ts` → "a foreign workspace is not readable"                                                                                                                                                                                                                   |
| A shared page hands over nothing around it                                                | `WorkspaceAccessService.visibleDocumentIds`, `visiblePath`, `mayListChildren` (ADR-044)                                                                                                                                                                                                                                                                                                                                                | `shares.integration.test.ts` → "a share hands over the page and nothing around it"                                                                                                                                                                                           |
| A page-scoped token reaches nothing outside its branch                                    | `findRole` fails closed; `requireScopedRole` / `requireRoleAnchoredAt` narrow (ADR-044)                                                                                                                                                                                                                                                                                                                                                | `shares.integration.test.ts` → "a page-scoped token"                                                                                                                                                                                                                         |
| A signed-in app reaches chat, its files and reads outside credentials, account and shares | `appTokenMayRequest` in `TokenScopeGuard`; a reused refresh token or code revokes the device (ADR-138)                                                                                                                                                                                                                                                                                                                                 | `app-oauth.test.ts`, `app-auth.integration.test.ts`                                                                                                                                                                                                                          |
| A public link is read-only and anonymous                                                  | `document_share_public_is_read_only` check constraint; `PublicSharesService` has no write (ADR-044)                                                                                                                                                                                                                                                                                                                                    | `shares.integration.test.ts` → "a public link"                                                                                                                                                                                                                               |
| Document access is checked server-side                                                    | `WorkspaceAccessService.requireDocumentContext`, `canReadDocument`                                                                                                                                                                                                                                                                                                                                                                     | "a document from another workspace is not readable"                                                                                                                                                                                                                          |
| WebSocket subscriptions are checked server-side                                           | `RealtimeGateway.subscribeWorkspace` + `canSubscribeToWorkspaceRoom`                                                                                                                                                                                                                                                                                                                                                                   | `policies.test.ts` → "realtime subscriptions"; unauthenticated sockets are disconnected in `handleConnection`                                                                                                                                                                |
| Hocuspocus access is checked server-side                                                  | `apps/collaboration/src/server.ts` `onAuthenticate`                                                                                                                                                                                                                                                                                                                                                                                    | `collaboration.integration.test.ts` (4 tests)                                                                                                                                                                                                                                |
| Withdrawn access reaches connections that are already open                                | the revocation channel plus the re-authorization sweeps (ADR-029)                                                                                                                                                                                                                                                                                                                                                                      | `collaboration.integration.test.ts` → "withdrawing access from an open connection" (3 tests); `realtime.gateway.test.ts`; `run-event-streams.integration.test.ts` (a run's stream, ADR-139)                                                                                  |
| Foreign text cannot make the built-in AI write                                            | `decideMutation` in `packages/contracts/src/ai-trust.ts`, applied in `apps/worker/src/tool-runner.ts` (ADR-030)                                                                                                                                                                                                                                                                                                                        | `ai-trust.test.ts` (10 tests); `tool-runner.test.ts` → "the tool runner as a trust boundary" (8 tests); the whole path in `security-lab/suite/injection.spec.ts`                                                                                                             |
| A granted page is the only write after foreign text                                       | `decideMutation` with `scope` (loop) and `TokenScopeGuard.grantsPage` (API) over `autonomousWriteTarget`; the grant is written by a person only (ADR-118)                                                                                                                                                                                                                                                                              | `ai-autonomy.test.ts`; `tool-runner.test.ts` → "scoped autonomy"; `token-scope.guard.integration.test.ts` → "scoped autonomy"                                                                                                                                                |
| A granted subtree is read from the tree at every write                                    | `loadAncestorChain` in the loop (`mutationScopeFor`) and in `TokenScopeGuard.grantsPage`; new pages via `autonomousCreateParent`, counted per run; never a page that acts on later runs (`pageGuidesRuns`, issue #425) (ADR-121)                                                                                                                                                                                                       | `ai-autonomy.test.ts` → "granted subtree"; `tool-runner.test.ts` → "granted subtrees"; `token-scope.guard.integration.test.ts` → "granted subtrees"                                                                                                                          |
| Foreign text stays foreign past the run that read it                                      | `AiConversationMessage.untrustedOrigin` read by `noteForeignBeforeFirstTurn`; `WorkItem.foreignOrigins` written from the worker's header on a service token only, read by the report tools and the work item's messages (ADR-121)                                                                                                                                                                                                      | `conversation-compaction.integration.test.ts` → "keeps foreign text foreign"; `work-items.integration.test.ts` → "foreign text in reports"; `session.guard.integration.test.ts` → "foreign-origins header"                                                                   |
| A refusal after foreign text names its real source and only real ways out                 | `ForeignMark` recorded wherever a run is marked, `untrustedRefusalDetail` and `mutationWaysOut` in `packages/contracts/src/ai-foreign-marks.ts`, applied in `tool-gate.ts` and `external-tool-call.ts`; no source text, no foreign name (ADR-030 addendum, issue #428)                                                                                                                                                                 | `ai-foreign-marks.test.ts`; `tool-runner.test.ts` → "the refusal after foreign text"; `carried-foreign.test.ts`; `mutation-refusal.test.ts` (i18n); the whole path in `security-lab/suite/injection.spec.ts`                                                                 |
| A granted write after foreign text is reviewed first                                      | `needsReview` and the reviewer in `tool-gate.ts` / `autonomy-review.ts`: one Jev call without tools, a doubt, an error or a timeout becomes a submitted proposal (ADR-121)                                                                                                                                                                                                                                                             | `autonomy-review.test.ts`                                                                                                                                                                                                                                                    |
| Only the reader's own screened upload is exempt                                           | `attachmentTrustFor` (ADR-096), answered by the API as `trust`; the runner reads `ownScreenedSource` only from that answer                                                                                                                                                                                                                                                                                                             | `ai-trust.test.ts` → "attachmentTrustFor"; `tool-runner.test.ts` → "fences the requester's own screened upload"                                                                                                                                                              |
| A reader's mark lifts the lock for that reader and that content only                      | `ForeignContentMark` with a fingerprint of what a run reads, checked inside `attachmentTrustFor`, `rowsForeignText` and `aiFilledValueForeignText` (`validFileMarks`, `validAppointmentMarks`, `validAiCellMarks`); set at the browser only (`foreign_mark_human_only`), read for the run's requester (issue #430, ADR-096 addendum)                                                                                                   | `foreign-marks.test.ts`; `foreign-marks.integration.test.ts`; `foreign-content.service.integration.test.ts`; `processors.integration.test.ts` → "a picture marked as safe"                                                                                                   |
| A file's text is foreign wherever it is shown                                             | `excerptAttachmentTrust` in the API, `ToolResult.untrustedOrigin` read by the tool runner (ADR-107)                                                                                                                                                                                                                                                                                                                                    | `excerpt-trust.integration.test.ts`; `tool-runner.test.ts` → "fences a snippet cut from a foreign file"                                                                                                                                                                      |
| Stored foreign text stays foreign when read again                                         | `Document.foreignOrigin` on a calendar mirror and `DatabaseAiFillCell.materialOrigin`, read by `rowsForeignText`; the stored `untrustedOrigin` of a chat message; fenced prompt parts named in `SystemPromptResult.foreignOrigins` (issue #425)                                                                                                                                                                                        | `foreign-text.integration.test.ts`; `conversation-source.integration.test.ts` → "foreign text"; `open-page.integration.test.ts` → "an open calendar mirror"; `chats.test.ts`, `database-rows.test.ts` (mcp-tools)                                                            |
| A run of the built-in AI reaches the web only as web research                             | `WEB_REACH_TOOLS` in `apps/worker/src/tool-gate.ts` (per-run budget, offer) and `assertRunMayReachTheWeb` in `apps/api/src/research/web-reach.ts` (switch, by the run claim of the credential), ADR-033 addendum (issue #425)                                                                                                                                                                                                          | `tool-runner.test.ts` → "budgeting every tool that reaches the web"; `research.service.test.ts` → "linkTitle and the web research switch"; `attachments.service.integration.test.ts` → "importing a file from an address"                                                    |
| A run of the built-in AI reports on its own work only                                     | `assertRunMayReport`, `assertRunMaySettle` (answering and withdrawing) and `termsARunMayNotChange` in `apps/api/src/work-items/work-item-run-scope.ts`, asked with the signed run id of the credential (`fromRun`), ADR-072 addendum (issue #425)                                                                                                                                                                                      | `work-item-run-scope.integration.test.ts` → "a run changing a work item"; `attention.integration.test.ts` → "settle nothing about another work item"; `work-item-changes.test.ts` → "termsARunMayNotChange"                                                                  |
| Work a run hands on runs under no looser profile than the run                             | `assertProfileWithinRun` against `ai_run.agentProfileSnapshot`, with `placeForRun` and `assertRunMayStart`, all in `work-item-run-scope.ts`, ADR-071 addendum (issue #425)                                                                                                                                                                                                                                                             | `work-item-run-scope.integration.test.ts` → "a run handing work on"                                                                                                                                                                                                          |
| An eval replay reaches no work item and asks nobody by name                               | `assertNotEvalReplay` and `assertRunMayAsk` in `work-item-run-scope.ts`, ADR-074 addendum (issue #425)                                                                                                                                                                                                                                                                                                                                 | `work-item-run-scope.integration.test.ts` → "an eval attempt run"; `attention.integration.test.ts` → "questions a run may ask"                                                                                                                                               |
| A run of the built-in AI holds no owner's say                                             | `SURFACE_EXEMPT` in `scripts/check-capability-parity.mjs` with `person_only` in the tool runner (ADR-060 addendum); `runTokenMayRequest` in `TokenScopeGuard` for a run's `ai-tools` token: admin-class writes, shares, invitations, deleting a work item, deciding a proposal (`run_person_only`, ADR-025 addendum, issue #425); promoting a memory fact, the template routes and an AI rule's fields (`setsRunGuidance`, issue #431) | `tool-runner.test.ts` → "refuses a tool that is a person’s"; `api-token.test.ts` → "runTokenMayRequest"; `token-scope.guard.integration.test.ts` → "a person's requests"                                                                                                     |
| A run changes a page acting on later runs only as a proposal                              | `GUIDED_PAGE_TOOLS` and `pageGuidesRuns` in the tool gate, refused with `guides_runs` in every write mode; `guidedPageWrite` in `TokenScopeGuard` for a direct run's token (`run_guides_runs`), a snapshot restore by the snapshot's own page; archiving, restoring or moving a page into another workspace asks its whole subtree (`subtreeGuidesRuns`) (ADR-121 addendum, issue #431)                                                | `ai-autonomy.test.ts` → "in the direct mode either"; `run-guidance.test.ts`; `tool-runner.test.ts` → "pages that act on later runs"; `token-scope.guard.integration.test.ts` → "pages that act on later runs, in every write mode"                                           |
| An approval and a proposal are decided by a person present                                | `AnswerPath` in `work-item-actor.ts`: `AttentionService.assertMayAnswer` takes `browser`, `approval_button` or `app_signature` (ADR-068 addenda), `ChangesetsService` takes `browser` or `app_signature` (`changeset_human_only`, ADR-070 addenda); only `ChannelApprovalsService` names the button and only `AppDecisionsService` the app's signature (issues #425, #438)                                                             | `attention-approvals.test.ts` → "who may answer an approval"; `changesets.integration.test.ts` → "decided by a person at the browser only"; `channel-approvals.service.test.ts`; `app-decisions.integration.test.ts`; `telegram.spec.ts` (security lab)                      |
| Object storage access is checked server-side                                              | `resolveDownloadable` + `canDownloadAttachment` on every request and every byte range; the bucket is private, and a direct address is signed for five minutes only after that check (ADR-126)                                                                                                                                                                                                                                          | "an unauthorized attachment download is rejected"                                                                                                                                                                                                                            |
| API keys never reach the browser                                                          | only `PUBLIC_*` values are exposed (`apps/web/next.config.ts`); `apps/web` may not import `@exocortex/ai`                                                                                                                                                                                                                                                                                                                              | `scripts/check-dependency-boundaries.mjs`                                                                                                                                                                                                                                    |
| Collaboration tickets expire quickly                                                      | `COLLABORATION_TICKET_TTL_SECONDS` (default 60, max 600)                                                                                                                                                                                                                                                                                                                                                                               | "a collaboration ticket is scoped to one document and expires quickly", "rejects an expired ticket"                                                                                                                                                                          |
| Archived documents cannot be edited                                                       | `canEditDocument`, plus a second check in `DocumentPersistence.store`                                                                                                                                                                                                                                                                                                                                                                  | "an archived document cannot be edited", "rejects a write ticket for an archived document by downgrading to read-only"                                                                                                                                                       |
| Deleting a page for good needs ADMIN, and the trash first                                 | `canDeleteDocument`                                                                                                                                                                                                                                                                                                                                                                                                                    | "refuses a member without the ADMIN role", "refuses to delete a page that is not archived"                                                                                                                                                                                   |
| Read-only tickets cannot submit updates                                                   | `connectionConfig.readOnly = true` in `onAuthenticate`                                                                                                                                                                                                                                                                                                                                                                                 | "refuses updates from a read-only connection"                                                                                                                                                                                                                                |
| Cross-workspace moves are rejected                                                        | `canMoveDocument`                                                                                                                                                                                                                                                                                                                                                                                                                      | "a cross-workspace parent assignment is rejected"                                                                                                                                                                                                                            |
| Circular moves are rejected                                                               | `wouldCreateCycle` inside the move transaction                                                                                                                                                                                                                                                                                                                                                                                         | "a circular move is rejected"                                                                                                                                                                                                                                                |
| All user input is validated                                                               | `ZodValidationPipe` + `packages/contracts`; job payloads in `createTypedWorker`                                                                                                                                                                                                                                                                                                                                                        | "request validation rejects malformed payloads"                                                                                                                                                                                                                              |
| Destructive operations are audited                                                        | `OutboxService.writeAudit` in the same transaction                                                                                                                                                                                                                                                                                                                                                                                     | `AuditLog` rows; audit metadata never contains content                                                                                                                                                                                                                       |
| No credential enters the repository                                                       | `scripts/check-secrets.sh` with `.gitleaks.toml`, a hard gate in `scripts/build.sh` (issue #218)                                                                                                                                                                                                                                                                                                                                       | `gates.test.ts` → "secret scanning"                                                                                                                                                                                                                                          |
| No known critical or high advisory ships unhandled                                        | `scripts/check-dependency-audit.mjs` with `.dependency-audit.json`, a hard gate in `scripts/build.sh`, daily in `dependency-audit.yml` (issue #219)                                                                                                                                                                                                                                                                                    | `gates.test.ts` → "dependency advisories"                                                                                                                                                                                                                                    |
| Secrets are redacted from logs                                                            | `packages/logger/src/redaction.ts`                                                                                                                                                                                                                                                                                                                                                                                                     | `logger.test.ts` (4 tests)                                                                                                                                                                                                                                                   |
| Document contents are not written to logs                                                 | the same redaction list covers `yjsState`, `proseMirrorJson`, `plainText`, `markdown`, `content`                                                                                                                                                                                                                                                                                                                                       | `logger.test.ts` → "redacts document payloads"                                                                                                                                                                                                                               |
| Passwords and session tokens are never logged                                             | redaction list + Better Auth stores only hashes                                                                                                                                                                                                                                                                                                                                                                                        | `logger.test.ts`                                                                                                                                                                                                                                                             |
| Upload size is limited                                                                    | `MAX_UPLOAD_BYTES` in `@fastify/multipart` _and_ a second check in the service; `client_max_body_size 32m` in nginx                                                                                                                                                                                                                                                                                                                    | `AttachmentsService.upload`                                                                                                                                                                                                                                                  |
| MIME types are inspected                                                                  | `detectMimeType` reads magic bytes; the browser type is only a hint                                                                                                                                                                                                                                                                                                                                                                    | "uploads reject a file whose real type is not allowed"                                                                                                                                                                                                                       |
| A served file runs no script under our origin                                             | `fileResponseHeaders`: `nosniff` and a CSP with `default-src 'none'; sandbox` on both download routes (PDF excepted, Chromium will not open a sandboxed one)                                                                                                                                                                                                                                                                           | "an SVG on a shared page runs no script when opened directly (#177)"                                                                                                                                                                                                         |
| Rate limiting is enabled                                                                  | `ThrottlerGuard` (300 req/min) plus explicit Better Auth limits                                                                                                                                                                                                                                                                                                                                                                        | `x-ratelimit-*` response headers                                                                                                                                                                                                                                             |
| Secure headers are configured                                                             | `@fastify/helmet` for the API, `headers()` in `next.config.ts`, plus nginx defaults                                                                                                                                                                                                                                                                                                                                                    | "security headers and health endpoints are in place"                                                                                                                                                                                                                         |
| A chat's run is only its requester's                                                      | `requireRunReader` on every route taking a run id; `recipientUserId` on the run's text events, split by `splitRunEvent` in the gateway (ADR-108)                                                                                                                                                                                                                                                                                       | `response-contracts.integration.test.ts` → the run routes; `run-event-privacy.test.ts`                                                                                                                                                                                       |
| A calendar password is never read back                                                    | `calendar_account` secret columns under `calendarSecretPurpose` (owner, address, login); no response schema carries it; guarded fetch for the address (ADR-109)                                                                                                                                                                                                                                                                        | `calendar-accounts.service.integration.test.ts`; `credentials.test.ts`                                                                                                                                                                                                       |
| An AI credential pays only for its owner's calls                                          | `ai_provider_connection` check constraints (one owner per scope; a `SYSTEM` row names only its provider's variable); `resolveInferenceConnection` takes no role, reads a foreign id as missing and never falls back past a present connection; secrets bound by `aiConnectionSecretPurpose` (ADR-129)                                                                                                                                  | `inference-connections.test.ts`; `ai-provider-connections.integration.test.ts`; `ai-key.integration.test.ts`; `ai-connections.service.integration.test.ts` (a person's key: never another person's, never from a run, a deleted or switched-off one refuses the waiting run) |
| An answer is read out only for somebody who may read it, with their consent               | `loadSpeechGate` before every part, `requireRunReader` on the run, consent bound to provider, model and paying account (ADR-143)                                                                                                                                                                                                                                                                                                       | `speech.service.integration.test.ts`, `voice-answer.test.ts`                                                                                                                                                                                                                 |
| A program the AI wrote reaches nothing of ours                                            | The broker's profile `code` (ADR-144): image, command and limits are the broker's, no network, no mount, nobody, no capabilities; the request can only say its name. Off unless `ai.codeExecutionEnabled`                                                                                                                                                                                                                              | `code-execution.integration.test.ts` against the real image, `packages/sandbox/src/broker.test.ts`                                                                                                                                                                           |
| An answer carries its contract and nothing beyond it                                      | the `@ApiOkResponse` zod contract of each route, rendered closed (`io: 'output'`); `SECRET_KEY` names in the audit                                                                                                                                                                                                                                                                                                                     | `response-contracts.integration.test.ts` (issue #220, see "Response surfaces" below)                                                                                                                                                                                         |
| A realtime event reaches only who may hear it                                             | `AUDIENCE` per event type; `OUTBOX_ONLY_EVENT_TYPES` refused by the gateway; the bus parses every event, so undeclared fields are dropped                                                                                                                                                                                                                                                                                              | `realtime-events.test.ts` (issue #220, see "Response surfaces" below)                                                                                                                                                                                                        |
| Better Auth answers with its contract and nothing beyond it                               | `AUTH_ANSWERS` in the audit; `/api/auth/token` refused                                                                                                                                                                                                                                                                                                                                                                                 | `response-contracts.integration.test.ts` → "Better Auth"                                                                                                                                                                                                                     |

## Authentication

- Better Auth 1.7 with the Prisma adapter, email and password.
- Passwords: minimum 12 characters, scrypt-hashed by Better Auth. The seed script
  reproduces the same format so a seeded account can log in normally.
- Sessions: `httpOnly`, `sameSite=lax`, `Secure` when `APP_URL` is HTTPS, cookie
  prefix `exocortex`, 30-day lifetime with a 1-day refresh window.
- **Every session check reads the `session` row** (`SESSION_OPTIONS` in
  `packages/auth/src/auth.ts`); no session state is cached outside the
  database, Better Auth's cookie cache included. So a session that has been
  ended (signed out, its account disabled or locked) is refused on the next
  request on every way in: `SessionGuard`, the realtime handshake, a new
  collaboration ticket, the `/docs` hook. All of them go through
  `verifySessionFromHeaders`; the Next.js server checks no session of its
  own, the browser asks the API. The lookup was measured in the security lab
  against a light route (200 sequential requests): about 1 ms more in the
  median, which is why no separate revocation list was built beside a cache
  (ADR-131, addendum). `session-options.test.ts` holds the setting, the lab's
  `revocation.spec.ts` and `realtime.spec.ts` the whole path.
- Self-registration is **off** (`emailAndPassword.disableSignUp`). This is a
  private deployment for a handful of known people, so an open `/sign-up/email`
  only ever creates accounts nobody asked for, and each one can send a
  verification mail through our SMTP credentials. `/registrieren` does not exist
  in the frontend either. Accounts come from the seed script or from an
  **invitation** (see below); there is no third way in.
- Email verification and password reset send real mail. The relay is configured
  through `SMTP_HOST`/`SMTP_PORT`/`SMTP_FROM` plus the optional
  `SMTP_USER`/`SMTP_PASSWORD` pair; supplying credentials switches the transport
  to STARTTLS and makes it **refuse to send** rather than fall back to a
  plaintext session, so the password cannot cross the wire in the clear. Without
  credentials the mailer talks to Mailpit as before.
- `requireEmailVerification` is `false`. Verification exists to stop someone
  registering with an address they do not own, and `disableSignUp` already makes
  that impossible: a seeded account is created by whoever runs the deployment,
  and an invited one proves the address by the token arriving there and coming
  back (which is why redemption sets `emailVerified` itself). Turning the flag on
  would add nothing and would still lock out any account whose address was never
  verified, which includes the only administrator.
- Sign-in, sign-up and password-reset endpoints have explicit per-IP rate limits
  (10/min, 5/min, 5 per 5 min).
- The sign-in form says when the limiter is what refused it
  (`apps/web/src/lib/auth/sign-in-error.ts`). It used to report every refusal as
  wrong credentials, which sent a throttled person back to retype a password
  that was right and to spend their next attempts on the limiter. Naming it
  leaks nothing, because the count is per client address and not per account:
  the answer is the same whether or not the address belongs to anybody. Which
  half of the credentials was wrong stays unsaid, and that is the part that
  would enumerate accounts.
- Those limits are only worth anything if the client address cannot be chosen by
  the client. Two things guarantee that, and both are load-bearing: every
  location in `deploy/nginx/exocortex.app.conf` that proxies sets
  `X-Forwarded-For` (and `X-Real-IP`) to `$remote_addr` itself rather than
  appending to what the caller sent, and Fastify runs with
  `trustProxy: 'loopback'`, so a forwarded header is only read at all when the
  connection itself comes from the reverse proxy, and the chain is then read
  from the right-hand end. "Every location" is the part that broke once (issue
  #421): nginx gives a location the server's `proxy_set_header` lines only
  when the location sets none of its own, so the headers are set per location,
  and `scripts/nginx-proxy-headers.test.ts` reads the deployment's file and
  the security lab's gateway the way nginx inherits and fails the build for a
  location that would pass the caller's header on. The lab routes with the
  same per-location structure and asks the running stack too
  (`regressions.spec.ts`, a forged address does not reset the count). With `trustProxy: true` and an
  appending nginx, the leftmost entry -- the caller's own -- won, and rotating a
  fake value reset every limit.
- The hop count this used to name (`trustProxy: 1`) is gone, and replacing it was
  not cosmetic. Fastify 5.12 made a numeric `trustProxy` trust nothing, on the
  grounds that a hop count never checks who the immediate peer is. Left as a
  number, `request.ip` would have fallen back to the socket address and every
  per-IP limit above would have keyed on nginx: one bucket for the whole
  internet.

## Invitations

Registration being closed leaves one question: how does anybody else get in? By
invitation, and by nothing else (issue #3).

An `Invitation` row carries the address, the SHA-256 of a token, who sent it,
optionally a workspace and role, an expiry, and the three timestamps that make up
its state (`acceptedAt`, `revokedAt`, plus the expiry). The status shown anywhere
is derived from those, never stored.

The token itself is `exoinv_` plus 32 random bytes, hashed exactly like an `exo_`
API token (`packages/auth/src/invitation-token.ts`): returned once in the
response, never stored, never logged. A database dump therefore cannot be
replayed into accounts.

Properties worth stating:

- **The address is not an input.** `POST /api/invitations/accept` takes the token,
  a name and a password. The address comes from the invitation, so a valid token
  cannot be used to register somebody else's address.
- **One use.** Redemption claims the row with an `updateMany` that only matches
  while `acceptedAt` is null, inside the same transaction that creates the account
  and the membership. Two simultaneous redemptions produce one account and one
  `invitation_already_used`.
- **Every wrong token looks the same.** Unknown, revoked and malformed tokens all
  answer `invitation_invalid` (404). Only expiry gets its own code, because that
  one is actionable by the person holding it.
- **The token stays out of URLs on the API side.** Both public routes are POSTs
  with the token in the body, so it does not reach nginx's access log twice. Once
  is unavoidable: the link a person clicks is a URL. That is why it expires and
  works once.
- **Own rate limits.** `preview` 10/min, `accept` 5/min per address, far below the
  global 300/min. These are the only routes an anonymous request can use to create
  a row, and a redemption costs a scrypt hash.
- **Re-sending rotates the token.** The usual reason to re-send is that the first
  mail went astray, and a link that went astray should stop working.
- **Inviting says nothing about accounts.** An address with an account is
  invited and answered like any other, and the preview behind the link names no
  account either (issue #442). The owner of that account becomes a member only by
  accepting, signed in at the browser (`invitation_browser_only`) and with the
  token of that very invitation. The account's address is not enough: an
  account can come from a link its inviter handed over, so it proves no
  mailbox.
- **A failed mail does not roll the invitation back.** `emailSent: false` comes
  back with a working link to hand over directly. The alternative would leave an
  administrator with a broken relay and no way to invite anybody, which is the
  situation the feature exists to escape.

Who may invite:

| Caller                    | Where                    | Global admin rights |
| ------------------------- | ------------------------ | ------------------- |
| global `ADMIN`            | any workspace, or none   | may grant           |
| workspace `OWNER`/`ADMIN` | their own workspace only | never               |

The second row does create an instance account as a side effect. That is
deliberate: in a deployment for a handful of friends, a workspace owner who cannot
add a collaborator without the operator turns the operator into a ticket queue.
The authority is bounded to one workspace, carries no global role, and every
invitation is listed with its sender under `/admin/nutzer`.

Expired, unredeemed invitations are deleted by the `prune-invitations`
maintenance sweep 30 days after expiry. Accepted ones stay: that row is the
answer to "where did this account come from".

## Switching an account off

`User.disabledAt` is how somebody stops having access without anything they
wrote being touched. It is reversible; deleting an account is a separate
process (below) that starts with the same lock.

Disabling is not a flag that has to be checked on every request. It takes effect
by removing what the account can act with, in one transaction:

- every `Session` row is deleted,
- every unrevoked `ApiToken` is revoked,
- every `OauthAccessToken` is deleted, so a connector stops working immediately
  rather than at the end of its hour.

What is left is making a _new_ session, and `databaseHooks.session.create.before`
in `packages/auth/src/auth.ts` refuses that while `disabledAt` is set. Every path
that creates a session goes through it: the sign-in form, the OAuth authorization
flow, auto-sign-in after verification. So `SessionGuard` needs no per-request
lookup of `disabledAt` — the state cannot exist rather than being filtered out
afterwards. That holds because the session check itself always reads the
`session` row (see Authentication): a deleted row is a refused session at once,
not after a cached copy runs out.

Two exceptions are checked on use instead, both for free because the row is
already loaded: an `exo_` API token (belt and braces, it was revoked above) and an
HMAC service token, which is not revocable at all and would otherwise keep working
for the few minutes it lives.

A WebSocket that was authenticated an hour ago has no credential left to lose, so
disabling also publishes an account-wide revocation; see the next section but one.
The collaboration handshake additionally refuses a disabled account outright,
because a collaboration ticket outlives the session that bought it.

The sign-in failure is Better Auth's generic one, not "this account is disabled".
The sign-in form is unauthenticated, and an error that distinguishes "wrong
password" from "account exists but is off" tells anybody who asks which addresses
have accounts here.

## Deleting an account

Issue #150 stage 2, ADR-131. A deletion is asked for by the person at the
browser or by an admin, and it locks the account in the same transaction with
exactly the steps above (`lockAccountCredentials` in `packages/database`),
plus an account-wide revocation. The data is deleted by a worker job after a
seven-day grace period; until then only an admin can take it back. A sign-in
cannot: it would be a second way into a locked account for whoever holds the
password, which is the case the lock exists for.

- **Confirmation.** The person's own request needs the password, checked by
  Better Auth's `verifyPassword` against the request's own session (read from
  the database, not the cookie cache), or, for an account without a password,
  a session younger than ten minutes. A wrong password is refused without
  locking anything.
- **No credential deletes its own account.** The request is refused for every
  bearer token (`account_deletion_browser_only`): an `exo_` token, an OAuth
  connector, a run's service token. An admin's `exo_` token may ask for
  _another_ account's deletion; a run's service token may not ask for any.
- **What the receipt keeps.** `account_deletion` has no foreign key to `user`
  and keeps ids, dates, step names and counts, never an address. The job
  removes the person's address from the audit log's invitation entries and
  deletes the invitation and verification rows for it.
- **What stays.** Content in workspaces shared with others is reassigned to a
  placeholder account (`deleted-account-placeholder`) that has no login
  method and is disabled from its creation, so it can never sign in.
  Backups keep the account until they age out, about six months; every
  snapshot carries the register of deleted accounts (hashes only), and
  `pnpm account-deletions:reapply` deletes them again after a restore
  (issue #150 stage 3, ADR-132).

## Withdrawing access from an open connection

Everything above is decided per request, which is why a removed member is refused
on their next click. Two channels are decided once and then live for hours: the
application realtime socket and the Yjs collaboration socket. Without a second
mechanism a removed member would keep receiving workspace events, and an editing
session that was writable when it opened would stay writable (issue #62,
ADR-029).

The mechanism is a Redis channel of its own, `exocortex:revocations`, carrying
`{ userId, workspaceId | null, reason }`:

- the API publishes after a role change, a member removal, an account being
  disabled and an account being deleted; `workspaceId: null` means the account
  itself, so every workspace is affected;
- the realtime gateway takes the socket out of that workspace's room and tells
  the browser, which subscribes again and is authorized from scratch. An
  account-scoped revocation disconnects the socket instead;
- the collaboration server marks the connection `readOnly` — which takes effect
  on the very next message, before any close can be acknowledged — and then
  closes the socket, so the client reconnects with a fresh ticket.

A reader who holds only a page grant is in no workspace room, and follows
single pages instead (`page.subscribe`, issue #315). That subscription is not
a room: the gateway asks `findDocumentContext` again before every delivery
(an answer is reused for at most two seconds, and every revocation about the
account clears it at once), carries only the three database events of
`pageSubscriptionSubjects` in `packages/contracts/src/events.ts`, and skips a
socket that already has the event through its room. A grant that is withdrawn,
narrowed or moved away from under the page therefore stops the next event on
a socket that stays open; `realtime.gateway.test.ts` → "page subscriptions"
holds the cases that must deliver nothing.

A run's event stream for token clients (`GET /api/ai/runs/:runId/events`,
issue #435, ADR-139) is the third kind of open connection in the API. It is
authorized when it opens by `requireRunReader`, like every run route, and
asked again in the request's own context, so a confined token stays confined:
at once for a revocation about its account, and every 30 seconds. A
revocation carrying a `credentialId` ends only the connections opened with
that credential: `app:<deviceId>` (`app_device_revoked`), `token:<tokenId>`
when an `exo_` token is revoked (`api_token_revoked`) and `session:<id>` when a
browser session ends (`session_ended`, from Better Auth's session delete hook).
The browser's socket carries no credential id and is not affected; the MCP
streams close only a stream opened with that token. A stream never outlives
its credential: it ends when the token expires.

Nothing is ever _granted_ into a live connection: a promotion publishes a
revocation exactly like a demotion does, and the wider rights arrive through the
new handshake. A server that quietly upgraded an open connection would be an
authorization path with no handshake to audit.

Redis pub/sub is at-most-once, so the channel is the fast path rather than the
guarantee. Both processes re-authorize their open connections on a timer as well
— every 60 seconds in the gateway, every 30 in the collaboration server — asking
the database what the message would have said. A missed message costs latency,
not correctness.

Removing somebody is `DELETE /api/workspaces/:id/members/:userId`, audited as
`workspace.member_removed`. It is deliberately not an agent tool: access is
handed out and taken away by people.

## API token scopes

A persistent `exo_` token is a credential handed to a machine, so it must be able
to carry less authority than the person who issued it. Otherwise every leaked
token — a CI log, a chat message, a stolen laptop — is a full account takeover.

Three cumulative scopes, stored in `ApiToken.scopes`:

| Scope    | May do                                                    |
| -------- | --------------------------------------------------------- |
| `read`   | safe requests, and a `POST` marked `@ReadsOnly()`         |
| `write`  | additionally create, change and delete content            |
| `admin`  | additionally `/api/admin/*` and `/api/me/api-tokens`      |
| `notify` | `POST /api/me/notify` and nothing else (not in that line) |

- **`notify` stands outside the line** (issue #211, ADR-135 addendum). It is
  the token a script on a server holds to tell its owner something: it
  satisfies the request class `notify`, which is `POST /api/me/notify` matched
  on its whole path, and nothing else, not a read, not a declared read, not
  MCP (the door asks for `read`). The one exception is asking what became of
  such a message, `GET /api/me/notify/<id>` (one segment, matched whole):
  `tokenMayRequest` lets a `notify` token make that read too, and the answer
  is `not_found` for any message that is not its owner's. Of the ranked scopes only `write` and
  `admin` reach the route. The route names no recipient: a message goes to
  the token's own owner, on what they switched on for `AGENT` (devices, the
  linked Telegram chat), at most 30 an hour per credential and 60 per person
  (`self_notice` receipts under an advisory lock). Its text reaches Telegram
  escaped, never as markup, and a link must stay inside the installation. A
  page-confined token may send too, because the message reads and writes no
  page; it still may not link a chat (`channel_confined`).

- `TokenScopeGuard` enforces them, running after `SessionGuard` (which resolves
  the credential and its scopes) and before `AdminGuard` (which checks the
  _user's_ role). Both must pass: an administrator holding a read-only token is
  still refused the admin API, and an `admin`-scoped token grants nothing to a
  user who is not one.
- The required scope is **derived** from method and path, not declared per route.
  A `@RequiredScope()` decorator would have to be remembered on every new route,
  and the one that gets forgotten is the one a read-only token can reach.
- **The path is the route that answered** (issue #420, ADR-120 addendum):
  `routedPathOf` (`apps/api/src/auth/request-path.ts`) rebuilds it from the
  matched route's pattern and the values the router extracted, never from the
  raw request line, because the router decodes a path before matching it.
  Every other decision made by path in the API (the webhook's body limit, the
  session check in front of `/docs`, the MCP endpoint's CORS) asks the same
  function. A new check by path uses it too, never `request.url`.
- **One thing a route declares: that a `POST` only reads** (issue #399). A
  question that travels in a body (`rows/query`, `saved-queries/preview`,
  `suggest-parent`, a workflow graph to check, a download ticket's hash) is a
  `POST`, and a `POST` is a write unless its handler carries `@ReadsOnly()`
  (`apps/api/src/auth/request-class.decorator.ts`); `TokenScopeGuard` reads the
  mark off the handler and hands it to `requestClassFor`. It only ever lowers a
  route to `read`, never the admin API, the credentials or a standing
  decision, so a forgotten mark refuses too much and never too little. A
  `POST` that writes nothing a person would call content and is a write all
  the same says `@CountsAsWrite(reason)`: a paid model call on the workspace's
  key (`search/answer`, the icon suggestion), a search or a browser render
  outside (ADR-033), a link's title fetched from an address the caller chose
  (issue #420), a password handed to a calendar server.
  `scripts/check-mcp-catalog.mjs` holds the marks honest: every `POST` a
  reading tool calls carries one of the two, and no writing tool calls a
  route marked as a read.
- **One path is a read by name: `POST /api/tool-usage`** (issue #402,
  ADR-125). The stdio MCP bin reports each tool call it ran there, so the
  calls of a read-only token are counted too. It adds to a number and stores
  no content, only names a catalogue tool can have, and only an API token may
  post to it. It is matched by its whole path in `requestClassFor`, so it
  lowers nothing beside it, and it is no `@ReadsOnly()` route, because that
  mark promises that not even a counter moves.
- Token management needs `admin`, because managing tokens with a token is how a
  narrow credential widens itself into a broad one. Independently of that
  classification, `ApiTokensService.create` never mints a token wider than the
  credential asking (issue #420): a token only scopes it holds itself, no later
  expiry than its own (refused, not shortened), and a `SUBTREE` page scope only
  where its own confinement reaches the whole branch; a run's service token
  mints none at all, a person at the browser whatever the account may.
- `AdminGuard` asks `requireGlobalAdmin`, which asks the credential as well as
  the account: a credential confined to pages, or a run confined to one
  workspace by its agent profile, administers nothing, whoever it acts for.
  A reader that widens its answer for an admin instead (the agent sessions)
  asks `isGlobalAdmin`, the same question as a yes or no.
- An empty scope list grants **nothing**. Tokens issued before scoping have an
  empty array; migration `20260808230000_api_token_scopes` backfills the ones in
  use to `read,write`, and anything left over fails closed.
- Cookie sessions and `exos_` service tokens are not scoped. A human at a
  browser already is the account, and a service token is minted per AI run, or
  per MCP request from an OAuth client, from a credential that was itself
  authorized.
- A run's service token can carry signed narrowing claims instead: the run
  (ADR-068), its write mode (ADR-070) and, under a confining agent profile, its
  workspace (ADR-071). With the last one `WorkspaceAccessService` answers every
  other workspace as if the account were not a member of it, refuses the
  deployment's admin routes, and the cross-workspace listings filter their
  memberships with `confinedMembershipWhere`. Writing an agent profile is an
  `admin`-class request, and refused for any request a run makes.
- An eval attempt's run (issue #146, ADR-074) is always confined to its
  workspace, and in the fixture mode its token also carries `pageRootId`:
  `SessionGuard` turns it into the page confinement of a scoped `exo_` token
  (ADR-044, `SUBTREE` on the sandbox, `tokenId` `run:<id>`), so every reader
  that fails closed for one fails closed for the run. A run tagged with an
  attempt whose case cannot hold it is refused by the worker before it starts.
  Every eval write is refused for a request a run makes.
- Workflow writes (issue #160, ADR-075) are `admin`-class requests except
  validation, which stores nothing and is a read. Writing a draft or
  publishing needs ADMIN, switching a workflow on or off needs OWNER, like an
  automation, and every one of them is refused for a request a run makes.
  Publishing and switching on have no tool: a person decides what becomes a
  version and what may start agents by itself.

## Native app sign-in

A native app (the Android app) signs in through its own OAuth server, beside
the MCP one and sharing nothing with it (ADR-138, `docs/app-sign-in.md`).

- **The password is typed only in the browser.** The app opens
  `/app-verbinden` in a Custom Tab; the person signs in there and approves
  the device by a click. The approval route takes a cookie session and
  nothing else (`app_authorization_browser_only`), and the cookie write is
  held to this deployment's origins like every other.
- **Fixed public clients, PKCE required.** `APP_OAUTH_CLIENTS` in code, no
  secret, no dynamic registration, `S256` only, redirect URIs compared whole.
- **A device is the token family.** Access tokens live 15 minutes, refresh
  tokens 30 days and work once. A spent refresh token presented again or a
  code exchanged twice revokes every token of that device, also when the two
  requests arrive at the same moment: each grant holds the code's or the
  device's row while it decides (issue #437). One exception for the app's own
  races and retries: within 30 seconds of its use a refresh token gets one
  sibling pair, and the first sibling used retires the other, so a copy still
  ends the device and never forks it. A code is spent by its first attempt,
  so a wrong verifier gets no second guess. `prune-app-sign-ins` ends devices
  that can no longer refresh and deletes what expired.
- **Only hashes are stored** (`hashAppSecret`, domain-separated, prefix
  included). The token endpoint answers with `Cache-Control: no-store` and
  is rate-limited per address.
- **Narrow by construction.** `TokenScopeGuard` holds the credential
  `app_token` to `appTokenMayRequest`: the request class comes from
  `requestClassFor`, the admin class is refused, reads are allowed outside the
  credential and account routes, writes only on `APP_TOKEN_WRITES`. No route
  mints a further credential for it (a file download's `?direct=1` refuses
  it), and the approval, apply and reject routes refuse it as every bearer.
- **Decisions in the app take a signature, never the token** (issue #438,
  ADR-140). Per device, switched on at the browser only (password,
  `app_approvals_browser_only`), the app hands in an EC P-256 Keystore key
  whose attestation is checked here: Google's vendored roots, TEE or
  StrongBox, per-use unlock, the release package with the certificate in
  `APP_RELEASE_SIGNING_CERT_SHA256`, the one-time challenge, Google's
  revocation list (guarded fetch). Each decision signs a canonical challenge
  bound to person, device, item, option or apply/reject, changes and page
  revisions, valid once and two minutes, of which only the hash is stored;
  redeeming deletes it first and checks everything again before deciding as
  the person on the path `app_signature`. Revoking the device deletes the
  key.
- **Its runs only propose.** A chat message sent with an app token starts a
  run written as `PROPOSE`, which the worker takes as a ceiling, so the
  built-in AI cannot change a page on the app's behalf either; what it would
  change is a proposal the person applies at the browser.
- **Revocation is immediate.** Each request reads the token with its device
  and account. Signing a device out (settings, the app's own sign-out, a
  replay, locking or switching off the account) deletes its tokens and
  publishes `app_device_revoked` with `credentialId` `app:<deviceId>` on the
  revocation channel (ADR-029); only connections opened with that credential
  end, a run's event stream among them (ADR-139).
- **Its live answers come on a stream of their own.** The app follows a run
  on `GET /api/ai/runs/:runId/events` (ADR-139), a read behind the same
  guards, refused for a run another person's chat started, ended with the
  access token's expiry and at once on revocation. The deltas it may resume
  from live only in the API's memory while the run writes.

## Page shares and page-scoped tokens

Issue #83, [ADR-044](adr/ADR-044-a-grant-is-a-row-on-a-page.md). Three things
that look separate are one grant on one resource: a link anybody may open, a
page handed to another account, and the branch an agent's token is confined to.

**A share is a role.** `DocumentShare` carries `READ` or `WRITE`;
`roleForSharePermission` turns it into `GUEST` or `MEMBER`, and every policy in
`policies.ts` then applies unchanged. A share can never stand in for `ADMIN`, so
deleting a page for good, restoring a snapshot and managing members stay with
the workspace.

**`SUBTREE` is resolved against the hierarchy on every request**
(`loadAncestorChain`), never against a stored list of ids. A page moved inside
the shared branch stays shared, one moved out stops being shared, and one moved
_in_ becomes shared — which is the dangerous direction, so it is announced:
`GET /documents/:id/inherited-shares` before the move, inherited grants at the
top of the share dialog, and a badge on the page whether the grant is on it or
above it.

**A public link is read-only by a check constraint**, not by a validation
somebody has to remember, and `PublicSharesService` has no write path at all. Its
token is 32 random bytes. A request is looked up by its SHA-256; since the
ADR-044 addendum of 2026-09-24 the raw value is also kept, AES-256-GCM under
`CREDENTIAL_ENCRYPTION_KEY` and bound to the page, and returned to ADMIN and
OWNER of the workspace only, never to a member below that and never for a
withdrawn link. A database dump alone still yields no link. The token is never
logged and never written into an audit row — an audit log holding link tokens
would be a list of working links. Unknown, revoked and expired all answer
`share_link_invalid` with the same 404, so a guessed token cannot be told from a
withdrawn one.

**A share cannot be passed on.** Somebody who reached a page through a grant
gets `canShare: false`, sees no share list, and is refused if they call the
route anyway. The same goes for the grants a move target would hand on
(`inherited-shares`): empty for a recipient, and cut to the pages a confined
credential reaches (issue #420).

**A grant changes pages, never where they live** (issue #420, ADR-044
addendum). Only a membership moves a page into another workspace. Inside the
workspace a page goes only where the mover could have created one
(`requireRoleAnchoredAt` on the target): a confined credential stays in its
branch, a recipient inside the `SUBTREE` grants they hold, and the top of the
workspace is the workspace's; a target the mover cannot see answers
`not_found`. A `PAGE_ONLY` grant moves nothing, because the pages below the
page were never shared, and a confined credential moves only a page inside
one of its `SUBTREE` entries, for the same reason.

**A page-scoped token is confined by the credential, not by the request.**
`ApiTokenPageScope` rows are read by `SessionGuard` into the request context and
consulted only by `WorkspaceAccessService`. Under a confinement, `findRole` and
`requireRole` refuse outright (`token_scope_exceeded`): a route that answers
about a whole workspace has no answer that stays inside one branch. The readers
that _can_ narrow opt in — `requireScopedRole` for search, the trash and
filing suggestions, `requireScopedReach` for the tree and link resolution
(which also answer a non-member with exactly the pages their grants reach,
cut at the grant, issue #327), `requireRoleAnchoredAt` for
creating under a parent, `requireRoleOnPage` for uploading onto a page
(which, unlike the first, a grant on that page alone satisfies, issue #264),
`visibleDocumentIds` for
backlinks and related pages. A new workspace-wide route therefore costs a
confined token a refusal, never a leak.

`ApiToken.pageScoped` is a flag rather than "the list is non-empty", because the
scope rows cascade with the pages they name: without it, deleting the last
scoped page would widen the token back to the whole account. A confined token
also cannot mint an unconfined one, and every page it names is checked as a read
by its owner at issue time _and_ against their membership on every request.

**Withdrawal reaches open connections.** A changed, revoked or newly inherited
grant publishes `document_share_changed` on the revocation channel of
[ADR-029](adr/ADR-029-revocation-reaches-open-connections.md), for a widening as
well as a narrowing; the collaboration server's re-authorization sweep already
re-reads `findDocumentContext`, so a missed message costs at most 30 seconds.
The grantee's own browser hears of it too (issue #232): the gateway sends
`exocortex.grants.changed` with nothing but the workspace id to each of their
sockets, and the navigation reads `GET /api/me/shares` and every unfolded
branch again, so a withdrawn page leaves "Mit mir geteilt" while it is open.

**The built-in AI on a shared page is the reader again** (issue #234,
[ADR-092](adr/ADR-092-a-shared-page-is-context-for-the-readers-own-chat.md)).
The chat runs in one of the reader's own workspaces and is paid from it; the
shared page is only its open page. Every tool call carries a service token for
the reader with no workspace claim, so the grant decides each call as it would
decide the reader's own request: a READ grant cannot write, a `PAGE_ONLY`
grant reaches no sub-page and no neighbour, the sharer's workspace answers
search, tree and databases as to any non-member, and a withdrawn grant fails
the next call. `mayBeConversationPage` admits a foreign page only when a share
reached it, and the worker asks `findDocumentContext` again before the prompt
names the page, cutting the breadcrumb at the shared page. A run confined to
its workspace by an agent profile reaches no shared page at all.

## Upload tickets

[ADR-064](adr/ADR-064-a-local-file-arrives-through-an-upload-ticket.md). An
agent with a file on disk mints a ticket through the authenticated API
(`POST /api/workspaces/:id/attachments/upload-tickets`) and its script POSTs the
file to the returned address (`POST /api/attachments/upload/:secret`), which is
public. Properties worth stating:

- **The secret is the only thing in the URL, and it works once.** 256 random
  bits, stored as a domain-separated SHA-256 hash, returned once, never logged by
  the API. It names one upload into one workspace and page, chosen at minting;
  the upload request cannot change the target. Unknown, used and expired all
  answer `upload_ticket_invalid` (404).
- **Ten minutes, never longer than the minting credential.** A ticket from an
  `exo_` token or a session expires with it if that comes first. A service token
  (the two-minute loopback token of an OAuth MCP call) does not cap it; the
  account behind it is re-checked instead.
- **Redeeming acts as the minting credential.** The `exo_` token is checked by the
  same function `SessionGuard` uses (`assertApiTokenUsable`), must still carry
  `write`, and its page confinement is installed in the request context before
  the upload's own access check (`requireUploadRole`) runs. Revoking the token, narrowing it,
  deleting its page or removing the member all close an open ticket. If the
  request context is missing, redemption refuses rather than upload with the
  owner's full reach.
- **Claimed before the body is read.** A request without a valid ticket costs one
  indexed query and never makes the API buffer a file. A failed upload releases
  the claim, so the ticket survives a script's first mistake.
- **Own rate limit.** 30/min per address, below the global limit. The file
  itself goes through the ordinary upload: magic-byte detection, the allow-list,
  `MAX_UPLOAD_BYTES`.

## Download tickets

Issue #204,
[ADR-088](adr/ADR-088-an-agent-reads-a-picture-as-pixels-and-a-file-through-a-ticket.md):
the mirror of the upload tickets above. An agent mints one through the
authenticated API (`POST /api/attachments/:id/download-tickets`) and its script
GETs the file from the returned address (`GET /api/attachments/download/:secret`),
which is public.

- **Same secret shape, its own hash.** 256 random bits, stored as a SHA-256 hash
  under a purpose string of its own, so an upload ticket's secret matches no
  download ticket. Unknown, used and expired all answer `download_ticket_invalid`
  (404). One fetch, claimed before the file is read and not given back.
- **A read, by class.** Minting is a `POST` only because it stores a hash;
  its route says `@ReadsOnly()`, so a `read` token and a run held to
  `read_only` may mint one, and redeeming requires the minting token to still
  carry at least `read`.
- **Access is decided twice.** Minting runs `findAttachmentContext` and
  `canDownloadAttachment`; redeeming installs the minting token's page
  confinement and runs the ordinary download again. A revoked token, a lost
  page scope or a removed member closes an open ticket.
- **Served like every stored file**: `attachment` disposition, `nosniff`, the
  sandboxing policy of issue #177, plus `cache-control: no-store` and
  `referrer-policy: no-referrer`. 30 requests a minute per address.

The image read beside it (`GET /api/attachments/:id/image`) needs no ticket: it
is an ordinary authenticated JSON read under the same access check, refuses SVG
outright (no rasterizer meets foreign XML), and never logs the bytes.

## Personal data export

Issue #150,
[ADR-128](adr/ADR-128-a-personal-export-is-a-job-an-archive-and-an-expiry.md):
a person packs their own data into a ZIP (`POST /api/me/data-exports`), which
the worker builds and the API streams back.

- **Only the whole account, only to its owner.** Every route reads the row by
  owner and id; another person's export answers `not_found`. A credential
  confined to pages (ADR-044) or a run confined to one workspace (ADR-071) is
  refused with `account_export_confined`, because an export reaches
  everything the account can. Starting one is a write by class, so a `read`
  token can read the status but not start an export.
- **Allowlisted records.** The archive is assembled field by field
  (`apps/worker/src/account-export/records.ts`, `personal-records.ts`,
  `work-records.ts`); no token, hash, prefix, push key, link token, calendar
  secret or automation signing secret is ever selected into it (a webhook is
  named by its host, because many receivers carry their token in the path),
  and the unit tests feed the builders rows full of secrets to prove it.
  Other people appear as ids at most: another member's note on a work item,
  answer to a question or decision on a proposal is counted or left out,
  never copied, and an invitee's address is not selected.
- **Pages as the person.** Page Markdown comes from the ordinary export route
  with a service token for that person, so a page they can no longer read is
  skipped rather than exported. A page the person created in a workspace they
  are no member of is asked for only when a live share reaches it (ADR-044),
  and the route decides again.
- **Short-lived, never in the backup.** The download is checked on every
  request and served with `cache-control: private, no-store`; there is no
  signed storage address. The object is deleted after seven days, and the
  off-site backup skips its prefix. Five exports per person per day.

## External MCP servers

The other direction from the next section: eXocortex as an MCP _client_ of
somebody else's server (issue #196,
[ADR-086](adr/ADR-086-an-external-tool-is-blocked-until-a-person-approves-what-they-saw.md)).

- **Egress.** Every request goes through `createGuardedFetch`
  (`packages/ai/src/guarded-fetch.ts`): `https` only, no credentials in the
  address, a literal private address refused before connecting, and
  `publicOnlyLookup` on the socket, so a name that rebinds between the check
  and the connect is refused at the connect. No pooled sockets, no redirect
  followed by the fetch, and the body cut at a byte limit while it streams.
- **Who.** OWNER only, reading included. Adding, changing, deleting a server
  and approving a tool need a person at the browser; every token and every
  agent session gets `external_mcp_human_only`. The routes are not tools.
- **Secrets.** AES-256-GCM like a workspace AI key (ADR-129), the purpose bound to
  workspace and key, never in a response, an audit row or a log line. A check
  decrypts in the API for one request; an error detail the server sends back
  has the secret replaced before it is stored.
- **Tools.** Blocked until a person approves one as reading, as writing, or as
  writing with a question before every call (`ask`, ADR-145); the
  server's `readOnlyHint` and friends are shown, and feed only a suggestion
  (`suggestExternalMcpToolAccess`, erring towards write) that a person has to
  apply. The approval is
  bound to the tool's fingerprint by a check constraint, so a changed
  description or schema is a new tool that starts blocked. Descriptions,
  schemas and `instructions` are the server's text and are stored and shown
  as such.
- **In a run.** `apps/worker/src/external-mcp-tools.ts` offers a run the
  approved tools of its own workspace, and only when its user is an OWNER,
  ADMIN or MEMBER there; `instructions` never reach the model. Every call
  re-reads the tool, the server, the membership and the master switch and
  decrypts the secret for that call alone, so a withdrawal stops the next
  call; an answer quoting the secret back has it replaced before the model
  reads it. The decision is `decideMutation` in `apps/worker/src/external-tool-call.ts`
  with the person's access class as `mutating`, and it is the only one: no
  API stands behind an external call to refuse it a second time. Every answer
  of the server, its error messages included, is fenced as `external-mcp`
  and marks the run (ADR-030), unless an owner marked the server trusted at
  the browser: then the answer is still fenced but does not lock writes, the
  flag is read per call, and a changed address clears it. A failure of ours
  is a closed code, never the server's words.

## Messenger channels (Telegram)

Issue #211, ADR-134. A linked Telegram chat can start ordinary runs as its
person, so the link is treated like a credential:

- **Who may write.** Only a private chat whose Telegram user id was linked by
  a one-time code the person made while signed in (ten minutes, stored as a
  hash, claimed by deleting the row in the transaction that writes the link).
  A display name is never read. Five wrong codes from one sender in an hour
  end the pairing for that sender. A group, a channel or any other chat gets
  no answer; a stranger gets one sentence on how linking works, the same for
  everybody, at most hourly, and is recorded in `channel_event`.
- **The webhook.** Public, recognised by its own secret
  (`TELEGRAM_WEBHOOK_SECRET`, compared in constant time), body capped at
  64 KiB before parsing, throttled per address, deduplicated by Telegram's
  update id, and off (404) without the secret. The API never holds the bot
  token.
- **No widening.** A message is posted through the browser's own route as the
  person; the workspace is the one the person chose or the first of their
  list, never one a message names. Forwards are refused unread and quotes are
  never read, so no foreign text enters a prompt through the channel. No tool
  writes to a chat, approvals stay in the browser (an approval of any kind
  is answered by a person only; a run, an agent or a token gets
  `attention_human_only`, and a typed "yes" only releases the chat that
  waited, ADR-068 addendum), and a run cannot make a
  code, move or remove a link (`channel_from_run`), and neither can a
  credential confined to pages or one workspace (`channel_confined`). A tool
  kept off the built-in AI's surface is refused when a run names it
  (`person_only`, ADR-060 addendum), so deciding a proposal stays a person's
  whichever way the run was asked.
- **Stopping.** Unlinking, or a locked account, stops new runs at once and
  drops everything still on its way: a delivery reads the chat from the link
  when it sends.
- **The token.** The Bot API carries it in the request path. It goes to
  Telegram's own server, or to `TELEGRAM_API_BASE_URL` when a deployment runs
  the self-hosted Bot API server (the security lab points it at a recording
  stand-in); the address comes from the environment only. The worker's
  client never lets a URL into an error, and the logger cuts token-shaped
  values out of messages, error messages, stacks and causes
  (`scrubSecretValues` in `packages/logger/src/redaction.ts`).
- **Files (phase C).** A photo or document from the linked chat becomes a
  chat attachment exactly as one attached in the browser: uploaded by the
  worker as the person through the composer's own route, its type read from
  the bytes (never from what Telegram claims), under the same upload,
  storage and per-message limits, described and screened the same way, so
  only a clean own file keeps writing open (ADR-096) and its pixels reach
  only the models a browser picture would. The worker fetches it with the
  bot token: under one 60 s deadline, streamed with a 20 MB cap, only from a
  relative path, and the client returns kinds, never the address. Forwards
  stay refused unread whatever they carry. A picture a run drew goes back
  only to the chat of the person's link when it is sent, and only while it
  is still that run's picture in that person's chat (ADR-134 addendum).
- **What leaves.** Telegram sees what the person writes and every answer;
  the settings say so. An answer travels as Telegram HTML that
  `telegram-html.ts` builds from the model's Markdown: everything it did not
  write as markup is escaped, a link is made only for `http`, `https`,
  `mailto` and `tg` targets, and a part Telegram cannot read goes again as
  plain text.
- **Notices (ADR-135).** A notification on the channel is a title and a link,
  never a page's text; it goes only to a person with a live link, an
  unlocked account and the pair switched on, and its subject (a run, an
  attention item, an admin's role) is read again when it is sent. A run's
  token cannot switch a `TELEGRAM` pair (`channel_from_run`), and there is
  still no tool that names a chat.
- **Approval buttons (ADR-137).** Off until the person switches them on at
  the browser (every token refused, `channel_approval_buttons_browser_only`).
  A button holds 32 random bytes and no id; only its SHA-256 is stored, bound
  to the item, the option, the person, their link and 24 hours, and the
  webhook keeps the hash of a press, never its value. The API claims the
  button by deleting its row before anything else, so a replay finds nothing,
  then reads the link, the sender, the private chat, the lock, the switch and
  the expiry again and answers through `AttentionService.resolve` as the
  person, so membership, recipient, open status and the page revisions
  (ADR-068) decide as for a click in the browser. Its route takes a
  `channel-approval` service token only, which `SessionGuard` never accepts;
  a run and an agent still get `attention_human_only`. Every refusal is the
  same sentence, its reason only in `channel_event`. A proposal never gets a
  button.
- **A work item's refused call (issue #441, ADR-141 addendum).** The worker's
  loop hands the frozen call to `POST /api/ai/runs/:runId/call-approvals` on a
  `call-approval` service token, the run's id signed into it and compared with
  the path; `SessionGuard` never accepts that purpose and the route takes no
  other. The API reads who decides from the work item (its requester, only
  when that is the person the run acts for), checks the arguments are their
  own canonical form, and raises the approval through the work's questions.
  Only its recipient answers it, whoever else manages the work, and only as a
  person (`attention_human_only` for every run, agent and token).
- **Messages to oneself.** `POST /api/me/notify` is the one way a tool
  outside the deployment reaches a chat, and only its own owner's: the
  delivery names the person and the chat is read from their link when it is
  sent. This host's CI and backup alerts use it with a `notify`-only token
  (`EXOCORTEX_HOST_NOTIFY_TOKEN`, from Infisical) that `deploy/notify-lib.sh`
  reads inside its own process and hands to curl on stdin, never on a command
  line. The `host_alert` table of slice B, which let a script write into the
  database, is gone (ADR-135 addendum).
- **Tested from the outside.** `security-lab/suite/telegram.spec.ts` plays
  Telegram against the lab: the webhook's secret, cap and redeliveries, who
  is heard, the same run rights as the browser under the write mode, the
  writing switch and foreign text, forwards and quotes, what a run may reach,
  a typed "yes" to a proposal, photos, albums and documents arriving as
  chat files, forwarded, oversized and voice files refused unfetched, a file
  with instructions locking writes as in the browser, a drawn picture going
  only to its own chat, unlinking and locking with an answer still on its
  way, the `notify` scope, and the approval buttons (a replayed press, a
  foreign sender, an expired button, a settled item, an unlinked chat, a
  locked account, the switch off, another person's button, and a run trying
  the same answer through its tool). The service-level halves are listed under
  `telegram` in `security-lab/src/coverage.mjs`.

## Voice messages

Issue #211, ADR-136. A voice message is audio leaving the host for a
provider, so it is gated three times and kept nowhere.

- **Off until three people said yes.** The deployment
  (`ai.transcriptionAllowed`, default off, also off for a person's own
  connection), a workspace (`ai.transcriptionEnabled`, default off, decides
  only whether its own and the deployment's connection may pay) and the
  person (a consent). `loadTranscriptionGate` asks all three before the API
  stores audio, again in the worker before it reads it, and on Telegram before
  the file is downloaded at all.
- **Consent is the person's, at the browser.** `PUT` and
  `DELETE /api/me/transcription/consent` refuse every bearer token
  (`transcription_consent_browser_only`): no agent, no script and no run of
  the built-in AI gives or withdraws it. The request names the terms the
  person read (provider, model, retention); a change in between is refused
  (`transcription_terms_changed`), and a consent covers a voice message only
  while all three still match.
- **A run cannot speak.** `POST /api/ai/transcriptions` refuses a run's
  service token (`transcription_from_run`), and no tool sends audio. A
  forwarded voice message on Telegram is refused unread, like every forward.
- **The bytes go one way.** The audio goes as `input_audio` in the body of
  one request to OpenRouter's speech-to-text route, never as an address, with
  the configured provider preferences (`data_collection: "deny"` and
  zero-data-retention endpoints by default). The format and length are read
  from the container before anything is sent; 600 s and 20 MiB at most.
- **Nothing is kept.** The browser's audio is one object for the seconds of
  the call, deleted in a `finally` and by the minute sweep at the latest; the
  backup skips `transcriptions/`. Telegram's audio never touches the storage.
  The `transcription` row and the `ai_run` hold a length and an outcome,
  never the audio or the words; the words are only the person's message.

## Reading answers out

Issue #436, ADR-143. An answer's text leaves the host for ElevenLabs, which
keeps it in the history of the account that paid.

- **Off by default, and consented per account.** `ai.speechAllowed` is off.
  A consent names provider, model and whether the person's own or the server's
  account pays; if one of them changes, nothing is sent until the person
  agrees again. `PUT` and `DELETE /api/me/speech/consent` refuse every token
  (`speech_consent_browser_only`).
- **The keys go one way.** Both are AES-256-GCM ciphertext bound to scope,
  owner and provider. A check constraint keeps the provider and the purpose
  `speech` together, so this key never pays for a model and no other key
  speaks. Only a global admin sets the server key, never a run.
- **Whose answer.** A run is read out only to somebody `requireRunReader`
  admits, and only when it is finished; everything else is `not_found`.
- **A run cannot speak.** `POST /api/ai/speech` and every changing route refuse
  its service token (`speech_from_run`).
- **Nothing is kept here.** The sound passes through; the `ai_run` row holds a
  number of characters. A provider's refusal is reduced to a code before it is
  logged or answered.

## The MCP endpoint and its OAuth server

`POST /api/mcp` ([ADR-018](adr/ADR-018-remote-mcp-over-http.md)) is the one
route in the API that authenticates itself instead of leaving it to
`SessionGuard`, and it is stricter, not looser:

- **No cookies.** Only a bearer token opens it. A cookie travels with any
  request a page can provoke; accepting one would put every mutating tool one
  cross-site request away, and there is no CSRF token to fall back on because
  MCP clients do not have one.
- **An `exo_` token is passed through** to the endpoint's loopback calls into
  the REST API, so `TokenScopeGuard` narrows a tool exactly as it narrows a
  direct request. A read-scoped token cannot write through a tool.
- **An OAuth access token** is a signed `at+jwt`: its signature is checked
  against the keys in `jwks`, together with the issuer, the resource audience
  and the client's `disabled` flag, and then exchanged for a 120-second
  `mcp-tools` service token for the loopback. It opens no other route. Its
  limit is the tool list its endpoint serves. On `/api/mcp/compact` that list
  includes what `exo_tool_read` and `exo_tool_write` may dispatch
  (`COMPACT_ENDPOINT_EXECUTABLE`, issue #265), which is why it is derived from
  fixed criteria in `packages/mcp-tools/src/compact-executable.ts` (nothing
  destructive or irreversible, nothing about accounts, invitations, shares or
  deployment settings, no automation rule, nothing kept from the built-in AI)
  and pinned by a test: widening it widens what a connector may do.
- **CORS is `*` on this path only**, which is sound precisely because the path
  refuses cookies: a cross-origin caller has nothing ambient to ride on and
  must present a credential a person handed it.

Being an OAuth authorization server is new surface, and the honest summary of
it is: dynamic client registration is open, as the MCP specification requires,
so anyone can create a client row. That row is worth nothing on its own. What
turns it into access is a signed-in person answering the consent screen at
`/verbinden`, and that screen is unconditional — the provider would remember
the first yes and wave every later authorization through, so
`forceConsentPrompt` in the API adds `prompt=consent` before the plugin sees
the request, to the query string and the form body alike. Without that, a
website could redirect a signed-in visitor to the authorization endpoint and
collect a token with nothing visible happening.

Open is not unbounded (issue #421). A registration body larger than 8 KiB is
refused before it is parsed, and one without a declared length is refused
too; nginx always forwards one. Each field is bounded in length and each list
in entries before Better Auth sees the request
(`packages/auth/src/oauth-client-registration.ts`), the path judged in every
spelling the relay would hand on. One address may register ten clients an
hour, a rule in `createAuth` that replaces the plugin's five a minute. And the
`prune-oauth-clients` sweep deletes, hourly, anonymously registered clients
that are more than a week old and were never consented to and never given a
token, at most 10,000 a run. Clients a person connected, registered in a
session, switched off or allowed to skip consent stay, so the table holds
those, plus whatever strangers registered in the last week and anything a
burst left beyond one run's share, which the next runs take.

Access tokens here are stored nowhere at all, unlike `ApiToken`: since
better-auth 1.7 they are signed `at+jwt` tokens (RFC 9068) bound to one of two
resources, `https://exocortex.app/api/mcp` or `https://exocortex.app/api/mcp/memory`
(ADR-147), and verified against the public keys in `jwks`. That removes a table of plaintext secrets and takes revocation-by-
deletion with it, so the compensations carry more weight than before: they live
one hour, they unlock only the endpoints of their resource and no REST route
(a memory token opens the memory endpoint alone; a token of the whole surface opens
every MCP endpoint, the memory one included), and setting
`disabled` on the client — or `disabledAt` on the account — kills every token
it holds at once, because both are checked on each use.

**A client a person made** (issue #222) is the one long-lived secret in this
flow. `POST /api/me/connections/memory-client` creates a client id and a secret for a
program that cannot register itself. It counts as an administrative call, so a
token without `admin` cannot make one. The secret is answered once and stored as a
SHA-256 hash; it is 32 random bytes. The client is linked to the memory resource
alone, so no token for the whole surface can be issued to it, and
`verifyMcpAccessToken` accepts its tokens only for the account that made it: a
sign-in link sent to somebody else opens nothing. PKCE and the consent page apply as
everywhere. Its reach is the person's: `recall` and `fetch` read every page they can
read, and `remember` writes to the memory only.

`GET /api/auth/token` is refused. The `jwt` plugin that signs the OAuth tokens
brings it along, and it would hand a signed-in browser a JWT from the same key
set `/api/mcp` trusts.

## CSRF

The architecture is cookie-based, so CSRF protection matters:

- Better Auth validates the `Origin` header against `baseURL` and `trustedOrigins`
  for every state-changing request to its own routes (`/api/auth/*`).
- Every other route makes the same check for a write that a session cookie
  authenticates (`SessionGuard`, `apps/api/src/auth/request-origin.ts`): a
  `POST`, `PUT`, `PATCH` or `DELETE` whose `Origin` is not one of `APP_URL`,
  `BETTER_AUTH_URL` and `PUBLIC_API_URL`, or that comes without one but with
  `Sec-Fetch-Site: cross-site` or `same-site`, is refused with 403 before the
  handler runs. A request with neither header is no browser's and carries no
  ambient risk. Bearer credentials are not asked: nothing ambient carries them.
- All cookies are `sameSite=lax`, so cross-site POSTs carry no session. That
  alone would leave another origin of the same site; the check above covers it.
- The browser only ever calls its own origin; CORS allows exactly `APP_URL` and
  `PUBLIC_API_URL` with credentials.
- The API rejects unknown origins rather than reflecting them, and that holds
  for the realtime channel too (issue #421): `browserOrigins`
  (`apps/api/src/common/browser-origins.ts`) is the one list, read by the REST
  CORS and by `RealtimeIoAdapter`, which gives the Socket.IO server that list
  as its CORS and refuses a handshake from any other origin. CORS alone would
  not be enough there, because a WebSocket upgrade is not subject to it; the
  handshake check is. A handshake without `Origin` passes unless
  `Sec-Fetch-Site` names another site, as above
  (`realtime-io.adapter.test.ts`).
- The security lab holds all of it from the outside: `security-lab/suite/csrf.spec.ts`
  over HTTP and `csrf.browser.spec.ts` from foreign pages in a real Chromium.

## Collaboration tickets

```ts
interface CollaborationTicketClaims {
  userId: string;
  documentId: string;
  access: 'read' | 'write';
  expiresAt: number; // unix ms
}
```

- HMAC-SHA256 over a base64url payload, compared with `timingSafeEqual`.
- Scoped to exactly one document and one access mode; the access mode is always
  derived from the server-side policy, never from the client.
- Signed with `COLLABORATION_TICKET_SECRET`, which is **not** the Better Auth
  secret. The collaboration server never receives session cookies or the auth
  secret.
- The Hocuspocus document name is the opaque document id only — no workspace id and
  no permission data.
- On connect the server re-checks membership, the account's `disabledAt` and the
  archival state, and takes the minimum of the ticket claim and the current
  policy, so a ticket can never widen permissions and neither a revoked member
  nor a switched-off account can keep using a ticket inside its TTL.
- A connection that is already open is covered by the revocation channel and the
  sweep below, not by the ticket.

Covered by 9 unit tests (`collaboration-ticket.test.ts`) including a tampered
`access` claim, a foreign document, expiry and malformed input.

## Response surfaces

What the API answers is audited over HTTP, against the running application
rather than against its types (issue #220), and so is what Better Auth
answers under `/api/auth/*` and what the realtime gateway hands each socket.
`apps/api/src/security/response-contracts.integration.test.ts` builds the API
through the same `http-app.ts` that `main.ts` listens with (module graph,
guards, Fastify hooks), injects requests as a set of synthetic callers, and
asserts four things about every answer:

1. **Who gets what.** Each route in `ROUTES` names the status every caller
   gets. `denied` means 403 or 404, whichever the route uses. A missing,
   withdrawn or expired token gets 401 on every route, a switched-off account
   403 (`account_disabled`).
2. **Nothing beyond the contract.** A successful answer is compared with the
   route's `@ApiOkResponse` schema from the OpenAPI document. Those schemas are
   the zod contracts rendered with `io: 'output'`, so every object in them is
   closed, and a key the contract does not declare fails the test with its
   path (`$.items[0].tokenHash`). A route without a declared contract fails too.
3. **No secret material.** Across every answer the run provoked: no field
   called like a secret (`password`, `tokenHash`, `*Ciphertext`, `*AuthTag`,
   `accessToken` and the rest of `SECRET_KEY`), and none of the planted
   values (each raw `exo_` token and its hash, a stored provider key, a
   password hash, the password itself, a client secret, a password reset
   token). The same values are searched for in every log line the API wrote,
   through the real redaction, and in everything Better Auth wrote to
   `console`; so are the public link's token and every session token and
   cookie.
4. **Tampered writes are ignored.** Fields a client adds to a write (a role
   on the own membership, ownership fields on a page, a wider scope on a new
   token) change nothing.

Deliberate exceptions, and why they pass:

- A stored provider key answers as `hint`, its last four characters, never
  the value (`workspaceCredentialSchema`).
- A public link's address is shown again to the workspace's ADMIN and OWNER
  (ADR-044 addendum of 2026-09-24) and is `null` for everybody else. The audit
  holds both halves.
- An `exo_` token's secret appears once, in the answer that created it. So
  does an OAuth client's `client_secret`, in the answer to `oauth2/register`
  or `oauth2/create-client`; those two answers are left out of the scans, and
  their secret is then looked for in every other answer and log line.
- Better Auth reads a session back to its own account with its `token`: the
  unsigned half of the session cookie. It is no credential on its own (the
  cookie carries an HMAC signature, and no bearer plugin is installed), which
  the audit proves by presenting it as a bearer and as an unsigned cookie.
- A grantee asking for a page's shares gets an empty list, not a refusal,
  because the badge asking it runs on every page view.

### The callers

| Caller      | What it is                                                         |
| ----------- | ------------------------------------------------------------------ |
| `owner`     | global admin, workspace OWNER, token with `read`, `write`, `admin` |
| `member`    | workspace MEMBER, token with `read`, `write`                       |
| `guest`     | workspace GUEST (read only), token with `read`, `write`            |
| `grantee`   | no membership, a READ share on one page                            |
| `stranger`  | OWNER of another workspace, token with `read`, `write`, `admin`    |
| `readToken` | the owner's account through a `read` token                         |
| `pageToken` | the owner's account through a token confined to the shared page    |
| `revoked`   | the owner's token, withdrawn                                       |
| `expired`   | the owner's token, past its expiry                                 |
| `disabled`  | a MEMBER whose account was switched off                            |
| `anonymous` | no credential                                                      |

### The inventory

| Surface             | Routes in the audit                                                                                 | Who reads it                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| User administration | `/api/admin/users`, `/api/admin/invitations`, `/api/admin/settings`, `/api/admin/overview`          | a global admin through an `admin`-scoped credential                             |
| Workspaces          | `/api/workspaces`, `/api/workspaces/{id}`, `…/members`, `…/settings`, `…/invitations`               | members; the list names only the caller's own workspaces                        |
| Credentials         | `/api/workspaces/{id}/credentials`, `/api/workspaces/{id}/mcp-servers`                              | the workspace's ADMIN and OWNER                                                 |
| Shares              | `/api/documents/{id}/shares`, `/api/workspaces/{id}/shares`, `/api/me/shares`, `/api/share/{token}` | members (link address for ADMIN and OWNER); a confined token sees its own pages |
| Tokens and OAuth    | `/api/me/api-tokens`, `/api/me/connections`                                                         | the account itself, through an `admin`-scoped credential                        |
| Pages and files     | `/api/documents/{id}`, `/api/workspaces/{id}/documents/tree`, `/api/attachments/{id}/text/info`     | members; a grantee and a confined token only what their grant reaches           |
| Search              | `/api/workspaces/{id}/search`                                                                       | members; a confined token only within its pages                                 |
| AI runs             | `/api/ai/runs/{id}`, `…/inspection`, `…/changes`, `/api/ai/conversations`                           | a chat's run its requester only; a shared run (work item, eval, fill) members   |
| MCP                 | `POST /api/mcp` without a bearer credential                                                         | nobody                                                                          |

MCP has one row because it has one surface of its own: the tools reach the
domain only through these REST routes (ADR-014, ADR-018), with the caller's
own credential, so the matrix above is what an MCP client can reach.

### Better Auth

Better Auth's routes are relayed verbatim (`AuthController`) and have no
OpenAPI contract, so the contract is written in the audit itself:
`AUTH_ANSWERS` names the keys each answer may carry, and a key beyond them
fails the test. Every refusal carries Better Auth's `{ code, message }` or
OAuth's `{ error, error_description }` and nothing else. Owner and member sign
in through the real `/sign-in/email`, with a real scrypt hash.

| Route under `/api/auth`                                          | Allowed answer                                                                                                          | Who                                                                           |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `sign-in/email`                                                  | `redirect`, `url`, `token`, `user` (`id`, `name`, `email`, `emailVerified`, `image`, timestamps)                        | anyone; wrong password, unknown address and a switched-off account alike 401  |
| `sign-up/email`                                                  | refused (400), no row                                                                                                   | nobody                                                                        |
| `get-session`, `list-sessions`                                   | `session` with `id`, `userId`, `token`, `expiresAt`, `ipAddress`, `userAgent`, timestamps; `user`                       | the account itself, its own sessions only; `null` or 401 without a cookie     |
| `list-accounts`                                                  | `id`, `accountId`, `providerId`, `userId`, `scopes`, timestamps; never `password`                                       | the account itself                                                            |
| `jwks`                                                           | the public members of each key (`kty`, `kid`, `alg`, `use`, `crv`, `x`, `y`, `n`, `e`), never `d`                       | anyone                                                                        |
| `.well-known/oauth-authorization-server`, `openid-configuration` | discovery metadata, scanned for secrets                                                                                 | anyone                                                                        |
| `token`                                                          | refused (404), see "The MCP endpoint and its OAuth server"                                                              | nobody                                                                        |
| `oauth2/register`, `oauth2/create-client`                        | the client, with its `client_secret` once                                                                               | anyone (register), a signed-in account (create)                               |
| `oauth2/get-clients`, `oauth2/get-client`                        | the client without its secret (`AUTH_ANSWERS.client`)                                                                   | the account that created it; another account gets no list entry and a refusal |
| `oauth2/update-client`, `rotate-secret`, `delete-client`         | refused, the row unchanged                                                                                              | another account                                                               |
| `oauth2/public-client`                                           | `client_id`, `client_name`, `client_uri`, `logo_uri`, `tos_uri`, `policy_uri`, `contacts`, `redirect_uris`              | a signed-in account (the consent screen); 401 without                         |
| `oauth2/userinfo`, `introspect`, `token`                         | refused without an access token or client credentials                                                                   | nobody                                                                        |
| `request-password-reset`                                         | the same answer for a known and an unknown address; the link travels only in the mail                                   | anyone                                                                        |
| `update-user`, `update-session`                                  | `role`, `disabledAt`, `emailVerified`, `locale`, an `id`, a `userId` or an expiry change nothing; an `email` is refused | the account itself                                                            |
| `revoke-session`, `sign-out`                                     | another account's session token revokes nothing; signing out deletes the own row                                        | the account itself                                                            |

The other routes Better Auth serves either act only on the caller's own
account (`revoke-sessions`, `revoke-other-sessions`, `verify-password`), are
steps of the authorization flow the consent screen drives (`oauth2/authorize`,
`consent`, `continue`, `end-session`), or need something this deployment does
not configure (social sign-in, account linking, email change, account
deletion) and answer with a refusal. They are probed by nothing yet; adding
one is the recipe below.

### Realtime events

`apps/api/src/security/realtime-events.test.ts` drives the real
`RealtimeGateway` with fake sockets for a requester, the same person on a tab
subscribed elsewhere, a member, a guest, a page grantee, a grantee whose grant
was withdrawn after subscribing, a stranger and a socket without a session. It
generates one sample of every application event from its own zod contract, a
distinct planted string in every text field, broadcasts it, and compares who
received what with `AUDIENCE`, a record over every event type (a new type
without a row does not compile):

| Audience    | Event types                                                                  | Who hears it                                                                                                                                                                  |
| ----------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `room`      | every type not named below                                                   | the members subscribed to the workspace, guests included; carries ids, states and codes, or (comments, page summaries) what every member reads                                |
| `room+page` | `database.row.updated`, `database.property.changed`, `database.view.changed` | the room, and a reader following that page through a grant the database still confirms (`pageSubscriptionSubjects`, #315)                                                     |
| `run`       | `ai.run.progress`, `ai.run.completed`, `ai.run.failed`                       | for a chat's run the whole event to its requester and to the room a copy keeping only `ROOM_COPY` (run id, status, sequence, error code); for a shared run the room (ADR-108) |
| `recipient` | `ai.run.reasoning`                                                           | its `recipientUserId`, only on a socket subscribed to the run's workspace (ADR-087)                                                                                           |
| `never`     | `document.share.changed`, `automation.disabled`, `automation.run.failed`     | nobody: `OUTBOX_ONLY_EVENT_TYPES`, refused by the gateway even if something puts one on the bus                                                                               |

`ai.run.tool_call` (a tool name and the page it is about) and `ai.run.phase`
stay with the room on purpose, because the knowledge map and the "AI works
here" hint follow them (ADR-084, ADR-094). The same file checks that no event
contract declares a field named like secret material, and that a field a
publisher adds beyond the contract is dropped: the event bus parses every
event with `applicationEventSchema` on the way in and out, and a zod object
strips what it does not declare. That is also why `workspace.updated` carries
the workspace id and nothing else: its earlier contract would have admitted
the role of whoever caused the change.

### Adding a route

A new route that answers with workspace data, credentials, tokens, people or
files gets a row in `ROUTES`: the path as the OpenAPI document spells it
(`/api/workspaces/{workspaceId}/…`), how to fill it from the fixture, and the
status each caller gets. Pin every caller the route has an opinion about; a
caller left out is still probed and its answer still scanned for secrets and
undeclared fields, but its status is not asserted. If the route needs data
the fixture lacks, create it in `beforeAll` through the API as the owner
where possible, so the write path is exercised too. Run it with

```bash
bash scripts/test-integration.sh --run 'cd apps/api && npx vitest run src/security/response-contracts.integration.test.ts'
```

or as part of `bash scripts/test-integration.sh @exocortex/api`.

A Better Auth route the web client or an OAuth client starts using gets a
probe in the "Better Auth" block and, if it answers with data, a shape in
`AUTH_ANSWERS`. A new application event gets its row in `AUDIENCE` (and,
for a requester-only run event, its `ROOM_COPY`); that test is a unit test
and runs with `pnpm test:unit`.

Covering more routes is ongoing work rather than a finished list: whenever a
route starts answering with people, credentials, files or workspace data, it
takes its row in the same commit series.

## Error responses

```ts
interface ApiErrorResponse {
  code: string; // machine-readable, English, from a fixed list
  message: string; // developer-facing, English
  details?: unknown; // validation details only
  correlationId: string;
}
```

Stack traces are never sent to clients. Unexpected errors are logged with the
correlation id at `error` level; expected rejections at `warn`. The web client maps
codes to German messages in `apps/web/src/lib/api/error-messages.ts`.

## Deployment hardening

- nginx terminates TLS (Let's Encrypt, auto-renewed) and adds HSTS, `nosniff`,
  `X-Frame-Options` and a referrer policy.
- There is **no** HTTP basic auth in front of the application. One guarded the
  deployment while it was private and was removed on 2026-08-09. It had been
  covering two holes that only became visible when removing it was considered:
  Swagger mounted outside every Nest guard, and per-IP login limits that a forged
  `X-Forwarded-For` reset. Both are fixed above; a shield that hides defects is
  worse than no shield, because nobody looks behind it.
- Repeated failed logins are banned by the `exocortex-auth` fail2ban jail, which
  reads the nginx access log (`deploy/README.md`). Rate limiting only slows an
  attacker down; this is what stops one.
- All four application processes bind to `127.0.0.1` only. PostgreSQL, Redis, MinIO
  and Mailpit are published to `127.0.0.1` only.
- The four application units run with `NoNewPrivileges`, `PrivateTmp`,
  `ProtectSystem=strict`, `ProtectHome=true` and no `ReadWritePaths` at all:
  the repository is read-only to them, because it holds `scripts/deploy.sh`,
  `deploy/` and `packages/sandbox/dist`, which a person later runs or installs
  as root (issue #184, ADR-082). `deploy.sh` reads both properties back from
  the running units and fails when either has loosened.
- Steel, the browser behind web research, resolves a fetched name itself, so
  the address check in `public-address.ts` cannot bind it to the socket the
  way `publicOnlyLookup` does for a fetch this process makes. The host closes
  that gap instead: Steel has a bridge of its own, and the firewall lets it
  open connections to public addresses only (`deploy/README.md`, ADR-033
  addendum of 2026-10-14).

## Secret scanning

No credential is meant to enter this repository, and since issue #218 a hard
gate checks it: `scripts/check-secrets.sh`, run by `scripts/build.sh` and so by
the CI workflow, which is that script and nothing else.

- **The scanner** is Gitleaks 8.30.1 (MIT), a release binary pinned by version
  and SHA-256, cached outside the repository
  (`~/.cache/exocortex/tools`, `EXOCORTEX_TOOL_CACHE`) and unpacked from the
  verified tarball on every run. Offline without a cached copy, or with a
  tarball that does not match, the gate is red: an unscanned tree is what it
  exists to catch.
- **What it reads**: every tracked file plus every new file git does not
  ignore, copied into a scratch directory first, so an ignored file such as the
  root `.env` is never opened; and every commit after the full history scan
  (`REVIEWED_THROUGH` in the script), so a secret committed and removed again
  is still a finding. The CI checks out with `fetch-depth: 0` for that; a
  shallow clone is refused.
- **What it prints**: rule, file, line, commit and fingerprint, read from a
  JSON report written with `--redact` into the scratch directory and deleted
  with it. Never the value, never the line it stands on.
- **Exceptions** are `[[allowlists]]` entries in `.gitleaks.toml`, each naming
  the file, a pattern for the value and the reason it is not a secret (a
  counting-run dummy, a published test vector, an invented example). Inline
  allow comments and a `.gitleaksignore` file are refused, because neither
  says why. `scripts/gates.test.ts` proves the gate goes red on a dummy token
  in a new file and in a commit that was reverted, stays green for an ignored
  file, and never prints the value.
- **The full history** was scanned once on 2026-12-12 (1778 commits, every
  branch) and evaluated in private.
  `bash scripts/check-secrets.sh --full-history <file outside the repository>`
  repeats it and prints only a count; the redacted report is for the private
  record, never for a log, an issue or a commit.

When the gate finds a real credential, the order is fixed: rotate or revoke it
first and check what depended on it, then take it out of the tree. Removing it
does not remove it from the history, and the history is not rewritten (see
below); the rotation is what makes it harmless. The details go to the private
places named under "Writing about a vulnerability in public". Once it is
rotated, a pushed commit that still carries it is excepted with an
`[[allowlists]]` entry naming that commit and the rotation, never by moving
`REVIEWED_THROUGH`.

## Dependency advisories

Since issue #219 a hard gate checks the resolved dependency tree against the
GitHub advisory database: `scripts/check-dependency-audit.mjs`, run by
`scripts/build.sh` (so on every push, every pull request and every deploy) and
once a day by `.github/workflows/dependency-audit.yml`, which runs the same
script and holds no rule of its own. It is the one entry point; there is no
second list of severities anywhere.

- **What it reads**: `pnpm-lock.yaml` through `pnpm audit`, once for the
  production scope (`dependencies` and `optionalDependencies`) and once for
  the development scope, and `e2e/firefox-harness/package-lock.json` through
  `npm audit --package-lock-only`. Every other manifest or lockfile git knows
  has to be named in the script with the reason nothing installs it (the
  Strands spike, which has no lockfile; the Hermes provider, while its
  `dependencies` list stays empty, which the gate checks). A new lockfile
  nobody named turns it red.
- **What is red**: a critical advisory in either scope, and a high one in
  production. Critical counts in development too, because a compromised
  release (malware) is filed as critical and a build tool runs on the
  deployment host. A high advisory on a development-only package is printed
  and counted but not red: it describes input an attacker would first have to
  get into the build, and blocking an urgent deploy on a linter's dependency
  would teach people to write exceptions without reading them. Moderate and
  low are counted; `--all` lists them.
- **Live on purpose.** The advisory database changes daily, so the same commit
  can go red overnight; that is what the scheduled run is for. When the
  registry cannot be asked, the gate is red rather than skipped.
- **Exceptions** are entries in `.dependency-audit.json`: advisory id,
  package, the reason the fix cannot be taken now (no release yet, a parent
  that pins the old version), the day it was added and the day it expires, at
  most 90 days later. An expired exception that still matches is red again; one
  that no longer matches is printed as removable, never red, so the update
  that fixed it passes. pnpm's own `auditConfig` ignore lists are refused,
  because they neither say why nor expire.
- **Updates** come from Dependabot (`.github/dependabot.yml`): security
  updates only, patch and minor fixes grouped into one pull request, majors on
  their own, the holds of `docs/deviations.md` as `ignore` entries, version
  updates off. Each pull request runs the ordinary build, and nothing merges
  itself.

When the gate goes red on a new advisory, the order is: take the fix if a
patch or minor release inside the pins has it (`pnpm update -r <package>`,
then `node scripts/check-dependency-audit.mjs`), commit, deploy. If no fix can
be taken yet and the deploy cannot wait, add a dated exception in the same
commit as the deploy and say in the reason what blocks the fix. The exception
file is public, so it names the package, the advisory id and the severity, which
the advisory database publishes anyway; whether and how the advisory is
reachable in this deployment is decided and written down privately, as below.

## The security lab

Issue #181, ADR-133. A closed copy of the application with synthetic data,
for negative tests that must not run against the deployment, and the PR suite
of those tests. `security-lab/README.md` has the commands, the services and
the synthetic cast; this section is what it guarantees and what it checks.

**What it guarantees.** The application runs in containers from the build's
artefacts, mounted read-only and in parts, never the repository root, so the
deployment's `.env` does not exist inside the lab. Configuration is a
synthetic `.env.lab`, generated on every `up` and deleted on `down`. Every
container sits on internal networks whose bridges have no address on the
host, so neither the deployment nor any service of the host nor the internet
can be reached, whatever a configuration says. The one "public" address the
lab knows is its own controlled target (#178), in a block the address check
counts as public that exists only inside the lab. No volume, no published port
(an optional door binds 127.0.0.1 only), every container limited in memory,
3 GB together at most.

**What it proves on every run.** From inside the application's network
namespace: the deployment's containers by address and every address of the
host on the deployment's ports are unreachable, a public name does not
resolve, a public address does not answer, and the lab's own database does
(the control). From the host: no value of `.env.lab`, and none of any lab
container's environment, occurs in the production `.env` (compared by
SHA-256 digest, only counts are reported, nothing of the production file is
printed), no container mounts a volume, a socket, the repository root or a
`.env`, none sees a `.env` inside, none is attached to anything but the lab
network, and the limits hold.

**What the PR suite checks**, as classes (rule 17 below): cross-tenant access
and IDOR on pages, files, database rows, comments, chats and runs (ADR-108),
personal AI connections (ADR-129) and data exports (ADR-128); token scopes,
the propose mode and page confinement on the REST API and over MCP
(ADR-018, ADR-044, ADR-070, ADR-120); withdrawn shares, public links, tokens,
memberships and sessions; open Socket.IO and Hocuspocus connections after a
withdrawal (ADR-029); stored content that must stay content in a browser
(XSS), a session cookie that writes only for the deployment's own pages
(CSRF), an open tab after signing out; the regressions for #177 and #179;
the address check across a DNS change, a redirect and every spelling of a
private address, for the URL upload, the link title and an automation's
webhook, against the lab's own name server and target (#178, #63);
foreign text that asks the built-in AI for a write, with a mock that obeys
it, refused as `untrusted_context` with the page unchanged (ADR-030); and
the container broker built from the repository, asked on the host for
probe containers: refused requests, no pull, nobody, no capabilities, a
read-only root, no network, and TeX that runs no shell command and writes
nothing outside its directory (#180, ADR-081). `security-lab/src/coverage.mjs`
names the service-level tests of each class, and the report prints both.

**Static checks (stage 2).** `pnpm security-lab:static` runs Semgrep and
Trivy as pinned containers without a network, outside the running lab.
Semgrep applies thirteen rules for eXocortex's own invariants (database
access in its package, parameterised SQL, the address check before a fetch,
no markup into the DOM without a sanitizer, no credential in a log call,
every route past the session guard named, the Docker socket only in the
broker, a pattern built at run time only through the linear-time helper)
and the public JavaScript and TypeScript security rules of `opengrep-rules`
at a pinned commit. Trivy scans the Python requirements of the stealth fetch
service, the Dockerfiles, the compose files and the systemd units (thirteen
custom checks), and the images the deployment builds or runs untouched.
Vulnerabilities in `pnpm-lock.yaml` stay with the dependency advisory gate
above; Trivy only prints its view of them. A finding is fixed or accepted in
writing: `security-lab/semgrep/baseline.json` (rule, file, reason, review
date) and `security-lab/trivy/exceptions.json` (id or class, target, reason,
added, expires, at most 90 days). Both lists are public, so a reason names
why a finding is not a defect or what blocks its fix, never how it could be
used. Every rule and custom check has a fixture it must fire on.
`security-lab/README.md` has the details.

**Where it runs.** Two suites, two commands (ADR-133, point 20). The **PR
suite** is `bash scripts/build.sh --security-lab` or
`EXOCORTEX_SECURITY_LAB=1`, as the last soft check: the static checks without
the images, the broker check, then the lab and its suite. The CI sets it on
every push, `deploy.sh` never; the CI runner holds no TeX image, so the
broker's TeX half is a skip there. The **release suite** is
`pnpm security-lab:release`: the static checks with every image, the broker
check with every TeX image, the lab and its suite, OWASP ZAP passive (active
only when asked twice), the lab taken down, and one report per commit in
`security-lab/reports/release/`. Locally the parts also run alone:
`pnpm security-lab:up`, `:test`, `:down`, `:static`, `:sandbox`, `:zap`. The
reports are `security-lab/reports/` (JUnit, JSON, Markdown) and its
subdirectories `static/`, `sandbox/`, `zap/` and `release/`.

**Before the multi-tenant launch.** The first launch with tenants nobody here
knows needs a releasable release suite on the release commit and a
documented approval; an open high or critical finding blocks it.
`docs/security-launch-checklist.md` has the rule, who approves, where the
approval is kept and what holds today.

**When a case finds something.** A case that finds a hole is not committed
until the fix is live: the repository and its CI logs are public, and a red
test names the problem as plainly as an issue would. The finding goes the
private way described under "Writing about a vulnerability in public".

## Reporting

`SECURITY.md` in the repository root is the reporting path: GitHub's private
vulnerability reporting, or mail. A suspected vulnerability is never filed as
a public issue first.

## Writing about a vulnerability in public

This repository is public, and so is everything around it: issues, comments,
pull requests, commit messages and these documents. A finding is written about
in two places, and the split is the rule (issue #185):

- **While it is open**, the technical report is private: a GitHub security
  advisory on this repository, or a page in the deployment's own workspace.
  A public issue, if one is useful at all, carries the class of problem, the
  impact, the priority and the acceptance criteria, and nothing that helps
  somebody use it: no request sequence, no payload, no internal host, port or
  address, no statement of which live setting makes it reachable.
- **Once the fix is live**, deciding what to publish is a decision, not a
  default. Describing the class, the fix and the test is what makes the
  history useful; a reproducible attack chain against a fix that a self-hosted
  copy may not have pulled yet is not.
- **A limit a document states openly** ("not covered", "needs a firewall") is
  a disclosure too. Write it once the limit is closed or decided, or describe
  it at the level of the class.
- **Old text is corrected, never quietly deleted.** Editing a published issue
  does not remove it from forks, caches or the issue history, so redacting it
  creates a false sense of safety. Correct a statement that is wrong, and fix
  the weakness rather than the paragraph.
- **The history is not rewritten** for a cosmetic reason. A secret that did
  reach the history is rotated; the rotation is what makes it harmless.
