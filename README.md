# eXocortex

eXocortex is a self-hostable, collaborative workspace and external brain:
hierarchical pages, real-time collaborative editing, hybrid full-text and
semantic search, Notion-style databases, Markdown interchange, background
automation, LaTeX projects, PDF publishing and an AI side panel — all in one
deployment you control.

Three clients reach the same API and the same capabilities: the browser, the
built-in AI and an external MCP client (ADR-025). What a person can do in the
UI, an agent can do over MCP, and `docs/capability-matrix.md` is generated from
the source to prove it.

![A page about a rainwater harvesting pilot open in the editor, with a highlighted goal box, collapsible headings and a task list; the page tree with projects, research notes, meetings and a task database is on the left.](docs/images/readme/page-editor.webp)

<sub>Nested pages in the tree, one page open in the collaborative editor.</sub>

**At a glance**

- **Pages that link up.** Nested pages, real-time co-editing, `[[links]]`,
  backlinks, transclusion, templates and Markdown in and out.
- **Databases.** Table, board, gallery and calendar views over rows that are
  ordinary pages, with relations, rollups, formulas and AI-filled columns.
- **Search that finds the passage.** Full-text and semantic search fused into
  one list, a command palette on `Ctrl + K`, saved searches and smart views.
- **An assistant that works in the workspace.** The AI side panel reads and
  writes pages through the same tool catalogue an external MCP client uses,
  and an AI run's changes can be reviewed and taken back block by block.
- **Delegated work.** Work items, human checkpoints, proposed changes,
  automations and workflows for the jobs an agent does for you.
- **Your own server.** One host running four application services beside
  PostgreSQL, Redis and S3-compatible storage; source available under
  PolyForm Noncommercial.

What is deliberately still missing is listed under
[Not built](#not-built).

## A look around

These are screenshots of the running application in a throwaway workspace
filled with made-up English example pages. Parts of the interface are still
German in every language, which the pictures show as it is (issue #98).

![The task database shown as a board with the columns Backlog, In progress, Review and Done; each card carries a priority tag, a due date and an hour estimate.](docs/images/readme/database-board.webp)

<sub>A database as a board, grouped by its status column. Every card is a page of its own.</sub>

![The AI side panel next to the open page: the question "Which milestones of this pilot are still open, and which task is due next?" answered with the open milestones and a table of the next tasks read from the task database.](docs/images/readme/ai-panel.webp)

<sub>The AI side panel answering about the open page. It looked up the task database with its tools on its own.</sub>

![The knowledge map: the workspace's pages as glowing points on a dark background, joined by lines for references, similarity and the page tree, with a legend, a time slider and a field to ask the map a question.](docs/images/readme/knowledge-map.webp)

<sub>The knowledge map: every page as a point, every reference as a line.</sub>

![The command palette open over the page with the query "rain", listing matching pages with an excerpt of where each one matches, and the search backend named at the bottom.](docs/images/readme/command-palette.webp)

<sub>The command palette searches pages, places and actions from anywhere with <code>Ctrl + K</code>.</sub>

How the pictures are made, and how to make them again, is in
[`docs/local-development.md`](docs/local-development.md#readme-screenshots).

**Contents:** [What it does](#what-it-does) ·
[Stack](#stack) · [Quick start](#quick-start) · [Commands](#commands) ·
[Repository layout](#repository-layout) · [Documentation](#documentation) ·
[Not built](#not-built) · [Licence](#licence)

## What it does

Every function is described in the **[handbook](docs/manual/README.md)**: what it
is for, where it is and how to use it. New here? Begin with its
[quick start](docs/manual/quickstart.md). Inside eXocortex the same descriptions
are behind the question mark, in eight languages.

| Area                                                                  | In short                                                                                      |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [Pages and the editor](docs/manual/pages-and-editor.md)               | blocks, live co-editing, comments, diagrams, interactive figures, content shown in two places |
| [Workspaces and navigation](docs/manual/workspaces-and-navigation.md) | nested pages, roles, a start page of your own, templates, overviews that write themselves     |
| [Search](docs/manual/search.md)                                       | full text and meaning, `Ctrl + K` for everything, saved searches, a map of all pages          |
| [Databases and calendars](docs/manual/databases.md)                   | tables, boards, galleries, calendars, relations, formulas, columns an AI fills                |
| [Files and capture](docs/manual/files-and-capture.md)                 | files up to 10 GB, text from scans, an inbox, a web clipper, import from Notion               |
| [Working together](docs/manual/collaboration.md)                      | history, work items, one list of what waits for you, changes proposed and decided             |
| [The AI chat](docs/manual/ai-chat.md)                                 | reads and writes with tools, asks back, every change can be taken back                        |
| [Telegram and voice](docs/manual/telegram-and-voice.md)               | the same chat away from the browser                                                           |
| [AI providers and protection](docs/manual/ai-providers-and-limits.md) | your own keys, who sees your text, writing locked after foreign text                          |
| [Automations and workflows](docs/manual/automations-and-workflows.md) | rules, schedules, several steps with agents and approvals                                     |
| [Connecting agents](docs/manual/connecting-agents.md)                 | an MCP server with the same capabilities, narrow tokens, the Android app, a memory            |
| [Sharing and publishing](docs/manual/sharing-and-publishing.md)       | read-only links, grants to a person, PDF, LaTeX projects                                      |
| [Administration](docs/manual/administration.md)                       | invitations, models, cost, storage, retention                                                 |

The same in technical detail, with the issue and the decision behind each entry,
is in [`docs/what-works.md`](docs/what-works.md).

## Stack

| Layer    | Choice                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Runtime  | Node.js 24 LTS, pnpm 11, Turborepo 2                                                                                                 |
| Frontend | Next.js 16 (App Router), React 19, Tailwind CSS 4, shadcn/ui on Base UI, Lucide, TanStack Query                                      |
| Editor   | Tiptap 3, ProseMirror, Yjs, Hocuspocus, `y-indexeddb`                                                                                |
| API      | NestJS 12 with the Fastify adapter, REST + OpenAPI, Socket.IO gateway                                                                |
| Data     | PostgreSQL 17 with `pgvector` and `pg_trgm`, Prisma 7                                                                                |
| Jobs     | BullMQ 6 on Redis 8                                                                                                                  |
| Storage  | S3-compatible (MinIO locally, any S3 provider through `S3_*`)                                                                        |
| Auth     | Better Auth 1.7 with the Prisma adapter                                                                                              |
| AI       | provider-neutral contracts, one Chat Completions transport for OpenRouter and subscription presets, a mock provider for offline work |
| Agents   | one tool catalogue over stdio MCP and `POST /api/mcp`                                                                                |
| Tracing  | OpenTelemetry SDK over OTLP/HTTP, optional and off by default                                                                        |
| Tests    | Vitest 5, Playwright 1.63                                                                                                            |

## Quick start

```bash
# 1. Runtime
nvm use                     # Node 24 (see .nvmrc)
corepack enable
pnpm install

# 2. Configuration
cp .env.example .env
# generate real secrets:
#   openssl rand -hex 32   -> BETTER_AUTH_SECRET
#   openssl rand -hex 32   -> COLLABORATION_TICKET_SECRET

# 3. Infrastructure (PostgreSQL, Redis, MinIO, Mailpit)
pnpm infra:up

# 4. Database
pnpm db:migrate
pnpm db:seed                # prints one-time development credentials

# 5. Run everything
pnpm dev
```

Then open <http://localhost:3210>. Mailpit is at <http://localhost:8026>, the
MinIO console at <http://localhost:9111>, the OpenAPI document at
<http://localhost:3211/docs>.

Details, ports and troubleshooting: [`docs/local-development.md`](docs/local-development.md).

## Commands

| Command                                    | Purpose                                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `pnpm install`                             | install all workspace dependencies                                                                      |
| `pnpm infra:up` / `pnpm infra:down`        | start/stop the Docker infrastructure                                                                    |
| `pnpm dev`                                 | run web, api, collaboration and worker in watch mode                                                    |
| `pnpm build`                               | build every package and application                                                                     |
| `pnpm lint`                                | dependency boundaries, then oxlint, then ESLint                                                         |
| `pnpm typecheck`                           | catalogue keys first, then strict TypeScript: sources, operator scripts, tooling, inside a memory limit |
| `pnpm test:unit`                           | every test that needs no infrastructure                                                                 |
| `pnpm test:integration`                    | `*.integration.test.ts` on a throwaway stack                                                            |
| `pnpm test`                                | both halves at once                                                                                     |
| `pnpm test:gates`                          | proves each hard gate can still go red                                                                  |
| `pnpm test:e2e`                            | Playwright suite against a running deployment                                                           |
| `pnpm test:styleguide`                     | screenshots, axe and keyboard checks on the styleguide                                                  |
| `pnpm security-lab:up` / `test` / `down`   | the security lab: a closed copy with synthetic data, its PR suite and report, and its removal           |
| `pnpm security-lab:static`                 | Semgrep and Trivy in pinned containers: project rules, dependencies, configuration, images              |
| `pnpm security-lab:zap`                    | OWASP ZAP against the running lab, passive; the active scan only when asked twice                       |
| `pnpm security-lab:sandbox`                | the LaTeX container broker as built, asked for probe containers on the host (#180)                      |
| `pnpm security-lab:release`                | the release suite: static checks with images, broker, lab and suite, ZAP, down, one report per commit   |
| `pnpm db:migrate` / `db:seed` / `db:reset` | database lifecycle                                                                                      |
| `pnpm format`                              | Prettier                                                                                                |
| `pnpm i18n:translate --all`                | translate new or changed German messages                                                                |

Before handing work over there is one entry point rather than ten:
`bash scripts/build.sh` runs the hard gates (secret scanning and the
dependency advisory check among them), the
sequential build and the checks; `bash scripts/deploy.sh` adds a review of the change by a separate
Claude process (no approval, no rollout), migrations, nginx, the units and the readiness probes. On the deployment host a commit reaches `master` on GitHub only after it is live; a push hook holds that order. `.github/workflows/build.yml` runs the same script on every
push and pull request, on a machine that has never seen this repository before
— [`docs/release-pipeline.md`](docs/release-pipeline.md) says what that adds and what it does
not.

## Repository layout

```text
apps/web              Next.js frontend; no database, Redis or storage access
apps/api              NestJS REST API, Better Auth, realtime gateway; owns business logic
apps/collaboration    Hocuspocus server, binary Yjs persistence, ticket verification
apps/worker           BullMQ worker: materialization, indexing, AI runs, maintenance
apps/mcp              stdio JSON-RPC MCP server for external clients

packages/ai           provider-neutral AI contracts, Chat Completions transport (OpenRouter, presets), mock provider, runner contracts
packages/auth         Better Auth, policies, session verification, collaboration tickets
packages/calendar     iCalendar parsing and serialization, recurrence, reminders
packages/config       runtime-validated environment schemas
packages/contracts    zod schemas for REST DTOs, WebSocket events, job payloads
packages/database     Prisma schema, migrations, order keys, tree helpers, search adapters
packages/editor       canonical Tiptap schema, block ids, Markdown, Yjs materialization
packages/features     the feature registry: what a person can do here, in a person's words
packages/i18n         the interface languages: message catalogues, locale negotiation, translator
packages/logger       structured logging, correlation ids, OpenTelemetry tracing
packages/mail         SMTP transport and the typed mail templates, shared by API and worker
packages/mcp-tools    the one tool catalogue, shared by apps/mcp and the built-in AI
packages/queue        typed BullMQ queues, workers, Redis event bus
packages/sandbox      the container broker, the only holder of the Docker socket, and its client
packages/storage      S3-compatible object storage, MIME sniffing, image downscaling
packages/ui           design tokens, shadcn components on Base UI, layout primitives

docs/adr/             architecture decision records
deploy/               nginx, systemd units, backup scripts, the render image
e2e/                  Playwright browser and API tests
security-lab/         the security lab: a closed copy with synthetic data, its PR and release suites, static checks, ZAP and the broker check
integrations/         the Hermes memory provider (Python, standard library only)
tools/                the Claude Code plugin: MCP server, memory hooks, setup skill
```

## Documentation

| Document                                                               | Contents                                                                               |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [`docs/manual/`](docs/manual/README.md)                                | the handbook for people who use eXocortex                                              |
| [`docs/what-works.md`](docs/what-works.md)                             | what works today in technical detail, with the issue or decision behind each entry     |
| [`docs/architecture.md`](docs/architecture.md)                         | system overview, data flow, extension recipes                                          |
| [`docs/local-development.md`](docs/local-development.md)               | setup, ports, seeding, troubleshooting                                                 |
| [`docs/security.md`](docs/security.md)                                 | every security rule and where it is enforced                                           |
| [`docs/security-launch-checklist.md`][launch]                          | what has to hold before tenants from outside: the release suite and the approval       |
| [`docs/ui-system.md`](docs/ui-system.md)                               | design tokens, shadcn workflow, accessibility                                          |
| [`docs/editor-extensions.md`](docs/editor-extensions.md)               | editor schema, adding nodes, migrations                                                |
| [`docs/collaboration.md`](docs/collaboration.md)                       | Yjs, Hocuspocus, tickets, offline behaviour                                            |
| [`docs/database-views.md`](docs/database-views.md)                     | database properties, the four view types, the query engine                             |
| [`docs/ai-architecture.md`](docs/ai-architecture.md)                   | provider contract, runners, isolation rules                                            |
| [`docs/background-jobs.md`](docs/background-jobs.md)                   | queues, maintenance tasks, idempotency, failure handling                               |
| [`docs/privacy-data-lifecycle.md`](docs/privacy-data-lifecycle.md)     | personal data per system: purpose, retention periods, deletion, export, restore (#150) |
| [`docs/mail.md`](docs/mail.md)                                         | synchronous and queued mail, templates, what is logged                                 |
| [`docs/notifications.md`](docs/notifications.md)                       | occasions, channels, where a preference is stored                                      |
| [`docs/mcp.md`](docs/mcp.md)                                           | the tool catalogue, both transports, adding a tool                                     |
| [`docs/i18n.md`](docs/i18n.md)                                         | interface languages, message catalogues, the translation tool, gates                   |
| [`docs/capability-matrix.md`](docs/capability-matrix.md)               | generated: which client reaches which route                                            |
| [`docs/admin.md`](docs/admin.md)                                       | settings, their scopes, the admin area                                                 |
| [`docs/automations.md`](docs/automations.md)                           | triggers, actions, the allowlist                                                       |
| [`docs/render.md`](docs/render.md)                                     | Markdown to PDF, Pandoc templates, the render container                                |
| [`docs/projects.md`](docs/projects.md)                                 | LaTeX projects, the file tree, the build runner                                        |
| [`docs/overview-pages.md`](docs/overview-pages.md)                     | digests, composition, when a refresh costs anything                                    |
| [`docs/templates.md`](docs/templates.md)                               | page templates: the sidecar, the copy, the title pattern                               |
| [`docs/saved-queries.md`](docs/saved-queries.md)                       | saved searches, smart views, query blocks, the query model                             |
| [`docs/sharing.md`](docs/sharing.md)                                   | page shares, public links, page-scoped tokens                                          |
| [`docs/app-sign-in.md`](docs/app-sign-in.md)                           | sign-in for the native apps: client, endpoints, tokens, what an app may reach          |
| [`docs/work-items.md`](docs/work-items.md)                             | delegated work: the item, its history, runs, who may change what                       |
| [`docs/attention.md`](docs/attention.md)                               | what waits on a person: raising, settling, answering, who sees what                    |
| [`docs/changesets.md`](docs/changesets.md)                             | proposed changes: proposing, applying, stale changes, the write mode                   |
| [`docs/workflows.md`](docs/workflows.md)                               | agent workflows: the graph, versions, runs, the editor                                 |
| [`docs/evals.md`](docs/evals.md)                                       | replaying agent tasks and comparing the results                                        |
| [`docs/agent-profiles.md`](docs/agent-profiles.md)                     | agent profiles: roles, how a run is held to one, confinement                           |
| [`docs/features.md`](docs/features.md)                                 | the feature registry, the coverage gate, writing an entry                              |
| [`docs/command-palette.md`](docs/command-palette.md)                   | `Strg + K`: the command registry, contexts, the coverage gate                          |
| [`docs/observability.md`](docs/observability.md)                       | logs, health, tracing: what is recorded and what never is                              |
| [`docs/deviations.md`](docs/deviations.md)                             | where the implementation deviates from the brief and why                               |
| [`docs/design-review-2026-09-20.md`](docs/design-review-2026-09-20.md) | a dated snapshot: where the interface drifts from its own design system                |
| [`docs/design-system-inventory.md`](docs/design-system-inventory.md)   | what the interface owns, what is canonical, duplicate or undecided                     |
| [`AGENTS.md`](AGENTS.md)                                               | rules for automated agents, including the documentation rule                           |
| [`CLAUDE.md`](CLAUDE.md)                                               | rules for Claude Code sessions                                                         |
| [`docs/release-pipeline.md`](docs/release-pipeline.md)                 | build, review gate, deploy and push hook of the maintainers' own installation          |
| [`deploy/README.md`](deploy/README.md)                                 | running eXocortex on a server of your own                                              |

[launch]: docs/security-launch-checklist.md

The architecture decision records are in [`docs/adr/`](docs/adr/); `CLAUDE.md`
lists the ones a change must not silently reverse.

## Not built

Deliberately absent, while the architecture leaves room for each:

- public sharing of a whole workspace (a page and its subtree can be shared,
  ADR-044), billing, subscriptions. The native Android app is its own
  repository; this one has its sign-in (ADR-138), its run stream (ADR-139)
  and its signed decisions (ADR-140). The release app has no signing
  certificate yet, so only the debug build under the development switch can
  hand in a key today
- real Claude Code / Codex execution. `packages/ai/src/agent-runners.ts`
  defines the contract and `createUnimplementedRunner()` throws rather than
  pretending; when they are built they run from `apps/worker` in a container
- granular per-block permissions
- stdio MCP servers, OAuth-only MCP servers and servers on a private address.
  The built-in AI reaches only public `https` servers with no credential, a
  bearer token or a named header (ADR-086, issue #196)
- Jev acting on a search or a memory capture. Both are measured in shadow
  mode only, until real records say whether it is worth it (ADR-127)
- deciding a proposal (a changeset) over Telegram: its approval is announced
  there and decided in the browser, where its preview is (ADR-119, ADR-137)
- legal values for the retention periods: the mechanism is there, every
  period defaults to "keep for ever" until the deployment's owner decides
  (issue #150)
- horizontal scaling beyond one host. The Redis event bus is the boundary that
  makes it possible, and nothing has been run against a second instance

## Keeping this file honest

`scripts/check-docs-current.mjs` is a hard gate in `scripts/build.sh`. It reads
the packages, queues, maintenance tasks, compose services and systemd units out
of the source and fails the build when a central document stops naming one, and
it fails on claims the tree disproves. The rule about when to update which
document is in [`AGENTS.md`](AGENTS.md).

## Licence

[PolyForm Noncommercial 1.0.0](LICENSE). eXocortex is **source available, not
open source**: read it, run it, host it, change it and pass it on, for any
noncommercial purpose. Charities, schools, public research and government bodies
are named in the licence as permitted uses. Making money with it is the one
thing the licence does not grant by itself.

Commercial use is a conversation rather than a refusal: johanna@hannapanda.de.
Individual grants that differ from this are recorded in
[`LICENSE-GRANTS.md`](LICENSE-GRANTS.md), and what a pull request means for the
licence is in [`CONTRIBUTING.md`](CONTRIBUTING.md).

Nothing in the dependency tree contradicts that choice: of 852 packages, 685 are
MIT and 87 Apache-2.0, and there is no GPL or AGPL anywhere. The four weak
copyleft components (`sharp`'s libvips under LGPL, `elkjs` under EPL, `ical.js`
and `lightningcss` under MPL) are file-scoped and installed rather than
vendored. The one binary asset in the repository, `Neuropol.otf`, is CC0; its
own name table says so.

Keeping it that way is a rule and not a preference: an AGPL dependency linked
into the bundle would force the whole work to be AGPL, which this licence cannot
be. See ADR-027.
