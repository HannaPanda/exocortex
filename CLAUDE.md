# CLAUDE.md — instructions for Claude Code sessions in this repository

eXocortex is a self-hostable, collaborative workspace and external brain. This
file is the contract for automated sessions. Read it before changing code.

## Non-negotiable rules

1. **Use the shadcn skill and the shadcn MCP server for UI work.**
   The MCP server is configured in `.mcp.json` (it runs with `-c packages/ui`, so
   it reads `packages/ui/components.json`). Before writing any component:
   - search the configured registries through MCP
     (`list_items_in_registries`, `search_items_in_registries`)
   - read the current source and docs (`view_items_in_registries`,
     `get_item_examples_from_registries`, `shadcn docs <component>`)
   - install with the official CLI: `cd packages/ui && pnpm dlx shadcn@4.16.1 add <name>`
   - only then adapt the installed source to the eXocortex design system
2. **Search existing components before creating new ones.**
   `packages/ui/src/components/ui` and `packages/ui/src/components` first,
   the shadcn registry second, a new primitive last.
3. **Never introduce a second UI framework.** No Material UI, Chakra, Ant Design,
   Mantine or Bootstrap. Primitives come from `@base-ui/react`.
   The public shadcn registry ships Radix-based sources; adapt them to Base UI
   (see `packages/ui/src/components/ui/button.tsx` for the pattern) and remove the
   `radix-ui` dependency again.
4. **Never bypass the package boundaries.** They are enforced twice:
   `scripts/dependency-graph.mjs` (checked by `scripts/check-dependency-boundaries.mjs`
   during `pnpm lint`) and `no-restricted-imports` in `.oxlintrc.json`, which
   is generated from the same graph by `scripts/generate-oxlint-config.mjs`.
   In particular `apps/web` must never import `@exocortex/database`,
   `@exocortex/queue`, `@exocortex/storage`, `@exocortex/ai` or `@exocortex/logger`.
5. **Markdown is never the canonical collaborative state.** The canonical state is
   the binary Yjs update stored in `DocumentContent.yjsState`. ProseMirror JSON,
   plain text and Markdown are derived by the materialization job and may be
   rebuilt at any time. Never write a feature that edits Markdown and treats it as
   the truth.
6. **Never execute CLI agents inside the API, the Next.js server or the
   collaboration server.** Claude Code and Codex runners must run in an isolated
   worker or container (`packages/ai/src/agent-runners.ts`, `apps/worker`).
7. **No `any`.** If an external library forces it, isolate it behind a typed
   wrapper and document why (see `packages/editor/src/yjs.ts`).
8. **Visible UI text lives in the message catalogues, and German is their
   source.** `packages/i18n/src/messages/de` is written by a person; the other
   locales are translated from it with `pnpm i18n:translate` in the same
   commit series, and `scripts/check-i18n.mjs` refuses a catalogue whose keys,
   ICU arguments or translation state have drifted (ADR-062). New interface
   text goes through `useTranslations()`, never inline: the ratchet in
   `scripts/check-i18n-literals.mjs` lets a file's inline German only shrink.
   Code, comments, logs, identifiers and API error codes are English.
9. **No hardcoded colours.** Use the semantic tokens from
   `packages/ui/src/tokens.css` through Tailwind utilities. The single exception
   is the brand amber in `packages/ui/src/components/logo.tsx`: a logo keeps its
   colour when the surface underneath it changes.
10. **The brand is written `eXocortex`** — small `e`, capital `X` — in every
    string a human reads: UI text, page titles, email subjects, documentation,
    headings, and at the start of a sentence. Technical identifiers keep the
    plain lowercase form and must never be renamed in a search-and-replace:
    the `@exocortex/*` package names, the `exocortex-*` CSS class prefix, the
    `exocortex` cookie prefix, `exocortex.ai.*` local-storage keys, the
    `exocortex:*` NestJS metadata keys, `EXOCORTEX_*` environment variables,
    `data-testid` values, the domain, the systemd units and the database name.
11. **Every feature change must be reflected in the MCP surface.**
    `packages/mcp-tools` is the single tool catalogue: it serves both the external
    stdio MCP server (`apps/mcp`) and the built-in AI's tool loop in
    `apps/worker`. If a change adds, alters or removes something a human can do
    in the application, the same capability must be added, altered or removed in
    the catalogue in the same commit series — with a REST endpoint behind it,
    because the catalogue only ever calls the API. A pull request that extends the
    UI without extending the catalogue is incomplete. Recipe: `docs/mcp.md`.
12. **The browser, the built-in AI and MCP reach the same capabilities.**
    ADR-025: if the product can do it, all three can do it. A tool goes on both
    agent surfaces (`surfaces: ['mcp', 'ai']`) unless there is a reason in
    `SURFACE_EXEMPT` in `scripts/check-capability-parity.mjs`, and a route the
    browser calls that no tool reaches needs a reason in `EXEMPT` in
    `scripts/check-mcp-catalog.mjs`. Parity is semantic: a drag is not a
    feature, `move` is. Read-side parity counts too — status, errors and
    results have to be machine-readable, and an asynchronous feature offers the
    whole loop (start, status, diagnostics, result, retry, cancel).
    Regenerate `docs/capability-matrix.md` with
    `node scripts/check-capability-parity.mjs --write` in the same commit
    series.
13. **Documentation moves with the code, in the same commit series.**
    The central documents are what the next session believes about this system
    before it reads a line of code, so a stale one produces wrong work rather
    than a cosmetic blemish (issue #58). `AGENTS.md` carries the table of what
    to update when, and `scripts/check-docs-current.mjs` is the hard gate under
    it: it reads the packages, queues, maintenance tasks, compose services and
    systemd units out of the source and fails the build when a document stops
    naming one, plus a list of claims paired with the file that disproves them.
    Two habits the gate cannot enforce: `docs/what-works.md` and the README's
    "Not built" section describe today, and a sentence calling something
    planned or deferred is a claim that has to be deleted the day it stops
    being true.
14. **The licence is PolyForm Noncommercial 1.0.0, and the project is called
    source available, never open source.** A restriction on the field of use is
    exactly what that term excludes, so the wrong word in a README or a landing
    page is a false statement about what a reader is allowed to do. Two things
    follow for code: no dependency under GPL or AGPL may enter `apps/` or
    `packages/`, because a copyleft licence would force the combined work to be
    something this licence cannot be; and contributions carry the grant in
    `CONTRIBUTING.md`, which is what keeps relicensing possible at all.
    Individual exceptions live in `LICENSE-GRANTS.md`, never in `LICENSE`.
15. **A capability a person cannot discover is a capability nobody has.**
    `packages/features` is the registry of what this deployment can do, and
    its words (title, summary, paragraphs, where to find it) are written in
    the `features` namespace of the German message catalogue under the entry's
    id, in the words somebody would use to ask for it; `/hilfe` and
    `exo_features` serve both halves in the reader's language. Every MCP tool, every screen in `apps/web` and every
    automation trigger has to be claimed by an entry, or
    `scripts/check-feature-coverage.mjs` goes red; a claim that no longer
    matches anything goes red too, and so do an entry without its words and
    words for an id that is gone. So a feature change adds or amends an entry
    in the same commit series, and `since` is the day it goes live, because
    that date is what tells every reader it is new to them (ADR-040). The gate
    counts, it cannot read: an entry that is complete and wrong passes, which
    is why the summary is written for the person and not for the counter.
    The entry also gets its place in the handbook (`docs/manual/`): its id in a
    chapter's marker, then `node scripts/check-manual.mjs --write`, which quotes
    the English words; the gate goes red without it (issue #440).
16. **A place or an action a person looks for belongs in the command palette.**
    `Strg + K` is a way into the whole application, not a side feature kept
    up afterwards (issue #148). A feature that brings a screen, a settings
    group, a frequent action, a function hidden in a menu or actions that
    depend on the open page brings its palette commands in the same commit
    series, registered in `apps/web/src/components/palette`, with search words
    in the catalogue. `scripts/check-palette-coverage.mjs` goes red for a
    screen no command opens and no reason excuses, for a command opening a
    screen that is gone, and for a settings group without search words; the
    rest is the recipe in `docs/command-palette.md`. Editor formatting stays in
    the slash menu.
17. **An open vulnerability is described in private, and a public text says
    only what class of problem it is.** The repository and its issues are
    public (issue #185). A new, unfixed finding goes into a private GitHub
    security advisory or a page in the deployment's own workspace; a public
    issue, comment, pull request or commit message carries the problem class,
    the impact, the priority and the acceptance criteria, and never an attack
    chain, a payload, an internal host, port or address, or which live setting
    makes it reachable. The same holds for a document naming a limit that is
    still open. After the fix is live, what to publish is decided, not
    defaulted; published text is corrected, never quietly deleted, and the
    history is never rewritten for cosmetics. The full rule is in
    `docs/security.md` under "Writing about a vulnerability in public", the
    reporting path in `SECURITY.md`.

## The design skills, and which one answers what

Four skills touch the interface, and they are deliberately not interchangeable.
Running all four on one screen produces four opinions and no decision, so pick
by the question being asked.

| Skill                                                                | Role                                                                                                                                            | Ask it                                                                                  |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `impeccable` (plugin `impeccable@impeccable`)                        | The primary design, redesign and polish workflow. Writes code.                                                                                  | "Build this surface", "polish settings", "this screen has no hierarchy"                 |
| `frontend-design` (plugin `frontend-design@claude-plugins-official`) | Art direction, and the counterweight to generic AI aesthetics: interchangeable layouts, default typography, decorative gradients.               | "Does this look like every other AI-built app?", "what is this screen's point of view?" |
| `web-design-guidelines` (`.claude/skills/`, pinned)                  | The objective pass: accessibility, focus states, forms, keyboard handling, responsive behaviour, typography, motion. States defects, not taste. | "Review this component against web best practice"                                       |
| `anti-ui-slop`                                                       | Not installed. It is `impeccable` 4.1.1 repackaged, so it would be the same skill twice, one version older, under different words.              | --                                                                                      |

Two things that make the order matter: `impeccable` owns `PRODUCT.md` and
`DESIGN.md` in the repository root and reads them before it designs anything, so
its context is the product rather than the screen; and `web-design-guidelines`
runs last, because an objective defect list is worth most against a surface
somebody has already decided about.

The guidelines skill is pinned on purpose. The upstream version fetches its
rules from a moving branch on every run, which would mean two reviews of the
same file could disagree without anybody deciding anything. The copy in
`.claude/skills/web-design-guidelines/guidelines.md` is verbatim at a reviewed
commit, and `update.sh` beside it shows the diff before it adopts a new one.

Rule 1 stands unchanged: components still come from the shadcn skill and the
shadcn MCP server, whichever design skill asked for them.

### The design system workflow

Every UI change follows `DESIGN.md` §7. The rules themselves live there and are
not repeated here; what this file enforces is the order:

- check the existing design system first: `packages/ui`, `/design-system`, the
  inventory, `DESIGN.md`
- reuse the existing component or pattern; extend it only with a written reason
- no arbitrary visual values: colours are tokens (a hard gate refuses a
  literal), and a new token is a decision with an entry in `DESIGN.md`
- two plausible visual answers go into "Experimente" on `/design-system` for a
  person to decide, never quietly into the product; product code never imports
  an experiment
- when the public UI contract changes, update the canonical example on
  `/design-system` in the same commit series
- run `pnpm test:styleguide`; a changed screenshot baseline is committed on its
  own, with the decision it records, and never just to turn a build green

## Repository map

| Path                                  | Responsibility                                                                                                                                                                                                                                      |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`                            | Next.js frontend (App Router). No direct database, Redis or storage access.                                                                                                                                                                         |
| `apps/api`                            | NestJS + Fastify REST API, Better Auth handler, Socket.IO gateway. Owns business logic.                                                                                                                                                             |
| `apps/collaboration`                  | Hocuspocus server, binary Yjs persistence, ticket verification.                                                                                                                                                                                     |
| `apps/worker`                         | BullMQ worker: materialization, search indexing, AI runs, maintenance.                                                                                                                                                                              |
| `apps/mcp`                            | stdio JSON-RPC MCP server for external clients (Hermes, Claude Code).                                                                                                                                                                               |
| `packages/mcp-tools`                  | The one tool catalogue: shared by `apps/mcp` and the worker's AI tool loop.                                                                                                                                                                         |
| `packages/config`                     | Runtime-validated environment schemas.                                                                                                                                                                                                              |
| `packages/contracts`                  | zod schemas for REST DTOs, WebSocket events, job payloads.                                                                                                                                                                                          |
| `packages/database`                   | Prisma schema, migrations, order keys, tree helpers, full-text and hybrid search adapters.                                                                                                                                                          |
| `packages/auth`                       | Better Auth setup, session verification, authorization policies, collaboration tickets.                                                                                                                                                             |
| `packages/features`                   | The feature registry: one hand-written entry per capability, in the words a person would use. Data only, typed against the wire contract.                                                                                                           |
| `packages/i18n`                       | The interface languages: the message catalogue per locale (German is the source), locale negotiation, the translation state and glossary the translation tool keeps.                                                                                |
| `packages/editor`                     | Canonical Tiptap schema, block IDs, block catalog, Markdown, Yjs materialization.                                                                                                                                                                   |
| `packages/queue`                      | Typed BullMQ queues, workers, Redis event bus.                                                                                                                                                                                                      |
| `packages/sandbox`                    | The container broker (`exocortex-sandbox`): the only process holding the Docker socket, one hardened container shape, and the client the worker asks it with. No dependencies.                                                                      |
| `packages/storage`                    | S3-compatible object storage, MIME sniffing, image downscaling.                                                                                                                                                                                     |
| `packages/ai`                         | Provider-neutral AI contracts, OpenRouter, embeddings, mock provider, runner contracts.                                                                                                                                                             |
| `packages/calendar`                   | iCalendar parsing and serialization, recurrence expansion, reminder scheduling.                                                                                                                                                                     |
| `packages/logger`                     | Structured logging, correlation ids, the redaction list, the tracer and its OpenTelemetry implementation.                                                                                                                                           |
| `packages/mail`                       | The SMTP transport and the typed mail templates. The only code here that opens a connection to a relay; it reaches no database and decides no recipient.                                                                                            |
| `packages/ui`                         | Design tokens, shadcn components on Base UI, layout primitives, states.                                                                                                                                                                             |
| `e2e`                                 | Playwright browser and API tests.                                                                                                                                                                                                                   |
| `security-lab`                        | The security lab (ADR-133): a closed copy, on internal networks with synthetic data, its PR and release suites (HTTP, browser, a controlled target), the broker check, the static checks (Semgrep, Trivy) and ZAP. Depends on no workspace package. |
| `integrations/hermes-memory-provider` | The Hermes memory provider: a small Python package that checkpoints a conversation into this deployment before Hermes compacts it away. Standard library only, and it fails closed.                                                                 |
| `tools/claude-code-plugin`            | The Claude Code plugin: the MCP server over HTTP, the SessionStart/SessionEnd hooks that make this deployment Claude Code's memory, and the setup skill. Plain Node, no dependencies, silent on failure.                                            |

## Commands

```bash
pnpm install
pnpm infra:up          # PostgreSQL, Redis, MinIO, Mailpit
pnpm db:migrate
pnpm db:seed           # prints one-time credentials
pnpm dev
```

Before handing work over, and before rolling anything out, there is one entry
point rather than four:

```bash
bash scripts/build.sh  # working tree, hard gates, sequential build, lint,
                       # format, typecheck, gate tests, tests. Starts no service.
bash scripts/deploy.sh # build.sh, then a review of the change by a separate
                       # read-only Claude (no approval, no rollout), then
                       # migrations, nginx, the four units, readiness, and the
                       # deploy marker last. Push after it, never before
                       # ("Deploy gates" below).
```

`build.sh` is the one to reach for: it runs the eighteen hard gates that have no
bypass (package boundaries, `.env.example` sync, brand spelling, semantic
colours, MCP catalogue completeness, capability parity, feature registry
coverage, command palette coverage, the user handbook, documentation currency, the unit/integration test split, typecheck
coverage, migration reproducibility, message catalogue parity, the message
keys the code uses, the inline text ratchet, secret scanning, dependency
advisories) as well as the checks below, in
the right order and without racing the live units for memory. Every heavy step
runs inside a memory limit of its own (`scripts/memory-scope.sh`, issue #325):
`EXOCORTEX_BUILD_MEMORY_MAX` (default 5G) for builds, linters and tests,
`EXOCORTEX_TYPECHECK_MEMORY_MAX` (default 4G) for the typecheck, `off` for
none, and no limit where there is no systemd user session (the CI runner).
`docs/release-pipeline.md` explains what each step does.

The same script is the whole of `.github/workflows/build.yml`: the CI installs
Node, pnpm and nothing else, then runs `bash scripts/build.sh`. A check that has
to happen in CI belongs in that script, never in the workflow file, otherwise
there are two rulebooks and the deployment host follows the older one.

The individual commands still exist and are useful while iterating:

```bash
pnpm build
pnpm lint              # dependency boundaries, then oxlint, then ESLint --
                       # both linters over the whole repository, scripts/ and
                       # e2e/ included. oxlint carries almost all of the policy
                       # (.oxlintrc.json is generated, do not edit it);
                       # eslint.config.mjs holds only what oxlint cannot say.
pnpm lint:fix          # the mechanical half of both
pnpm format            # Prettier over the tree; format:check is what build.sh runs
pnpm typecheck         # key gate first, then turbo at concurrency 4, inside
                       # EXOCORTEX_TYPECHECK_MEMORY_MAX, each tsc admitted by
                       # its measured peak (scripts/typecheck.sh)
pnpm test:unit         # every test that needs no infrastructure, in every
                       # workspace -- this is what build.sh and CI run, on
                       # half the cores (scripts/run-tests.mjs, issue #313;
                       # EXOCORTEX_TEST_CPUS=all|<n> to change the budget)
pnpm test:integration  # only `*.integration.test.ts` -- brings up its own
                       # throwaway Postgres and Redis, and can reach no other
pnpm test              # both halves at once
pnpm test:gates        # proves each gate can still go red
pnpm test:e2e          # Playwright (needs a running deployment)
pnpm i18n:translate --all  # translate new or changed German messages into
                       # every locale; hand-corrected ones are reported, not
                       # overwritten (docs/i18n.md)
pnpm test:styleguide   # screenshot baselines, axe and keyboard checks on
                       # /design-system (needs the web build and Docker);
                       # test:styleguide:update rewrites the baselines
pnpm security-lab:up   # the security lab: a closed copy with synthetic data
pnpm security-lab:test # its PR suite and report (security-lab/reports/)
pnpm security-lab:down # removes all of it; build.sh --security-lab runs the
                       # three in a row, and the CI does (ADR-133)
pnpm security-lab:static # Semgrep and Trivy in pinned containers, no lab
                       # needed; build.sh runs it without the images first
pnpm security-lab:zap  # OWASP ZAP against the running lab, passive; the
                       # active scan only with --active and
                       # SECURITY_LAB_ZAP_ACTIVE=1. Never in CI
pnpm security-lab:sandbox # #180: the container broker as built, asked for
                       # probe containers on the host while the lab is down
pnpm security-lab:release # the release suite: static --release, sandbox
                       # --release, up, test, zap, down, one report per
                       # commit (security-lab/reports/release/)
```

Typecheck through `pnpm typecheck`, never with a bare `tsc` inside a workspace:
`pnpm typecheck` for everything, `pnpm typecheck --filter=@exocortex/web` for
one workspace (any turbo argument passes through). Turbo builds the packages a
workspace depends on first (`dependsOn: ["^build"]`); a bare `tsc` checks
against whatever `dist/` happens to be lying around. A namespace the German
catalogue lacks makes tsc explain every `t()` against the whole catalogue: a
stale `dist/` of `@exocortex/i18n` took it past 6 GB in October, a missing
`database.aiFill` past 5 GB on 2026-11-27, and both times the live units on
this host starved. So `pnpm typecheck` first runs `scripts/check-i18n-keys.mjs`
(three seconds, file and line of every missing namespace or literal key), then
turbo at a concurrency of four inside `EXOCORTEX_TYPECHECK_MEMORY_MAX`, which
ends a runaway tsc with a message instead of letting it take the host. Every
workspace calls tsc through `scripts/tsc-in-budget.mjs`: inside that limit a
project starts only when the peak it needed last time fits beside the ones
already running, and the peaks are re-measured on every run
(`node_modules/.cache/exocortex/typecheck-peaks.json`). So the step no longer
fails because turbo happened to put api, web and mcp-tools side by side, and
nobody keeps a list of heavy projects; a workspace script that calls a bare
`tsc` instead loses that. `pnpm turbo run typecheck` directly gets
neither; do not use it on this host. Add new keys to the German catalogue
before the component that reads them, and build `@exocortex/i18n` before
type-checking (`docs/i18n.md`).

A test belongs to one half or the other by its file name, and the test-split
gate enforces it: `*.integration.test.ts` may open a database, Redis or storage
connection, and nothing else may. Adding a test that needs infrastructure means
naming it that way; adding a workspace with tests means giving it the two
scripts, or `turbo run test:unit` walks past it and its tests run nowhere.

## Deploy gates

Every change goes the same way, in this order (issue #422):

1. Implement and commit.
2. `bash scripts/build.sh` until it is green.
3. `bash scripts/deploy.sh`. After the build, a separate, read-only Claude
   process reviews the diff since the live commit and decides; nothing on the
   live system changes before it approves. "The reviewer asked for changes":
   fix the findings in a new commit and deploy again, three rounds at most,
   then stop and report. "No review verdict" (no answer, no sign-in, an
   error of the gate): stop and report. Never go round the review.
4. Push only after the deploy reported `<sha> is live`. Commits that would
   say in public what rule 17 keeps private are rebuilt into clean ones
   before the first push.
5. Wait for the CI run of that commit, by its full SHA.

Three things enforce the order instead of this text. The review gate in
`deploy.sh` rolls out nothing it has not approved. The push hook
(`deploy/git-hooks/pre-push`, installed by `deploy.sh` as root and named in
`core.hooksPath`) refuses a push to master whose commit is not live, and a
deletion of master; other branches pass. The Claude Code guard
(`deploy/claude-guard/`, in the managed settings of every session on this
host) refuses the ways round both, and the habits of #419. When one of them
refuses, its message names the allowed way; a refusal of ordinary work is a
fault to report on #422, never something to work round. `docs/release-pipeline.md`
describes each of them.

## Architectural decisions you must not silently reverse

- ADR-004/005: one Yjs document per eXocortex document; the binary state is
  canonical and is never rebuilt from JSON on load.
- ADR-007: Markdown is an interchange format only.
- ADR-008: application events and Yjs updates travel over **separate** sockets.
- ADR-010: domain events that need reliable follow-up work go through the
  transactional outbox, not through fire-and-forget calls.
- ADR-011: a database is a `Document` with `type: 'COLLECTION'`; its rows are
  ordinary `Document`s (`type: 'PAGE'`) underneath it, not a separate model.
  A row is not a branch of the navigation: the tree is asked with
  `rows: 'count'` and shows a database with its row count, keeping only rows
  that have sub-pages of their own (issue #221).
- ADR-013: runtime configuration lives in the `setting` table; the environment is
  the bootstrap fallback, never the runtime authority.
- ADR-014: one tool catalogue (`packages/mcp-tools`) serves external MCP clients
  and the built-in AI, and it reaches the domain only through the REST API.
- ADR-016: a write that does not come from the editor must reach the open
  editing session through the collaboration server, never only the database.
- ADR-018: MCP is served over two transports (stdio bin and `POST /api/mcp`)
  that share one protocol dispatcher; the HTTP one reaches the domain by calling
  the REST API over loopback, never Prisma, and it accepts bearer credentials
  only, never a cookie.
- ADR-019: agent memory is its own workspace (`Workspace.isMemory`, ADR-023), written
  through the ordinary domain services; a raw transcript is never stored, and
  authority comes from the agent account's membership, not from its token scope.
- ADR-020: semantic search sits beside full-text and never replaces it.
  `HybridSearchAdapter` wraps `PostgresSearchAdapter`, fuses the two lists by
  rank, and falls back to full-text alone whenever the embedding call fails.
  `packages/database` reaches the model through a port, never by importing
  `@exocortex/ai`. One input is cut to an estimated token budget
  (`EmbeddingClient.prepare`), never to a character count, and a refusal for length is
  answered once with the byte bound that cannot be refused (#329).
- ADR-021: the memory keeps distilled facts above its session notes. A fact is
  an ordinary page plus a `MemoryFact` sidecar row; a nightly job judges notes
  against it and the API applies the judgement; confidence fades with silence
  instead of notes expiring by age; a contradiction is marked, never resolved by
  weight; promotion into a curated workspace stays a human act.
- ADR-022: an agent's writes are grouped by a session id announced at
  `initialize` and carried in a header; the journal is written from the outbox
  and points at the snapshot before each write, never at content. A bulk revert
  is a series of ordinary snapshot restores, partial by nature, and it names
  every page it skipped. Listing a session is a tool; reverting one is
  deliberately not.
- ADR-023: a setting carries a scope. `SETTING_SCOPES` splits the keys into
  deployment-wide and workspace-overridable; `workspace_setting` is a fourth
  resolution layer where an absent row means inherit; `SETTING_CEILINGS` clamps
  while resolving so lowering a deployment value pulls every workspace down.
  A key in `SETTING_ADMIN_HELD` (the storage limit) is per workspace but
  written only by its admin route (`heldBy: 'admin'`); the workspace's own
  settings show it read-only and refuse it with `setting_admin_only`.
  The agent memory is `Workspace.isMemory` on the row, not a settings key, and
  credentials never become settings.
- ADR-024: automations react to changes through the outbox and nowhere else
  (the clock is the other half, ADR-038); a rule
  never fires on its own action and a chain stops at depth three; an AI rule
  writes a comment or a child page and never overwrites content; the webhook
  allowlist and `automations.enabled` both default to refusing.
- ADR-025: the browser, the built-in AI and MCP are three clients of one API
  and reach the same capabilities. The exceptions are two lists with written
  reasons, both of which go red when an entry stops matching;
  `docs/capability-matrix.md` is generated from the source, never authored.
- ADR-026: a rendered file is a derived view, never a second canonical state.
  Markdown goes through Pandoc into a Pandoc template and xelatex inside a
  container fed by a pipe (no bind mounts, no network); the artifact is an
  ordinary `Attachment`, so it is downloadable, deletable and text-extractable
  like any other file -- which is how an agent inspects a visual result. The
  input hash is both the build cache and the staleness comparison.
- ADR-027: a project is a `Document` with `type: PROJECT` whose Yjs state holds
  a file tree, not prose; `ProjectFile` rows are the derived projection and a
  write reaches the tree through the collaboration server, never the rows. The
  compiler is `latexmk` in a container, on the server, because there is no
  permissively licensed in-browser TeX -- no AGPL package may enter this
  repository or its bundle. Since 2026-09-16 that ban has a second, stronger
  reason: the project's own licence (rule 14) cannot coexist with copyleft.
- ADR-028: an overview page's text is derived, never its body. A digest per
  page and a composition per overview live in `DocumentDigest`, the composition
  is built from the children's digests rather than their content, and two input
  hashes decide whether a refresh costs anything. Triggered from the outbox,
  swept hourly, and degraded to a plain child list whenever no model can be
  reached.
- ADR-029: withdrawing access reaches connections that are already open. A
  revocation travels on its own Redis channel, never on the application event
  bus and never through the outbox; a revoked connection is replaced rather than
  patched, so a widened permission only ever arrives through a fresh handshake;
  and a periodic re-authorization sweep in both the gateway and the
  collaboration server is what the guarantee rests on when a message is missed.
- ADR-030: the built-in AI's right to change anything depends on what it has
  read. Foreign text (an extracted document, a described image, later the web)
  is fenced as data before it enters the context and marks the run; a mutating
  tool call is then refused by one decision in `tool-runner.ts` rather than by a
  check per tool. The policy is a setting a workspace can only tighten, never a
  request parameter: a boundary a run can raise for itself is one an injected
  paragraph can raise for itself.
- ADR-031: tracing is optional and the trace travels in band. The tracer is our
  own interface with a no-op default (`packages/logger/src/tracing.ts`);
  `otel.ts` is the only file that imports `@opentelemetry/*` and loads the SDK
  lazily, so a deployment without a collector is unchanged. A job carries its
  parent as `traceparent` in the payload, the worker's tool calls carry it as a
  header, and a span holds ids, durations and outcomes -- never content.
- ADR-032: a request goes only to the providers that can serve it. The registry
  keeps one row per provider per model (`AiModelEndpoint`), the model's window
  is the largest of them, and eligibility is re-planned before every turn and
  handed to OpenRouter as `provider.only` plus `allow_fallbacks`. The plan
  itself never ranks; a `sort` or an order comes only from configuration
  (ADR-063). Compaction answers "can anyone still serve this", and only runs
  when a smaller prompt would change the answer.
- ADR-033: web research is two REST calls, never an MCP client in the worker.
  Search (SearXNG) and fetching (Steel) are separate tools because the choice
  between them is what research costs; the address check in
  `packages/ai/src/public-address.ts` judges the _resolved_ address before
  the browser sees it and again after a redirect, because the browser fetches
  from inside this host's Docker network; the per-run fetch budget is counted in
  the worker, since only the loop knows what a run is. For a run every tool
  that requests an address it chose is web research (`WEB_REACH_TOOLS`, #425):
  it spends that budget, leaves the offer at zero, and the API refuses a run's
  request while `ai.webResearchEnabled` is off; people and external agents
  are not asked.
- ADR-034: a page above 2400 characters is also embedded as passages of about
  2000 characters, stored under `blockId = 'chunk:NNNN'` with the passage text
  beside the vector. They are added _beside_ the whole-document row, never
  instead of it, because `findRelated` asks about pages; a search folds the
  nearest rows to one per page before fusion, and the winning passage becomes
  the excerpt.
- ADR-035: an MCP subscription is delivered on a channel each transport opens
  for itself (stdio consumes `GET /api/mcp/changes`, Streamable HTTP opens the
  SSE stream on `GET /api/mcp`), and `packages/mcp-tools` holds the
  subscription set without holding a socket. Every notification is authorized
  against the database at the moment it is written, not when the stream opened,
  so a withdrawn membership cannot deliver one; a revocation closes the stream
  rather than trimming it, and a subscription to a page that does not exist
  succeeds, because refusing it would answer what `resources/read` refuses to
  answer.
- ADR-036: a capture is an ordinary page created by the ordinary services, and
  the inbox it lands in is a page carrying `Document.isInbox`, not a setting and
  not a title lookup. The flag is kept unique per workspace by a hand-written
  partial index,
  the page is created by the first capture that needs it, and filing is the
  existing `suggest-parent` plus `move` rather than a route of its own.
- ADR-037: a clip is a capture with a provenance line, not a second content
  type; reading the page itself is opt-in and goes through the address check of
  ADR-033; the share target and the bookmarklet share one GET route, because the
  service worker answers nothing; and `exo_clip` carries the web fence although
  it returns no web text, so a run cannot clip a page and read it back around
  the fence on `exo_web_fetch`.
- ADR-038: a schedule is a trigger on the existing rule, not a second entity.
  `SCHEDULE` is exclusive and a scheduled rule names its page, because the clock
  names none; `nextRunAt` is a column computed by one pure function both the API
  and the worker call, never a repeatable job in Redis; the minute sweep claims a
  rule by filtering on the `nextRunAt` it read, moves it on before queueing it,
  and catches up once rather than for every slot a stopped deployment slept
  through. A run carries `origin` beside its trigger.
- ADR-039: a template is an ordinary page carrying a `DocumentTemplate`
  sidecar, and using one is a copy that keeps nothing: no link back, no
  propagation. The copy is built from the canonical Yjs state rather than from
  Markdown, block ids are regenerated while every reference outwards is kept,
  row properties travel only within one database, and `renderTitlePattern` is
  the one function both the API and the browser build the new title with.
  The copy owns its files (issue #414): those its text, links and cover show
  are copied before the page exists (`PageFileCopyService`), only the ones the
  person may download, and measured against the storage limit first; the same
  for a duplicated row.
- ADR-040: the feature registry is written by hand and counted by a gate. What
  a person can do here is a German sentence in the `features` message
  namespace, keyed by an entry in `packages/features`, not a route
  in the matrix or a tool description; three inventories (tools, screens,
  automation triggers) have to be claimed by an entry or the build goes red,
  and a claim that matches nothing goes red too. Discovery is a per-person
  date, and an absent marker means the reader has missed nothing.
- ADR-041: a computed database column is a SQL expression, never a stored
  value. A RELATION is a list of row ids in the `jsonValue` column the
  array-valued types already use; a ROLLUP and a FORMULA store nothing and are
  compiled on every read, so the same expression serves the SELECT, the WHERE
  and the ORDER BY -- which is the only way a computed column can be filtered
  and sorted. The formula language is our own, total and typed
  (`packages/contracts/src/database-formula.ts`); a rollup never aggregates
  over another derived column, which bounds the schema a read has to load to
  one hop; a relation may not cross a workspace; and a configuration that
  stops compiling is refused when it is written, except for a rename, which
  rewrites the formulas that name the column.
- ADR-042: a saved query stores the question and never an answer. A saved
  search, a smart view and a query block are one `SavedQuery` row with
  different flags on it; the query runs as the caller on every read, so
  permissions are never frozen at save time and no job keeps a result list
  warm. The words are answered by the search adapter and everything else by one
  SQL predicate over `document`, in that order, because the adapter takes no
  list of allowed ids. A relative window and a subtree are resolved while the
  query runs, which is what makes a stored question keep moving.
- ADR-043: a pinned source is a reference with a budget. A conversation may
  carry pages, database views and saved searches beside the page it stands on;
  each is merely named by default and embedded only on a second, deliberate
  choice, and everything embedded shares one character budget split into equal
  shares. One renderer in `packages/database` serves both the chip row's size
  and the prompt's text, so the promise above the composer is about the same
  characters. Pinning stays the person's: `exo_chat_context` reads the list,
  and no tool writes it.
- ADR-044: a grant is a row on a page, and a confinement travels with the
  credential. A share is expressed as a `WorkspaceRole` so every existing policy
  applies unchanged; `SUBTREE` is resolved against the hierarchy on every
  request, never against a stored list of ids. A public link is read-only by a
  check constraint and served by its own tiny anonymous surface, because a
  principal without a user id cannot go through `WorkspaceAccessService`. Page
  scopes on a token are read by `SessionGuard` into the request context and
  consulted only there: `findRole` and `requireRole` fail closed for a confined
  credential, and the readers that can narrow opt in through
  `requireScopedRole`, `requireRoleAnchoredAt` (`requireRoleOnPage` for a
  file onto the page itself, which any writing grant on it carries) and
  `visibleDocumentIds`.
  The tree and link resolution also answer a non-member through
  `requireScopedReach`: exactly the pages their grants reach, cut at the
  grant, never above it or beside it (issue #327). A grant never moves a
  page into another workspace, a move's target is asked like creating a page
  there, and a `PAGE_ONLY` grant moves nothing (issue #420).
- ADR-045: a transclusion stores a reference and no content, so the same
  paragraph is indexed once however many pages show it. A heading addresses its
  whole section; the fragment is read at read time through one route that runs
  as the reader, so the source's permissions apply where it is shown; and it
  expands exactly one level, in the browser, the export and the tool alike,
  which makes a cycle impossible instead of detectable. A dead block is stated,
  never repaired with the nearest surviving one, and Markdown addresses the
  source by title like every other reference.
- ADR-046: a checkpoint is a receipt, not an archive.
  `POST /api/memory/checkpoint` is the one memory call that waits and that
  throws: an agent about to compact its own conversation away may only do so
  once a note is committed, so a soft refusal would become permission to
  forget. What is stored is digests and counts, never message text, and
  deduplication is per message rather than per payload, because a client sends
  longer prefixes rather than retries.
- ADR-047: a message between agents is a delivery, not a page. `AgentMessage`
  is a row, because a message shaped like a page would be swept into the fact
  layer by the nightly consolidation and would age on the notes' clock instead
  of its own; addressing is membership of one memory area, so the permission
  question was answered before the feature existed; reading never
  acknowledges, because a session that dies on its first call must not have
  lost its post; and the rendered block reserves its fence before it writes a
  word, so a budget that runs out drops messages and never the sentence saying
  this is data.
- ADR-048: a push subscription is a device, and the worker holds the key. The
  kinds a browser accepts are a column on the subscription rather than a
  setting on the person, because a phone in a pocket and a desktop at work
  want different things; the VAPID pair lives in the worker's environment and
  never in the `setting` table, so the process answering the public internet
  holds no signing key; a job names a person, so which devices hear it is read
  at send time; and a push service answering 404 or 410 deletes the row,
  because a subscription it has forgotten can never come back.
- ADR-049: one lint policy in two files. oxlint is the primary linter and
  `.oxlintrc.json` is generated from `scripts/generate-oxlint-config.mjs` (and
  from the dependency graph, which is why the boundary gate refuses to pass
  while it is stale); `eslint.config.mjs` keeps only the rules oxlint cannot
  express, each with the reason it is still there. Every plugin is enabled
  repository-wide, because oxlint resolves `categories` against the base plugin
  list and a plugin scoped to an override silently loses its category rules.
- ADR-050: which engine reads an attachment is one predicate,
  `attachmentTextEngine`, that six callers ask; a PDF keeps its chain and the
  local office converter never sees one, because it is 30 to 100 times faster
  and loses the word boundaries the search index is built from. A refusal
  naming the document is written to the row, anything else is rethrown so the
  job retries; detection resolves the ZIP and OLE containers, or every docx
  would be stored as an archive no engine reads. An attachment's text goes into
  its page's search projection, correction first, under one shared budget, and
  the sweep that carries the old ones over stops by comparing timestamps.
- ADR-051: a mail is a named template and takes one of exactly two paths. The
  transport, the wording and the TLS decisions live in `packages/mail`, which
  reaches no database; a request that waits on a mail sends it synchronously
  through the API, everything else is queued and sent by the worker. A payload
  carries a variant of a closed union and never a subject and a body, because
  everything that will enqueue mail next carries text a person or a model
  wrote. Relay acceptance is never called delivery, a 5xx is never retried, and
  the only things logged about a mail are the template, the recipient's domain
  and the relay's message id.
- ADR-052: an occasion is not a transport. `NotificationKind` names what
  happened and `NotificationChannel` how it travels;
  `NOTIFICATION_CATALOG` is the one table saying which pairs exist, and it
  lists a pair only when something delivers it. Each pair says where its answer
  is stored: on the device for push (ADR-048, unchanged, and a check constraint
  refuses an account-wide push row), on the account for mail. An absent row
  means the default and setting the default deletes the row, so a default that
  changes moves everybody who never decided. One resolver in
  `packages/database` is asked before anything is enqueued, because `OFF` has
  to mean that no job exists.
- ADR-054: an automation may write to its owner and to nobody else. The action
  is `EMAIL_SELF` and the name is the decision: no column, no request field and
  no tool parameter names an address, so the recipient is read from
  `createdById` when the mail is queued and a rule an agent wrote cannot post
  anything to anybody else. The page is fetched as the owner, cut at 10 000
  characters, and is the one mail template carrying a page's text rather than a
  link -- defensible only because the reader is the person who asked. The run
  says `queued`, never sent, because the relay belongs to the mail queue; and
  there is no notification preference for it, since a rule is the decision.
- ADR-055: a write that changes part of a page names blocks, never offsets. A
  range is `fromBlockId`, an optional `toBlockId` and a placement, and the same
  description is resolved twice: against the stored Yjs fragment and again
  against the living document in the collaboration server, which is what makes
  it survive three paragraphs somebody typed in between. Everything outside the
  range is not touched at all, so it keeps its identifiers and its history; the
  finished document is validated before it is stored, because a fragment that is
  valid alone may not be valid where it was placed; and ambiguity is refused
  with the candidates named, never resolved by picking one. List items aimed
  at a list or its item join that list, and a deletion removes the block and
  any list it leaves empty, never an empty paragraph in its place (#247).
- ADR-056: a read carries a budget, and a page over it answers with its map
  instead of its text -- never with a prefix, because a prefix reads like a
  beginning and invites reading on. The map is built by `buildDocumentMap` and
  recurses by one rule (page, section, subsection, block window, content); the
  floor is block windows addressed by `fromBlockId`/`toBlockId`, because a flat
  section of 112,000 characters has no heading to cut at. A list that fills a
  window is opened into windows of its points, which read back inside a list
  of their kind (#274). A map is bounded too:
  neighbours merge rather than the list growing. A read starts no new work, so
  no summary and no keywords are computed to fill one, and a caller that names
  no budget still gets the page.
- ADR-057: an agent's writes are bounded by growth, not by page size. A write is
  refused only when the page ends up over the limit _and_ larger than it was, so
  an oversized page can still be shrunk, corrected and edited section by
  section; the lower threshold refuses nothing and names the page's biggest
  sections instead. Whether the policy applies is an explicit `growth` parameter
  with no default, because `source` says something else: every route passes
  `'api'` and `'ai'` marks the internal paths that must stay exempt. The
  narrow writes carry the refusal too, or `exo_page_section_write` is the way
  around the gate.
- ADR-058: a semantic hit carries the section it came out of. A passage vector
  stores the heading above it (`headingBlockId`, `headingPath`), so a hit is an
  address rather than the page the caller already knew; the anchor is not part
  of the embedding hash, which is what lets an old passage gain one for free.
  A keyword hit is located too since ADR-100. `NULL` and `[]` are different
  answers: the first is a passage still owed an anchor, the second one that
  sits under no heading.
- ADR-059: a run says what it spent its calls on, and never answers itself
  twice. A finished tool call is hashed against what that same call answered
  earlier in the run; an identical answer is replaced by a short hint naming
  the earlier call and the three ways to something new. Answers are compared
  rather than arguments, so a run waiting on a build is never refused, and no
  list of pollable tools has to be kept right. `ai_tool_limit_exceeded` reads
  out the tally -- tools, calls, characters, repeats -- and that diagnosis is
  stored as facts (`AiRun.errorDetailKey` and `errorDetailArgs`, a key of the
  `diagnostics` namespace) that every reader renders in its own reader's
  language, with the German rendering kept in `errorDetail` for old rows and
  readers, beside the English `message` the log keeps.
- ADR-060: the built-in loop is offered the tools its task needs, not the whole
  catalogue. Every tool declares a `domain` (required, so the compiler is the
  coverage gate); `core` and `pages` are always offered, and `exo_toolbox`
  opens anything the first choice missed in one call. It is never a
  permission: an unoffered tool is still executable and still governed by the
  service token and `decideMutation`, which enforces `ai.mutatingToolsEnabled`
  when a tool runs (`mutating_tools_off`), not only in the offer. A tool off
  the `ai` surface is a person's and is refused when a run names it
  (`person_only`). What a run carried is recorded on
  `ai_run`. Who makes the first choice is ADR-089.
- ADR-061: context is compiled from passages, not pages. `PassageSearchPort`
  answers beside the page search, which stays page-oriented; the keyword half
  runs the page search's own predicate and cuts the pages it found the way the
  embeddings were cut, the semantic half reads passage rows before the fold
  and above a similarity floor of 0.35, and both are fused by rank per
  passage. Exact keyword hits are packed first. `packContext` is pure and
  greedy, measures the rendered text so `maxChars` holds exactly, and caps
  what one page may take; the answer is verbatim, never generated. A confined
  credential's pages filter the SQL before ranking, the memory area is only
  searched when named, and only a page's own text is handed over, never the
  attachment text behind it in the search projection (ADR-030).
- ADR-062: the interface language is a property of the person, not of the
  URL. `User.locale` wins, then the `exocortex.locale` cookie, then
  `Accept-Language`, then German; German is the source catalogue, every other
  locale is machine-translated from it and remembers the hash of the German it
  came from, so a changed source is caught by the gate and a hand-corrected
  translation is never silently overwritten. Text rendered for somebody else
  (a mail, a push, a diagnosis) follows the reader's locale, not the
  requester's. Technical orderings stay locale-free.
- ADR-063: how OpenRouter chooses among the eligible providers is
  configuration, never code. `ai.providerRouting` is its `provider` object for
  every request and `AiModel.providerRouting` overrides single keys (absent
  inherits, a value replaces, `null` removes); unknown keys pass through, so no
  provider or model is named in the request code. `only` and `ignore` narrow
  the endpoint snapshot before eligibility is planned, and a plan's list then
  replaces a configured `only`. The adapter asks `providerRoutingFor(model)`
  per request, so every caller is routed alike; the empty object is the
  default and changes nothing.
- ADR-064: a local file arrives through an upload ticket, never through a
  third host. `exo_attachment_upload_ticket` mints a one-time address (ten
  minutes, 256 bits, only the hash stored, always for a named page, because a
  file on no page is collected by nothing) that the agent's script POSTs the
  file to; the bytes pass neither through the model nor another site.
  Redeeming acts as the minting credential: its `exo_` token is re-checked by
  the same `assertApiTokenUsable` the guard uses, must still carry `write`,
  and its page confinement is installed before the ordinary upload runs. The
  ticket is claimed before the body is read and released when the upload
  fails. MCP only; the built-in AI has no files.
- ADR-065: an edit notice says what just happened, never what is happening.
  After a write from outside the editor the collaboration server compares the
  live page before and after and broadcasts the innermost changed block ids and
  the writer as a Hocuspocus stateless message on the document's own socket,
  behind the update it describes; not an application event, not awareness.
  The writer is an agent when the request named an agent session, a person
  otherwise. There is no "editing" state, because a write is one transaction;
  the browser alone decides a conflict, from where its reader was typing; a
  refused narrow write is announced at the blocks it aimed at. Nothing is
  stored and nothing is locked.
- ADR-066: delegated work is its own unit and a run is one attempt at it. A
  `WorkItem` holds the goal, criteria, status and result, pages hang on it as
  `WorkItemRef` rows, and `AiRun.workItemId` ties a run back. The status is a
  decision and is never derived from a run; the requester and the assignee are
  each a person, an agent account or the built-in assistant, and which one a
  request was is read from how it arrived, never from the account. The history
  is written in the transaction of the change, a run is an ordinary chat turn
  whose first message is written from the item, and the budget is checked
  before a run starts, not while it runs.
- ADR-067: what needs a person is one list, and each entry moves once. An
  `AttentionItem` is a need for action, never information; it goes from open
  to resolved or obsolete and never back, and the row records who raised and
  who settled it. A work item's waiting state raises exactly one item in the
  transaction that enters it (a partial unique index over open keys) and the
  transition out settles it; a failed run is asked about by a sweep, never by
  deriving the work item's status. A question an agent asks is the
  `waiting_for_human` state, and answering a system item is the work item
  change it stands for, applied in one transaction.
- ADR-068: a human checkpoint is an attention item with `blocking`,
  `context`, `action`, `workState` and `subject`, not a second table. A
  blocking question pauses the run that asked by ending it (`pausesRun`), and
  the last answer on work the assistant holds is posted into that run's own
  conversation, which starts the next run; a resume that cannot happen is
  recorded, never thrown, and the answer is never lost. The run is read from
  the signed `runId` claim of the service token, never from a request. An
  approval is bound to page revisions (`yjsUpdatedAt`) and an answer after a
  page moved approves nothing. An approval (`isApprovalAttention`: kinds
  `approval` and `budget`, an `action`, a subject, a workflow's) is answered
  by a person only: a run, an agent session and since issue #425 any bearer
  token get `attention_human_only` before anything changes; only a cookie
  session or a messenger approval button (`AnswerPath`) gives one, and a
  typed chat message only releases it (issue #211).
- ADR-069: a working state is recorded, not reconstructed from a transcript.
  `WorkItemCheckpoint` rows are never edited and a record carries the previous
  one forward (`recordWorkCheckpoint`, one writer for the API and the worker);
  eXocortex adds `waiting_for_human` when a blocking question is raised and
  `run_interrupted` from a sweep when a run ends unfinished. A new run starts
  from the newest by default, told the decisions settled since, so it may be
  another model without the old conversation. Pages carry their revision.
  Not memory: nothing crosses into the memory workspace.
- ADR-070: a proposal changes nothing until a person applies it. A
  changeset is page writes stored as requests, previewed by the write
  services' own `prepare` and kept with the revision and the block diff;
  applying replays each through the ordinary write, as the person applying,
  at the expected revision, so a page that moved makes the change stale
  instead of receiving it. A set does not go stale on its own writes. The
  write mode (`direct`, `propose`, `read_only`) is the stricter of
  `ai.writeMode` and the work item's own, signed into the run's service token
  and enforced by route class (`requestClassFor`); an external agent gets it
  as the `propose` token scope. Deciding is a person's at the browser:
  apply and reject are no tools, and the API refuses them to a run, an
  agent session and a bearer token (`changeset_human_only`, issue #425).
- ADR-071: an agent profile only ever narrows. It is a row per workspace that
  only an admin writes and a run of the built-in AI never; every limit on it
  is combined with the workspace's and the work item's by taking the
  stricter, its tool domains are a refusal in the tool runner rather than an
  offer, and a confining profile signs the work item's workspace into the
  run's service token so `WorkspaceAccessService` answers every other one as
  foreign. A run keeps a snapshot of the profile it started under. Choosing a
  work item's profile is loosening it, so it takes a person or a writing
  token, or an automation rule naming exactly that profile.
- ADR-072: a subtask is a child work item, not a loop inside a run. A
  budget holds for the subtree and is checked against every ancestor; a
  child's write mode is the stricter of the request, the parent and the
  caller, and anybody may give it a profile no looser than the parent's. A
  parent waits for named children with `awaitingChildIds`; once each is in
  review or closed, whoever clears `awaitingSince` first posts their distilled
  results into the paused run's conversation, the way an answer carries a
  checkpoint on. Directly writing siblings run one after another, proposing
  ones together, and a parent is not done while a child is open.
- ADR-073: a run's timeline is recorded as facts, never as content. The
  worker writes `ai_run_event` rows (context, turn, tool call, compaction,
  truncation retry) of ids, sizes, names, durations and outcomes through
  `RunTimeline`, which never fails a run; the system prompt reports its parts
  and their sources so the context is measured from what was sent. What other
  tables know (questions, proposals, working states, resumes) is joined when
  the inspection is read, never copied. Reading it takes what reading the run
  takes, leaves the answer out, and names pages only from the run's
  workspace; the run keeps its correlation and trace id instead of the
  inspector growing its own tracing.
- ADR-074: an eval replays a task as an ordinary run of the built-in AI,
  tagged with its attempt from the statement that creates it, and never
  writes what people use. A case freezes into every attempt (`caseSnapshot`);
  how a replay stays harmless is the case's explicit `replayMode`: read-only,
  proposals that raise nothing, cannot be applied and are rejected when the
  attempt ends, or the case's own pages in a sandbox the run's token is
  confined to by a signed `pageRootId` (ADR-044) and that automations ignore.
  The worker holds the run to the frozen case by taking the stricter of
  everything and refuses a tagged run whose attempt is gone. Settling is
  idempotent and the one place an attempt ends; checks are decided by the
  system or, when `manual`, by a review that never overwrites the outcome.
  The built-in AI may read evals and nothing else.
- ADR-075: a workflow is a versioned graph of typed nodes and edges, one
  closed union in `packages/contracts/src/workflow-graph.ts`. The schema is
  the boundary (a draft may be incomplete), `validateWorkflowGraph` the
  meaning (handles, one input except a join, no cycle, reachable, no
  impossible join, typed conditions), and the API adds what only the
  database knows. One mutable draft, immutable versions a trigger refuses to
  update; a run names the version it started on and is persisted state only:
  node attempts keyed `<runId>:<nodeId>:<attempt>`, and `workflowProgress`
  derives what may run next from those rows alone. Drafts are an admin's,
  switching on is the owner's, publishing and switching on are no tools, and
  a run of the built-in AI writes none of it.
- ADR-076: a workflow run moves one persisted transition per job on the
  `workflow` queue. Every writer holds the run's row lock (an UPDATE of
  `advancedAt`) and writes the history in the same transaction; an attempt
  is claimed with a lease and only the lease holder records a result; a side
  effect is keyed by `<runId>:<nodeId>:<attempt>` and only an idempotent
  handler is ever repeated, after an expired lease or a `retryable` failure.
  Waiting is a row, never a worker. Limits are frozen on the run, each the
  stricter of the graph's and `workflows.*`; the minute sweep is the net, not
  the engine. A node's write carries `x-exocortex-workflow` (service tokens
  only), a workflow never starts from its own outbox row, and the chain depth
  is shared with automations.
- ADR-077: an agent node is an ordinary work item and an ordinary run of the
  built-in AI, created through the REST API as the person the run acts for;
  the verified workflow origin only binds the item to its attempt
  (`workflowExecutionId`, unique, so a retry gets the same item) and lets it
  name the profile the published version names. The node waits on the item,
  never the run: `done` completes, `review` completes only when the node says
  so and nobody still has to decide, `failed`/`cancelled`/gone fail, and open
  work with nothing left to move it is `stalled`. A structured result is
  checked against the declared fields when written and again when the node
  completes. A node reserves its share of the run's budget under the run's
  lock; the item's subtree spend replaces it when the node settles.
- ADR-078: an approval node is an ordinary attention item, raised by the
  worker with `workflowExecutionId` (unique, so a redelivery asks nothing
  twice) and answered through the ordinary route by a person only: an agent,
  a bearer token or the built-in AI is refused (`attention_human_only`). The node resumes
  from the item's row, never from the wake, so a replayed answer moves
  nothing; the API's answer hook and the sweep both wake it. An end node
  ends the run at once and cancels what is still in flight; an ending run
  makes its open approvals obsolete (`workflow_ended`); a failure absorbed by
  a join for any input does not fail the run; a condition may read an
  approval's fields or the run's input.
- ADR-079: a test run is an ordinary run of the published version on the
  real runtime (`origin: test`), never a browser simulation and never the
  draft; it may start from any trigger. A run carries a write-mode ceiling
  (`workflow_run.writeMode`, `propose` for a test unless named) that every
  agent node combines with its own by taking the stricter. What a node will
  really run under is `workflowAgentNodeEffect` over the GET's `envelope`,
  and the editor shows it beside the configured value.
- ADR-080: an agent writes a workflow draft, and a person publishes it.
  Creating, revising and duplicating a draft are `write`-class routes on
  both agent surfaces; publishing and switching on answer
  `workflow_human_only` to an agent session or a service token, and
  publishing names the reviewed `expectedRevision`. The draft and each
  version record who wrote the graph (`draftAuthor*`, under the version's
  immutability trigger). A run of the built-in AI may not draft an agent
  node under a looser profile than its own (`profileNoLooser`), and may not
  delete.
- ADR-015: the open page's _text_ reaches the prompt only when
  `ai.pageContextEnabled` is switched on, and that setting defaults to off. The
  page's title and path always do; a selection the user hands over always does.

- ADR-081: the application never holds the Docker socket. The four units
  hide it; a LaTeX build is a request to `exocortex-sandbox`, a broker under
  its own system user that takes a profile, an image and a script and
  chooses every flag itself (`packages/sandbox/src/policy.ts`): no network,
  nobody, no capabilities, a read-only root, no mount, no pull. It runs from
  a root-owned copy outside the repository, and a dropped connection kills
  the container.
- ADR-082: the application cannot write what root later runs. The four units
  run with `ProtectSystem=strict` and no `ReadWritePaths`, so the repository
  (`deploy.sh`, `deploy/`, `packages/sandbox/dist`, `node_modules`) is
  read-only to them and scratch space is the private `/tmp`. A feature that
  has to write gets a directory outside the repository, never a
  `ReadWritePaths` back into it; `deploy.sh` reads both properties from the
  running units and fails when one has loosened.
- ADR-083: a subscription is a preset on the shared transport. One
  `ChatCompletionsProvider` holds the OpenAI-shaped wire format and a
  `ChatCompletionsDialect` what differs (envelope, usage request, OpenRouter's
  routing object); OpenRouter is one dialect, Cline Pass a preset with a fixed
  address in `provider-presets.ts`. `AiModel.provider` chooses, the key comes
  from the environment and a missing one fails closed. A turn the preset
  refused before answering goes to OpenRouter only when
  `ai.subscriptionFallback` is on, never after a fragment has arrived.
- ADR-084: the knowledge map is a read model and a room of its own. One
  route answers every page and four kinds of line (reference, similarity
  nobody linked, entity mention, tree) and stores nothing; the similarity
  index lives in the API's memory and recomputes one row per re-embedded
  page. `ai.run.tool_call` carries the page a call is about as `subject`, so
  reads light up as well as writes, and an external agent's read arrives as
  `agent.page.read`. `/arbeitsbereich/:x/karte` is drawn
  without the page tree, and the Map-Is-A-Room Rule in `DESIGN.md` is the one
  bounded exception to Motion-Is-State. A point is a star, and how it glows
  is the viewer's: `User.knowledgeMapAppearance`, tuned on the map itself.
  The screensaver may replay the last day (`/map/activity`, #191) from what is
  already kept (run timeline `subject`, agent journal, edit checkpoints, audit
  log); it answers ids, kinds, times and actor classes only, and an external
  agent's read stays unstored.
- ADR-085: a copy of a page without shared history is refused, never merged.
  The collaboration server rejects in `beforeSync` any update holding a root
  list item with neither `origin` nor `rightOrigin` while the stored type has
  ever held an item, because only a document that never saw this one writes
  that; the browser then deletes its `y-indexeddb` store and reloads. The
  stored state always wins.
- ADR-086: an external tool is blocked until a person approves what they saw.
  The built-in AI's MCP _client_ is the official SDK behind
  `createGuardedFetch` (https only, `publicOnlyLookup` on the socket, nothing
  followed, bodies cut while streaming), one connection per operation. A server
  is an `ExternalMcpServer` row an OWNER configures at the browser, never with
  a token; its secret is encrypted like a workspace credential. Every tool
  starts blocked, a person approves it as read or write, and the approval is
  bound to the tool's fingerprint by a check constraint, so a changed
  description is a new tool. The routes are not in the tool catalogue. A run
  is offered its workspace's approved tools as `mcp_<key>__<tool>` (domain
  `external`, never in an eval replay; a large set on demand, ADR-124); the access class is the `mutating`
  flag for `decideMutation`, every answer is fenced as `external-mcp`, and
  each call re-reads the approval first. A server an owner marks `trusted`
  still has its answers fenced, but they do not lock the run's writes; the
  screen suggests read or write per tool and a person applies the list.
- ADR-087: reasoning is shown to the person who asked and kept by nobody.
  The adapter passes `delta.reasoning` on as its own stream event, never into
  the answer; the worker coalesces it and publishes `ai.run.reasoning` with
  `recipientUserId`, the one event the gateway delivers to a person's sockets
  in the run's workspace rather than to the room. No column, timeline row,
  log line or replay holds it, and it is not sent back to the provider. The
  panel says "Gedankengang" only when reasoning arrived, "Aktivitäten" for
  tool calls alone, and nothing for neither.
- ADR-088: an agent reads a picture as pixels and a file through a ticket.
  `exo_attachment_read_image` answers an MCP `image` element by id, one per
  call, passing a fitting PNG, JPEG or WebP through byte for byte and scaling
  the rest; SVG is refused, `exo_page_read` never inlines pictures. The
  built-in loop stays text (ADR-009): a vision model describes the picture and
  the description is fenced as attachment content. Any file reaches an
  agent's disk through a one-time download ticket that mirrors ADR-064, a read
  by request class, redeemed as the minting credential.
- ADR-089: Jev chooses a run's first tool offer, the keywords catch it.
  `routeToolDomains` asks one yes/no question per domain in one Decisions call
  and offers everything at 0.5 or above; the questions live in
  `packages/mcp-tools/src/tool-routing.ts` and the gold standard imports them,
  so a reworded question is an unmeasured router. No key, 1.5 s, an error or
  an empty answer fall back to `selectToolDomains`, and the run starts anyway.
  An open database view, a proposing run and the domains the conversation's
  last three runs reached for are added whoever chooses; a page with a
  picture or PDF adds `attachments` only while the routing is on. `ai.semanticToolRouting` defaults on, is workspace-scoped
  with a ceiling, and is the one setting with its own admin route and tools
  (`exo_tool_routing_set`), because it is the emergency stop. Only the
  person's own last messages leave the deployment. The run timeline names
  who chose (`tool_routing`).
- ADR-090: a picture is paid for like a run and counted as one. A cover is
  drawn on `aiKeyFor(workspaceId)`, the workspace's own key when it has one;
  a refused key (401/402) ends it with `key_refused` and nothing steps in.
  Every picture asked of a model is an `ai_run` row of kind `IMAGE` (written
  once when the call is over, with workspace, page, model, tokens, reported
  or estimated price and `usedOwnKey`), so the usage report counts it without
  a second source and splits its model table by kind. Embeddings and memory
  jobs stay on the deployment key (ADR-023).
- ADR-091: a workspace key that cannot be read stops the work. `aiKeyFor`
  looks the row up first and throws `WorkspaceKeyUnreadableError`
  (`undecryptable`, or `noEncryptionKey` for a deployment without a usable
  `CREDENTIAL_ENCRYPTION_KEY`) instead of handing back the deployment's key;
  a run is refused before anything is sent (`ai_key_unreadable`, diagnosis
  `keyUnreadable`), a cover ends with `key_unreadable` and writes no row. Only
  a workspace without a key runs on the deployment's.
- ADR-092: a shared page is context for the reader's own chat. The
  conversation, the run, the key and the budget are one of the reader's own
  workspaces; the page shared with them is its open page. Every tool call is
  the reader's again, so `findDocumentContext` holds the run to the grant
  (READ cannot write, `PAGE_ONLY` reaches no sub-page, a withdrawn grant fails
  the next call); `mayBeConversationPage` admits a page of the conversation's
  workspace or one reached through a share, never one of another workspace the
  caller is a member of, and the worker asks again before it names the page.
- ADR-093: a requested compaction is the person's trigger, not the plan's.
  `/compact`, `POST /api/ai/conversations/:id/compact` and `exo_chat_compact`
  summarise every message still in the context however empty the window is,
  and only say whether ADR-032's automatic compaction would have run anyway.
  The worker writes it on the `conversation-compaction` queue with the key a
  run would use; `compactRequestedAt` holds the conversation for at most two
  minutes (`ai_conversation_compacting`), and the outcome is on the row and in
  an event. MCP only: a run holds its own conversation against it.
- ADR-094: an AI run is taken back block by block. Every journalled agent
  write records the top-level blocks it changed as fingerprints with a group
  (`AgentWriteJournal.writtenBlocks`), never content; a group is one stretch of
  changes and goes back whole or not at all. The undo judges each group against
  the page as it is now: as the run left it is restored through the ordinary
  `restoreBlocks`, anything else is named and left alone, with no grace window.
  Renames, moves and pages the run created go back by the same rule, from
  `structure` and `pageAfter` on the journal row: only while the page stands as
  the run left it, a new page into the trash and never deleted, a move between
  workspaces named only. Reading a run's changes is `exo_ai_run_changes` on
  both surfaces; the undo (`POST /api/ai/runs/:id/revert`) is the browser's and
  the requester's only. The pulse names the page of the latest tool call and the
  page's top bar says a run works there, folded from the events in the browser;
  there is still no editing state (ADR-065).
- ADR-095: a chat picture is an ordinary `Attachment` owned by its
  conversation (`conversationId`, cascade, never on a page, readable by its
  uploader only), uploaded when added and bound by `attachmentIds` when sent,
  capped by `ai.visionMaxImagesPerRun`. The first run that sees it stores a
  vision description on the row, and every turn reads that text fenced as
  attachment content, which closes writing like the page's pictures unless
  ADR-096 trusts it; a model that sees gets the pixels too (ADR-097).
  Deleting the chat deletes the objects, and an unsent picture is collected
  after a day. A document (PDF, office, text, Markdown, CSV, JSON) is the same
  row read through its text (ADR-050; plain text stored at upload), fenced,
  at most 24 000 characters per message per turn, waited for up to 45 s. A
  compaction points the messages it retires at its summary
  (`summarizedIntoId`), and their files are named after the latest summary;
  `/clear` sets none, so its files leave.
- ADR-096: a person's own upload, screened clean, does not close writing.
  `attachmentTrustFor` trusts a file only for the reader who uploaded it, when
  nobody else corrected it, it was not fetched from the web and its
  `screening` is `CLEAN`. The screening is one Jev yes/no question per 60,000
  characters (`screenForAiInstructions`), asked after every extraction, every
  correction and every chat picture's description, and written on the row; no
  answer is `FAILED`, which is foreign. The text stays fenced; only the lock
  goes. The tool runner learns it from the API's `trust` answer
  (`ownScreenedSource`), never from arguments or text. Page pictures described
  per run stay foreign. Addendum (issue #430): a reader may mark one stored
  foreign text as safe for their own runs (a file, a calendar appointment, an
  AI value) at the browser only (`foreign_mark_human_only` for every run,
  agent and token). `ForeignContentMark` holds a fingerprint of exactly what
  a run reads, checked as a required `markedSafe` inside `attachmentTrustFor`,
  `aiFilledValueForeignText` and `rowsForeignText` and nowhere else; a changed
  content makes it lapse. Web pages, external tool answers and stored chat
  messages are never markable, and a mark acts on future reads only. Listed
  in Settings, Fremdinhalte, and by `exo_foreign_content`.
- ADR-097: a model that sees gets the chat picture itself. `AiPromptMessage`
  adds request-only `images` to a user message, sent as `image_url` parts;
  `AiMessage` and everything stored stay text. Pixels go when
  `ai.sendImagesToModel` is on, the row has `supportsVision` and the run has a
  conversation, for the newest `ai.visionMaxImagesPerRun` pictures on every
  turn they are in the context. Pictures are still described and screened
  first; a turn refused with a request error before answering is resent with
  the descriptions, because endpoints do not say who takes images.
  `ai_run.imageInputs` counts what the answering turn carried.

- ADR-098: a file in a database cell hangs on its row and is marked as the
  cell's. The upload is the ordinary one with `documentId` = row and a
  `propertyId` naming a FILES column; the server checks the column and the
  right to edit the row, then appends the id to the value under an advisory
  lock, so the browser never writes the list after an upload. A value may only
  add files of its own row; `Attachment.propertyId` is a plain column so the
  mark outlives a deleted column, and the daily sweep collects a marked file a
  day after no value of its column names it. A row made from a template or
  duplicated gets copies of its cell files (`CellFileCopyService`, #316):
  same mark, the object copied inside the bucket, text and screening carried
  over, the uploader unchanged so ADR-096 trusts the copy for the same reader.
- ADR-099: an AI column is a stored value with a mark, never a formula. The
  instruction is `database_property_ai` on the column; a batch is an
  `ai_run` of kind FILL the API plans (mode, rights, `ai.fillMaxRowsPerRun`)
  and the worker works through one model call per cell, without tools, posting
  every answer back to routes only that batch's signed token reaches. The API
  checks it against the column (`coerceAiFillAnswer`) and writes it with
  `aiRunId`, which any other write clears; a new option needs the column's
  permission, the right to change columns and the requester's own material. A
  column fills itself through the outbox as the instruction's author, in
  `replace_ai`, never through an automation rule.
- ADR-100: a keyword hit is located through a block map stored with its text.
  `document_search_index.blockMap` is written in the same upsert as
  `plainText`, parallel arrays of unit offsets (in code points), blocks,
  sections and attachments; a unit is a top-level block or a list point at
  any depth, and a container whose text is not its children joined stays one
  unit. The hit is the first highlighted word of the snippet's first fragment,
  found in the text with private-use markers, so snippet and location never
  disagree; a fragment not found again locates nothing. Attachment text names
  the file and the block showing it, never another block. `NULL` is still owed
  and `backfill-search-block-map` fills it in batches; fusion keeps a located
  keyword hit whole and borrows the semantic section only for an unlocated one.
- ADR-101: an attachment's text is read by its pages, and a long one answers
  with its map. `Attachment.textPageStarts` holds the UTF-16 offset of each
  page in `extractedText` (`-1` unplaced, empty unknown), written and cut with
  the text; Docling's pages are placed by finding each item's text in order
  from the provenance in its JSON, never from its page-break placeholder. A
  correction has no pages. `GET /api/attachments/:id/text` takes `maxChars`,
  `maxEntries` and `fromPage`/`toPage` or `fromChar`/`toChar`; without them it
  answers as before, over the budget with a map (pages, then headings, then
  paragraph windows no larger than the budget) and never a prefix; `find`
  names the pages a phrase stands on, a literal scan at read time.
  `exo_attachment_read_text` sends the page read's budget; the map is fenced
  like the text. No vectors, no attachment passages in the context compiler.
- ADR-102: the open page's pictures go like a chat picture. Each is described
  once by `resolveImageDescriber` (never with a preset's slug) and the text is
  kept on its attachment row; a model that sees gets them as pixels on the
  person's latest message, behind the chat's own and within the same
  `ai.visionMaxImagesPerRun`, each behind a label naming it the page's and
  not the person's (#346); a picture neither seen nor described is named
  as unseen. Trust is ADR-096's predicate per picture: the reader's own upload
  on a page of the run's workspace, screened clean, and only those are
  screened.
- ADR-103: a chat's question waits in that chat. A run of a conversation
  that asks about no work item asks the person chatting, blocking by
  default, and the run ends after its turn; the last answer is posted into
  the chat as that person's message under a system line naming the
  questions (`ChatQuestionAnswersService`), and a message typed instead
  settles them as `chat_moved_on` (an approval it only releases, #211).
  An agent's item with options also takes
  a free answer in words. `exo_chat_ask` is the compact, `core`, `ai`-only
  form of `exo_attention_request`.
- ADR-104: a run's checklist is its tool call. `exo_chat_checklist`
  (`core`, `ai` only) takes the whole list on every call and reaches no
  route; the conversation's read hands each run's newest parsing list back
  as `runChecklists`, and the chat draws it under the run's folded section,
  above its answer, never inside it. No table and no timeline row holds the
  words (ADR-073).
- ADR-105: a page address in a chat message is a page, resolved as the
  reader. `findDocumentAddresses` (contracts) reads it out of the person's
  latest messages; the worker resolves each by the open page's rule
  (`resolveOpenPageReach`, ADR-092) and names it in `linked_pages` with title,
  documentId and grant, never its text; a missing and a forbidden page read
  alike. `exo_page_resolve_link` takes the same `address` for agents.
- ADR-106: a picture drawn in a chat belongs to the chat. `POST
/api/ai/images` (`exo_image_generate`, `core`) waits for the
  `image-generation` job, which follows the cover's key and usage rules
  (ADR-090/091). Without a page the picture goes into the asking run's
  conversation (signed `runId`), marked `generatedByRunId` and never bound
  to a message, so it never reaches a prompt as the person's picture; the
  chat shows it as `runPictures` under the run. With a page it is a file of
  that page. `sourceAttachmentId` changes a readable picture instead (read
  as the person, sent beside the words; a refusing model is
  `edit_unsupported`). `POST /api/attachments/:id/copy`
  (`exo_attachment_copy`) puts a chat picture onto a page.
- ADR-107: a file's text is foreign on every path that shows it. A search
  snippet, a saved query's hit and a related page's opening carry
  `snippetAttachmentTrust`: `null` when every fragment stands in the page's
  own text, otherwise the reader's trust of the page's files, combined. A
  tool reports it per answer as `ToolResult.untrustedOrigin`, read from that
  field and never from the text, and the tool runner fences and marks it like
  `untrustedOutput`, an own screened file excepted (ADR-096). Stored
  foreign text keeps its origin too (issue #425, addendum to ADR-030): a
  calendar mirror's rows (`Document.foreignOrigin`, origin `calendar`), an
  AI fill's value from foreign material (`materialOrigin`), a chat message's
  stored `untrustedOrigin`, all read as `foreignText` by `rowsForeignText`
  or the API, and a prompt part carrying them is fenced and marks the run.
- ADR-108: a chat's run belongs to the person who asked. `aiRunIsRequesterOnly`
  is true unless the run carries a work item or an eval attempt or fills a
  column; such a run answers everybody else `not_found` through
  `requireRunReader`, before membership is asked, on every route taking a
  run id. The worker addresses its text events (`progress`, `completed`,
  `failed`) with `recipientUserId`, and the gateway gives the room a copy
  without delta, answer, usage, reason or diagnosis, which the page's "AI
  works here" hint still needs. `tool_call` and `phase` stay with the room.
  What such a run asks about no work item is the chat's too: read by the
  person chatting and its recipient only, answered by the recipient alone
  (issue #420).
- ADR-109: a person's own calendar password goes one way. `calendar_account`
  holds either the deployment's `credentialRef` or an AES-256-GCM secret
  bound to owner, address and login (a check constraint, exactly one); no
  answer carries it, and a new address or login takes it again. A person's
  server is reached through the guarded fetch, a redirect is followed only
  within the origin; its reminders go to its owner's push devices only,
  past the workspace switch. A mirror is marked `foreignOrigin = 'calendar'`
  and its rows are foreign text for the built-in AI (issue #425). Test, connect and update are MCP only, because
  a model never handles a password.
- ADR-110: a PDF waits for its engine, and nobody pays in silence. The
  hosted fallback (`ai.pdfExtractorFallbackEnabled`) is off by default; on,
  each call is an `ai_run` of kind `EXTRACTION` and a `finish_reason` other
  than `stop` stores the text as truncated. When every engine throws, the
  file stays `PENDING` with `textWaitingSince` and a growing `textRetryAt`
  (`nextExtractionRetry`, two minutes to two hours) that the
  `retry-waiting-attachments` sweep claims with a lease; after 24 hours it is
  `FAILED` with `extractorUnavailable`, retryable from the file bar. The
  admins hear about an outage once, its end and every file given up, as the
  push occasion `EXTRACTION` (push only, no Telegram), from one
  `extraction_outage` row per outage; counts only, never a file. The stored text is capped at
  five million characters and a cut names its last page
  (`truncatedAfterPage`); the projection stays at 200,000 per page because
  one `tsvector` cannot hold more, and ADR-112 indexes the rest.
- ADR-111: the admins hear what only the application knows. Every provider
  carries an `AiOpsObserver` (`createOpsRecorder`) that writes `ops_event`
  rows for a subscription turn OpenRouter answered, a 403 naming the plan, a
  model no provider serves (marked `ai_model.unavailableSince` until its next
  answer) and a failed memory job; facts only. `notify-operations` tells the
  admins at once (plan: once per model and day; unreachable: once per
  outage), `send-operations-digest` sums the rest each evening, only when
  there was any. One sender, `notifyAdmins`, for these and the PDF engine:
  an `ops_notice` row, a push per occasion (`SUBSCRIPTION_FALLBACK`,
  `MODEL_NOT_COVERED`, `MODEL_UNAVAILABLE`, `MEMORY_JOB`, device-switchable,
  admins only), and nothing else: push is the one channel, because the
  hardened worker cannot reach a sender under `/home`; `exo_ops_notices`
  reads them.
- ADR-112: the search reads a long attachment to its end. What of a file's
  text the projection's 200,000 characters per page have no room for goes
  into `attachment_search_passage`, passages of about 20,000 characters with
  a generated `tsvector` each, written by the indexing job and skipped by
  `sourceHash` when the file is unchanged. A passage hit is a hit for the
  page with no text rank of its own, so title and page-text hits stay ahead;
  its snippet is cut from the first matching passage, and every attachment
  hit names the PDF page (`attachment.page`, from `textPageStarts`). Such a
  hit opens there: `?datei=…&pdfseite=…&treffer=…` from one module
  (`attachment-place.ts`), taken by the block showing the file (#389). A
  passage counts only while its file is live on its page; trust, archive
  and scoping are the projection's. `backfill-attachment-search-passages`
  catches up ten pages per run and drops passages of moved or deleted files.
- ADR-113: a large file goes into the storage in parts, past the API. Above
  20 MB the browser (and an agent's script) PUTs parts to addresses the API
  signs one at a time for the holder of a secret from the start; completing
  asks the storage which parts exist, checks they add up to the announced
  size, reads the type from the first 512 KiB and only then creates the
  attachment. The limit is `attachments.maxUploadBytes`; an unfinished upload
  expires a day after its last part and the daily sweep aborts it, plus any
  unfinished multipart upload no row knows about. `byteSize` is a double.
- ADR-114: a bulk import reads behind everybody else. `attachment-text`
  stays at concurrency 1; `attachmentTextJobOptions` gives an upload or an
  engine retry no priority while its uploader has fewer than three other
  files `PENDING`, and that backlog as its BullMQ priority after, so a single
  upload overtakes an import and two imports interleave; a requested or
  forced read and the screening go to the front. Docling runs with a quarter
  CPU weight and four cores at most. Progress is `textExtraction` on the
  workspace overview, counted from the rows; a queued file is not stalled.
- ADR-115: a Notion import is a preview and a job in one set of entries. The
  export is an ordinary attachment, read by byte ranges from the storage
  (`readObjectRange`, ZIP64) and never unpacked; `notion_import_entry` holds
  one row per page, database, folder, file and inner archive with subtree
  sizes, and the same row records whether it was chosen and how far it got.
  The API decides and enqueues; the worker creates each page through the
  ordinary Markdown import as the importer, paced under the rate limit. A
  run takes only `PENDING` entries, so cancel, retry and a restarted worker
  continue rather than repeat. A later stage adds kinds, not tables: a
  database (stage 2) is a `COLLECTION` whose column types are read from the
  CSV's values and only where they leave no doubt, its rows matched to their
  pages by title and values, resumable through ids recorded early. Stage 4:
  several ZIP files are one export (`additionalParts`), a ZIP at the top of a
  part is opened in place (stored by range, compressed only up to 16 MiB in
  memory, otherwise an `ARCHIVE` entry with its reason), an entry is claimed
  (`claimedAt`) before anything is created and a later run adopts what the
  importer made since the claim instead of creating it twice, and the start
  is refused with `storage_limit_reached` when the chosen files do not fit.
- ADR-116: a choice is named by id or label and stored as an id. A row write
  and a query request take a column by id or name and a SELECT/MULTI_SELECT
  value by option id or label (`values` also as an object); an exact id wins,
  otherwise the normalized name must match exactly one candidate, and anything
  else is refused with the candidates (`database_property_*`,
  `database_option_*`), never guessed, never a new option. Every value is
  resolved before the transaction and before a new row exists, so a refusal
  changes nothing. Answers keep ids and add the row's `options` with labels;
  deleting an option clears the cells that chose it;
  `pnpm db:repair-choice-values` repairs old label cells, dry run by default.
- ADR-119: an approval of a proposal is decided as that proposal. The card's
  "Übernehmen" and "Ablehnen" are the changeset's apply and reject routes,
  whose last decision settles the item in the same request; answering it
  without a decision is refused (`attention_changeset_undecided`), on every
  surface. Every settlement carries a waiting run on through
  `AttentionCarryOnService`. The item's summary counts `outdated` changes by
  the review page's `isApplicable`, so a moved page is said before the click.
  A chat run's proposal holds its chat like a question (issue #400): blocking,
  addressed to the person chatting, the decision posted as their message once
  nothing else the run raised is open; typing on releases it (`blocking`
  false) instead of making it obsolete, and `review: false` never waits.
- ADR-120: a POST that only reads says so on its route. `@ReadsOnly()` on the
  handler is read by `TokenScopeGuard` and lowers the request to `read` for
  `requestClassFor`, never the admin API, the credentials or a standing
  decision; a forgotten mark still refuses. A POST that stays a write though
  it changes no content (a paid model call, web research, a calendar sign-in)
  says `@CountsAsWrite(reason)`. `check-mcp-catalog.mjs` demands one of the
  two on every POST a reading tool calls, and refuses a read mark on a route
  a writing tool calls. The path classified is the route that answered
  (`routedPathOf`), never the raw request line, and a token never mints a
  token wider than itself (issue #420). `POST /api/me/notify` is a class of
  its own (`notify`), reached by the scope `notify` alone or by
  `write`/`admin`.
- ADR-121 (on ADR-118): a granted subtree is read from the tree at every
  write. A person at the browser grants pages and up to five roots on a work
  item; under a root a proposing run may change text and create ordinary
  pages (ten per run, reserved in `AiRun.autonomousPagesCreated`), never
  move, rename or delete, and `loadAncestorChain` decides membership at each
  call, never a stored id list. Foreign text stays foreign past its run
  (`AiConversationMessage.untrustedOrigin`, `WorkItem.foreignOrigins`, the
  service-token-only `x-exocortex-foreign-origins` header). A change names
  the sources read before it (`source`, `afterSources` on `tool_call`, facts
  only). A granted write after foreign text goes past a second reviewer, one
  Jev call without tools; anything short of a clear yes is a submitted
  proposal, never a direct write (`ai.autonomyReview`: `propose`, `review`,
  `off`, a workspace only tightens). A page that acts on later runs (an AI
  rule, a template, a profile's rule page, `pageGuidesRuns`) is changed by
  any run only as a proposal, in every write mode (`guides_runs`,
  `run_guides_runs`), and marking or unmarking one is a person's
  (`run_person_only`, issues #425 and #431).
- ADR-122: a changed tool catalogue is announced on the stream a client
  reopens. `toolListFingerprint` hashes exactly what `tools/list` answers and
  rides in `serverInfo.version`; every HTTP `tools/list` records it in Redis
  under account and `Mcp-Session-Id`, and a `GET` stream (every surface now)
  that finds another one starts with `notifications/tools/list_changed`.
  `tools.listChanged` is true over HTTP only, the stream says `retry: 10000`
  so the SDK's two reconnects land after the restart, and a client that never
  listens (ChatGPT) keeps its manual "Refresh tools".
- ADR-123: a provider's token figure is kept as reported, and unknown is
  null. `readCompletionTokens` is the one reader of a `usage` object, numbers
  only; `outputTokens` is everything generated and `reasoningTokens` a part
  of it (`completion_tokens_details.reasoning_tokens`), the rest derived where
  shown. Inside or beside is the dialect's measured `reasoningTokens`
  (OpenRouter and Cline: `included`). A turn without a figure makes its run
  null; the usage report sums only over runs with one and says how many.
- ADR-124 (on ADR-086): a large set of external tools is named first and
  opened on demand. Up to 8,000 characters of definitions they are in every
  turn; above it the prompt names each server and its tools by name and
  title, and `exo_toolbox` with `domain: "external"` and `tools`, answered by
  the loop, opens the named ones (without names only a small rest, a large
  one is listed back). A conversation carries the external tools its last
  runs called, never the whole server, and naming the server opens nothing
  (issue #429); a tool not open yet is not called. Approval, access class
  and profile still decide every call. The built-in AI is sent each schema
  without `$schema` and without an identifier's bounds
  (`modelToolParameters`); `offer-measurement.test.ts` holds the typical
  runs' offer under ceilings.
- ADR-125: a tool call is counted where it ran and kept as a number.
  `tool_usage_day` holds day, tool, surface (`ai`, `mcp-http`,
  `mcp-stdio`), outcome and dispatcher with a count, never an argument, an
  answer or a person, for 400 days (`prune-tool-usage`). The shared
  dispatcher reports each call through `onToolCall`; the API and the worker
  add it to a tally in memory written every 15 s, and the stdio bin posts
  `POST /api/tool-usage` per call, never awaited. Counting never slows or
  fails a call.
- ADR-126: a stored file answers a range, and every range is authorized.
  The download route and a share link's file route answer one `Range` with
  206 (`resolveByteRange`, `sendStoredFile`), reading only those bytes from
  the storage; several ranges or an `If-Range` get the whole file. Each
  request runs `findAttachmentContext` again, so a withdrawn grant ends a
  film at the player's next request. A private video is handed on by
  sharing its page with a person (ADR-044), never by a second kind of grant.
  Saving a file is `?direct=1`: the same check, then a 302 to a storage
  address signed for five minutes (`download-url` as JSON,
  `exo_attachment_download_url`, MCP only); a withdrawn grant gets no new
  one, and an old one is bounded by its lifetime, which is why the player
  stays on the checked route.
- ADR-127: a decision is measured in shadow before it acts. Search relevance
  and the memory capture gate ask Jev (`packages/ai/src/decision-shadow.ts`)
  and record the answer beside what the product did, which does not change:
  hits and order stay, the search never waits, the distillation always runs.
  `search.rerankShadow` and `memory.captureGateShadow` are per workspace and
  off, because they send a second copy of a workspace's text;
  `ai.decisionsEnabled` is the deployment's kill switch, read again by the
  worker. One `decision_record` per question, ids and numbers only, read by
  `exo_decision_shadow`. A productive rerank would only drop (below 0.2,
  never a literal match) and never reorder. The questions are measured on
  `evals/decisions/v1.json` and a reworded one is a new measurement.
- ADR-128: a personal data export is a job, an archive and an expiry.
  `POST /api/me/data-exports` writes an `account_export` row and queues an
  `account-export` job; the worker packs a ZIP under `account-exports/`,
  outside every workspace, and the row carries status, counts and the
  expiry. Records are built by allowlist (`account-export/records.ts`), so a
  new secret column never leaks; another person is an id at most, a tool
  message is named and left empty, and text from a workspace the person left
  is `withheld`. Pages are fetched through the Markdown export route as the
  person; files are listed with their download route, never packed. The
  download is streamed and checked on every request, refused to a confined
  credential (`account_export_confined`); the archive lives seven days
  (`prune-account-exports`, hourly) and the backup skips its prefix.
- ADR-129: a credential has an owner, and a call names its purpose.
  `ai_provider_connection` (replacing `workspace_credential`) holds one row
  per connection with scope `USER`, `WORKSPACE` or `SYSTEM` and exactly the
  owner that scope names (check constraints); a `SYSTEM` row names its
  provider's environment variable and nothing else (ElevenLabs excepted,
  ADR-143), the others hold a secret
  bound to scope, owner and provider. `resolveInferenceConnection`
  (contracts) chooses from principal, workspace, purpose and provider, takes
  no role and no secret, and moves to the next scope of the purpose's policy
  only when a scope has no connection at all: disabled, revoked, not
  released or ambiguous refuses with a code, a foreign id reads as missing.
  Jobs carry ids and are resolved again when they run. Stage 2: `chat`
  reaches `USER` first, a run acts for its `createdById`, the API pins the
  person's own connection on the run (`AiRun.connectionId`, no foreign key,
  so a deleted one refuses), and only the person's own order
  (`ai_connection_route`) steps in for a refusal before the first fragment,
  never a workspace's or the deployment's key and never
  `ai.subscriptionFallback`. A key is handed in by a person (browser or own
  token), never by a run. Synthetic is a `USER`-only provider. Stage 3:
  every one of the 31 entry points asks the resolver; a run's companions
  follow its payer, background work is `system`, an automation reaches the
  owner's key only in their personal workspace. Stage 4: every `ai_run` row
  records `connectionId`, `billingScope` and `routingReason` (`usedOwnKey`
  is gone); a person's connections, usage and quota are theirs alone, the
  admin report folds them into one nameless line. Two lists of allowed
  providers hold together, the person's (`User.aiProviderAllowlist`) and the
  workspace's (`ai.provider*Allowed`, only tightened); the resolver refuses a
  provider either leaves out, never swaps it for another, and embeddings then
  answer from full text.
- ADR-130: a stealth fetch is a second browser with no memory. The stealth
  service (`deploy/stealth-fetch`, Scrapling's patched Chromium) is reached
  over REST from `apps/api` at `STEALTH_FETCH_BASE_URL`, and nothing of it
  enters `apps/` or `packages/`. Every request is a new process in a new
  empty tmpfs directory, deleted afterwards: no profile, login, cookie or
  volume. `exo_web_fetch` takes `mode` (`auto` tries Steel first and asks the
  service once more after a bot check, `standard`, `stealth`); the answer
  names `mode`, `attempts`, `challenge` and the `stealth` outcome, a failed
  service returns Steel's answer as `unavailable`, and the worker counts
  `attempts` against the run's fetch budget and sends `auto` as `standard` on
  its last unit. `ai.webStealthFetchEnabled` defaults off and a workspace may
  only switch it off. The address guarantee is the API's two checks plus the
  container's guard proxy (every connection, dialled at the address judged)
  and the host firewall on `br-stealth`; the text stays web text (ADR-030).
- ADR-131: an account is locked at once and deleted after a grace period.
  The person asks at the browser with the password (never a token), an admin
  with `POST /api/admin/users/:userId/deletion`; the request locks the
  account in its transaction (`lockAccountCredentials`, the steps of
  disabling plus a revocation) and writes an `account_deletion` row due in
  seven days. Only an admin takes it back, never a sign-in, and re-enabling
  an account with an open deletion is refused. The `account-deletion` job
  claims the row with a lease and runs idempotent steps recorded on it
  (objects before rows), so it resumes rather than repeats; the sole-owner
  rule is asked again before anything is deleted (`BLOCKED`). Workspaces the
  person was alone in go completely; shared content is reassigned to the
  `deleted-account-placeholder` row, not cascaded; `ACCOUNT_DELETION_RULES`
  is the one statement of the rules. The row has no foreign key and is the
  receipt, without an address. `exo_user_delete` is MCP only.
- ADR-132: a retention period is a setting, and a deletion outlives a
  restore. Ten deployment-wide `retention.*` keys in days, each 0 = keep for
  ever by default, so deploying them deletes nothing; `apply-retention`
  applies them nightly in batches with counts-only logs, deleting the way the
  product deletes (a chat as its owner does, keeping its runs as usage rows; a
  trashed tree as "Endgültig löschen", audited), objects before rows, and
  `prune-snapshots` ends the weekly tier with `retention.weeklySnapshotDays`.
  Never a candidate: a page's newest version, `MANUAL` and journalled
  versions, open deletions, waiting outbox rows, running runs, the register.
  The deletion job writes `account_deletion_register` (SHA-256 of a prefix
  and the id, and the time) in the transaction that deletes the user; every
  snapshot carries it as `deletion-register.tsv.gpg`, merged with the host's
  plain copy, and `pnpm account-deletions:reapply <file>` re-runs the ADR-131
  job for every account a restored dump brought back. Addendum
  (issue #413): deleting a file marks it `restorable` and keeps objects and
  text for `retention.deletedFileDays`; that flag, never `deletedAt` alone,
  says it can come back, and it is taken off before an object goes. Whoever may
  delete a file may restore or purge it; it counts as storage meanwhile, and
  chat files, artifacts and sweeps skip the trash.
- ADR-133: the security lab is a closed copy, and its PR suite runs in CI.
  Containers, not host processes: the built artefacts mounted read-only and
  in parts (never the root, so no `.env`), the four processes in the
  gateway's network namespace, on an `internal` network whose bridge has no
  host address (`inhibit_ipv4`), tmpfs only, synthetic `.env.lab` per `up`.
  Isolation is proven every run, from inside (deployment and host addresses
  unreachable, the lab's own database as control) and from the host
  (configuration compared by digest, mounts, ports, limits). Limits add up to
  `EXOCORTEX_LAB_MEMORY_MAX` (3G) at most. The suite is `build.sh
--security-lab` / `EXOCORTEX_SECURITY_LAB=1`, last of the soft checks; the
  CI sets it, `deploy.sh` never does. A new finding is not committed as a red
  test before its fix is live. Addendum (stage 2): Semgrep and Trivy run as
  pinned containers of the profile `static`, without a network (only
  `trivy-db` downloads the database first) and never beside the lab; rules
  are vendored, never fetched (`opengrep-rules` at a pinned commit, plus
  twelve project rules). Every finding is fixed or accepted in
  `semgrep/baseline.json` (reason, review date) or `trivy/exceptions.json`
  (reason, expiry within 90 days); every rule and custom check fires on a
  fixture. The pnpm lockfile stays with the dependency advisory gate. CI and
  `build.sh --security-lab` run `static --pr` (no images, about three
  minutes); the images run in `static` and `static --release`. Addendum
  (stage 3a): the browser cases (`*.browser.spec.ts`, Chromium in the
  runner) run against a web build of the lab's own origin in
  `apps/web/.next-lab`, never `.next`, built without the repository's
  `.env` and checked for its values by content; they are in the PR suite.
  ZAP is a pinned container in the gateway's namespace, passive unless
  asked twice, decided against `zap/exceptions.json` (reason, expiry within
  90 days), and belongs to the release suite. Addendum (stage 3b): #178
  against a name server and target of the lab's own (`security-lab/target`,
  a second internal network whose subnet the check counts as public); #180
  against the build's broker on the host, on a socket of its own and while
  the lab is down, never a Docker daemon in the lab; foreign text against the
  built-in AI with the mock obeying `[[call:…]]` markers in tool answers, no
  model called. `pnpm security-lab:release` runs every part for one commit
  and writes `reports/release/`; it is `releasable` only green, on a clean
  tree, with that commit's artefacts. The multi-tenant launch needs that and
  a documented approval (`docs/security-launch-checklist.md`).
- ADR-134: a messenger is a way into the ordinary chat, not an agent. A
  channel message becomes a message in one of the person's own
  conversations, posted by the worker through the browser's route as the
  person, so every run policy applies unchanged; `ChannelKind` and the
  `channel_*` tables are generic, Telegram is the first adapter. Identity is
  the channel's user id, confirmed once by a ten-minute one-time code the
  person made signed in (hash stored, claimed by deleting it), never a
  display name; only private chats, a stranger hears how linking works and
  nothing else. The webhook checks its own secret (not derived from the
  token, which only the worker holds) in constant time, caps the body,
  stores the update under a unique id and answers 200; the worker matches,
  holds a message behind an open run and posts what waited when it ends,
  and starts a new conversation once the conversation's last message or run
  end is older than the link's `newConversationAfterMinutes` (2 h, 0 never, #426),
  saying so in one line above the answer. A
  delivery names a person and reads their chat and the run's answer when it
  is sent, numbered parts, `retry_after` honoured. Forwards and
  media are refused, questions and approvals stay in the browser, no tool
  writes to a chat, and a run cannot change a link (`channel_from_run`).
- ADR-135: a messenger notice names its subject and is built when it is
  sent. `TELEGRAM` is a `NotificationChannel` stored on the account; pairs
  exist only where something sends them, off except `ATTENTION` (a question
  for exactly one person) and `AGENT` (a message one's own credential sends).
  `telegramNoticeRecipients` asks link, unlocked account and pair before a
  `channel_delivery` row is written; `notice_run` and `notice_attention` read
  their subject again when sent, and a notice is a title and a link, never
  a page. Reminders fan out through `remindVia` (push and Telegram, one
  occasion). `POST /api/me/notify` is a message to the credential's own
  owner on what they chose for `AGENT` (push, Telegram), counted per
  channel, 30 an hour per credential; the token scope `notify` reaches that
  route and nothing else (REST only). This host's CI and backup alerts are
  clients of it (`deploy/notify-lib.sh`, Hermes as fallback); the product
  knows no host (addendum). Answers go as Telegram HTML
  built from Markdown, well nested by construction, split with tags closed
  and reopened, resent once as plain text on a parse refusal; "typing" is a
  chain of claimed beats on `channel-inbound`, capped at 30 minutes. A run
  cannot set a `TELEGRAM` pair (`channel_from_run`); token and webhook
  secret come from the host's secret manager, whose sync restarts only the unit that reads
  a changed key.
- ADR-136: a voice message is the person's text, and its sound is not kept.
  Off until three said yes: the deployment (`ai.transcriptionAllowed`,
  default off, off for own keys too), the workspace
  (`ai.transcriptionEnabled`, default off, only decides whether its own and
  the deployment's connection pay) and the person, whose consent names
  provider, model and `noRetention` and covers a call only while all three
  match (`consentCovers`); it is given and withdrawn at the browser only,
  never with a token. `transcription` is a resolver purpose:
  `transcriptionInferencePolicy` lets the person's own connection pay always
  and the shared ones only where the workspace switched it on, never the
  subscription fallback. `loadTranscriptionGate` is asked by the API before
  it stores audio, by the worker before it reads it, by Telegram before it
  downloads it. One call to `ai.transcriptionModel` through OpenRouter's
  speech-to-text route, routed by `ai.transcriptionProviderRouting` over
  `ai.providerRouting` (default `data_collection: deny`, `zdr: true`);
  `Transcriber` is the seam for a local engine. The audio is an object for
  the seconds of the call (deleted in a `finally`, by the minute sweep at the
  latest, skipped by the backup), Telegram's never stored; the browser puts
  the text into the composer, Telegram posts it as the person's message after
  "Verstanden: …". Each call is an `ai_run` of kind `TRANSCRIPTION`, the
  `transcription` row a receipt without audio or text; 600 s and 20 MiB.
- ADR-137: an approval button is a one-time press, not a right. A Telegram
  notice about an open approval (`isApprovalAttention`, one to six options,
  no words required, never a changeset) carries one button per option when
  the person switched `channel_binding.approvalButtons` on at the browser
  (`PUT /api/me/channels/telegram/approval-buttons`, every token refused,
  `channel_approval_buttons_browser_only`). A button's data is 32 random
  bytes; only its SHA-256 is stored in `channel_approval_button`, bound to
  item, option, person, link and 24 hours. The webhook stores a press as a
  `callback` row with the hash; the API claims the button by deleting it
  before anything else, then reads sender, private chat, link, lock, switch
  and expiry again and answers through `AttentionService.resolve` as a
  `human`, so revisions (ADR-068) and every other check hold. Its route takes
  only a `channel-approval` service token, which `SessionGuard` never
  accepts; every refusal is "nicht mehr gültig".
- ADR-138: a native app signs in as a device, with a narrow token. A server
  of its own beside the MCP one (ADR-018, unchanged): authorization code with
  PKCE `S256` for the first-party clients in `APP_OAUTH_CLIENTS` (no secret,
  no dynamic registration, redirects compared whole), consent on
  `/app-verbinden` by a cookie session only (`app_authorization_browser_only`).
  A sign-in is an `app_device` row and the token family: opaque `exoa_`
  access tokens (15 min) looked up per request, `exor_` refresh tokens (30
  days) that work once; a reused refresh token or code revokes the device.
  Addendum (#437): within 30 s of its use a refresh token gets one sibling
  pair, the first sibling used retires the other, so the device stays one
  chain; a code's or device's row is locked while a grant decides, so
  requests arriving together are decided in order; `prune-app-sign-ins`
  cleans up; the App Link waits for the release certificate's fingerprint.
  Hashes only (`hashAppSecret`). `SessionGuard` names it `app_token` and
  `TokenScopeGuard` holds it to `appTokenMayRequest` (from `requestClassFor`):
  never admin, reads outside the credential and account routes, writes only
  on `APP_TOKEN_WRITES`; a message it sends starts a run written as
  `PROPOSE`, a ceiling the worker keeps. Devices are listed and revoked at
  `/api/me/app-devices` (admin class); a revocation is published with
  `credentialId` `app:<id>` (ADR-029) and ends only that credential's
  connections. The run stream for apps is ADR-139, decisions in the app
  ADR-140.
- ADR-139: a token client follows a run on a stream of its own.
  `GET /api/ai/runs/:runId/events` is server-sent events behind the ordinary
  guards (a read; cookie, `exo_` and app tokens, never a service token), gated
  by `requireRunReader` (ADR-108). It carries the socket's envelopes for that
  run (`progress` with `id: <sequence>`, `phase`, `tool_call`, the asker's own
  `reasoning`, `completed`, `failed`) and ends with the run; an ended run
  answers its end from the row. `Last-Event-ID` resumes from `RunDeltaLog`,
  the deltas of runs in flight in each API process's memory only (bounded,
  dropped at the end), and an `ai.run.gap` names what it no longer holds.
  `/realtime` is unchanged. A revocation with `credentialId` (`app:`,
  `token:` on `api_token_revoked`, `session:` on `session_ended`) ends only
  the streams, MCP streams included, opened with it; access is asked again in
  the request's own context on every other revocation of the account and
  every 30 s, an unannounced end every 5 s, and a stream dies with its token.
- ADR-140: an app decides with a signature of its attested key, never with
  its token. Per device, off by default, switched on in the browser only
  (`app_approvals_browser_only`, password), which opens ten minutes for the
  app to hand in an EC P-256 Keystore key with its attestation chain:
  Google's vendored roots, TEE or StrongBox, per-use unlock, the package and
  `APP_RELEASE_SIGNING_CERT_SHA256` (environment, not a setting; unset
  refuses with `app_attestation_fingerprint_missing`), the one-time
  challenge, and Google's revocation list through the guarded fetch (asked
  then, never per decision). Boot state is recorded, never required. Each
  decision signs a canonical challenge bound to person, device, item,
  option or apply/reject, changes, the pages' revisions, a nonce and two
  minutes; only its hash is stored, redeeming deletes it first, then
  re-checks device, switch, key, signature and revisions, and decides
  through `AttentionService.resolve` or the changeset service as a `human`
  on the path `app_signature`. The app token alone, an `exo_` token, an
  agent and a run stay refused. Revoking the device ends the key.
  `apps.debugAttestationAllowed` (`SETTING_BROWSER_ONLY`) admits only the
  debug build's software key.
- ADR-141: a refused call is laid before the person and run once, as
  frozen. When the foreign-text lock refuses a write in a person's own chat
  that no proposal carries (an external tool, a row, a comment), the loop
  freezes tool and canonical arguments under the call's number, and the
  refusal names `approve_call` (`mutationWaysOut`, nowhere else).
  `exo_chat_call_approval` (`ai`, `core`, class `proposal`, no route) names
  only that number and raises an approval addressed to the person chatting,
  its subject `call` with the SHA-256 of tool and arguments, a day's
  lifetime and an external tool's fingerprint; at most three open per run,
  one per hash. Only a person answers it, where the values are seen: the
  browser, or a Telegram button under a notice that carries every value
  whole (an exception to ADR-135), or the app once it names the hash of the
  call it showed (#438; without it `app_decision_call_in_browser`); typing releases it. "Ausführen" writes `callOutcome: pending` in the
  settling statement, the API waits on the `approved-call` queue, the worker
  claims it once, checks the hash and the external approval, and runs it
  through a fresh loop (`heldRunnerInput`) as the person under every check
  but the foreign-text lock. The outcome and the fenced answer carry the
  chat on; `expire-call-approvals` settles the late and the orphaned.
  Addendum (#441): the chat or work goes on when the call ends, never with
  "still running": the worker announces `call_ended`, and the waiting
  answer, the API's subscriber and its minute sweep carry on under one lock
  per run (`withCarryOnLock`), a late end marked `callLate`; the sweep sets
  `not_started` after the wait and `lost` after 30 minutes. A Telegram press
  waits for none of it and its notice is redrawn (`approval_notice`). A work
  item's run lays its call before the requester, only when that is the run's
  person and no eval, through `POST /api/ai/runs/:runId/call-approvals` (token
  purpose `call-approval`), raised as the work's question; only the
  recipient answers it.
- ADR-142: an invited account says yes before it is a member. A workspace
  invitation to an address with an account is issued, mailed and answered like
  any other, and the page behind the link names no account, because the inviter
  holds that link too. The account sees it on `/wartet` and accepts or declines
  on the page of the mail's link, with that token and a browser session only
  (`invitation_browser_only`), because an account's address proves no mailbox;
  the conditional update is the decision, a
  foreign or closed invitation is `not_found`, an existing role stays, and a
  global role is never granted this way. One open invitation per address and
  workspace.
- ADR-143: an answer is read out on a key its person may use, and the sound is
  not kept. ElevenLabs is a connection released for the purpose `speech` only
  (`USER` → `SYSTEM`, never a workspace's); its `SYSTEM` row is the one that
  holds a stored, encrypted secret, set by an admin at `/api/admin/speech-key`.
  `ai.speechAllowed` defaults off, and the person's consent, browser only,
  names provider, model and the paying account, because ElevenLabs keeps the
  text in that account's history. `loadSpeechGate` is asked before every part.
  `POST /api/ai/speech` streams a finished run's answer
  (`requireRunReader`) or a text part by part, without a queue; Telegram
  sends the voice message behind the text, once, about 5000 characters. A run
  never speaks (`speech_from_run`), an app token may. Each call is an `ai_run`
  of kind `SPEECH` with `characters` and no words.
- ADR-144: a run's Python is run by the broker and answered by the loop.
  `exo_code_execute` (`ai`, domain `code`, no route) hands a program to the
  broker's profile `code`, whose request names nothing: image (pinned by
  digest, pulled by `deploy.sh`), command and limits are the broker's (no
  network, 512 MB, 30 s, 64 processes, `noexec`), standard library only, and
  every program starts empty. Not mutating, open in every write mode; the
  output opens no foreign source and is fenced once the run has read one.
  `ai.codeExecutionEnabled` is off by default and only tightened by a
  workspace; a profile has to name `code`. The run's row keeps how it ran
  (`execution`), never what it printed.
- ADR-145: GitHub is its own MCP server, and a write can ask every time.
  GitHub is connected as an ordinary external server (ADR-086); the form only
  fills in its address, and which repositories are reachable is the
  fine-grained token's, never a list here. The access level `ask`
  (`ExternalMcpToolAccess.ASK`) is a writing tool whose every call the loop
  freezes and a person decides through ADR-141, whatever the foreign-text
  policy says; where nobody can be asked nothing goes out
  (`call_needs_person`), and only `callApproved` lets a frozen call past it.
- ADR-146: a search model changes beside the old one, and may be this host's
  own. `parseEmbeddingModel` derives provider, length, wording, floors and
  the key the vectors are stored under from the slug; `local/<name>[@512|@256]`
  is Ollama at `EMBEDDING_LOCAL_BASE_URL`, and nothing steps in for it.
  `document_embedding.embedding` has no length, each length its own partial
  HNSW index, and a query says the same cast and condition (`cosineDistance`,
  `indexedAt`). `search.embeddingShadowModelSlug` is written beside the active
  model and never read; changing over is exchanging the two settings. No write
  deletes another model's rows: a retired index goes by hand
  (`/api/admin/embedding-indexes`), the active and the second one never.
  A search waits five seconds for a vector at most, asks nobody for 30 s after
  three questions without an answer (`QueryPause`), and the backfill runs on
  its own queue, never on the one that dispatches the outbox (issue #156).
- ADR-147: the memory endpoint is a protected resource of its own. A token for
  `/api/mcp/memory` opens nothing else, while that endpoint also takes a token
  of the whole surface. Home Assistant cannot register itself, so a person makes
  client id and secret (`POST /api/me/connections/memory-client`, secret shown
  once); that client is linked to the memory resource only and serves only the
  account that made it. PKCE has no exception. It reads what the person reads,
  and the consent page says so.
- ADR-148: a page says what it is for, in one field the search reads.
  `Document.description` serves pages, databases and projects (its columns keep
  the old `databaseDescription` names behind `@map`). It is the last stretch of
  the search projection with a unit of its own in no block, leads the vector of
  the whole page and goes into no passage. "Passenden Ort vorschlagen" ranks a
  described page for itself and offers databases (`parentType`), which the
  browser asks about first because the page becomes a row. A run writes it
  where it may write a title; a public link does not show it.
- ADR-149: a figure is a checked definition, not a program. Step 1 is live: a
  code block with the language `mermaid` is drawn (`packages/editor/src/diagram.ts`,
  loaded only where one is), shown as an `<img>` and never as markup in the
  page, so nothing in it runs or loads; the document keeps the code block and
  nothing else. Step 2: the language `figure` holds a definition (a tree out of
  `FIGURE_CATALOG`, flat state, ADR-041 formulas computed by
  `evaluateFormula`), and `checkFigure` in contracts is the whole boundary
  before `json-render` draws it; a page write with a wrong one stands and
  warns, `exo_figure_check` carries the format. A reader's setting is never
  stored; free HTML or JavaScript is not allowed.
- ADR-150: revision 2026-07-28 of MCP is served beside the handshake ones, on the
  same URLs and stdio, by the same dispatcher (`modern.ts` is the envelope only).
  It has no session on the wire, so one is kept here for the journal: one
  credential, client name and version and endpoint, until 30 minutes of quiet or
  12 hours (`work-session.ts`, Redis). `subscriptions/listen` is a stream of its
  own, authorized per message; a stream this server ends is dropped, never
  answered, so the client comes back. Lists are `private` with a TTL. The official
  client is a dev dependency and runs the same tests in both eras.
- ADR-151: before a call nothing undoes, an MCP client asks its person instead of
  the model repeating the call, where that person switched it on for the
  credential (`askPerson` on `ApiToken` and `OauthConsent`, off by default,
  browser only; `EXOCORTEX_ASK_PERSON` for stdio) and the very call declares
  `elicitation`. A decline and a dismissed dialog end the call, never the repeat.
  The question is a random name kept in `WriteConfirmationGate`, bound to tool,
  arguments and account, five minutes, one answer. It is no authorization.
- ADR-152: a PDF export is an MCP task where the very call declares the
  extension (`packages/mcp-tools/src/task.ts`, an experiment, `exo_render_start`
  only). The handle is `render:<id>` and the export's row is the only state: every
  `tasks/get` and `tasks/cancel` is the ordinary REST call as the caller, and what
  is out of reach reads "Unknown task". A failed build is a completed task with an
  error as its result; everybody else gets the answer they always got.
- ADR-153: a model call without a run of its own is counted by the day.
  `ai_side_usage_day` holds day, purpose, model and whether the deployment paid,
  with calls, tokens and the price the provider named: no person, page or
  workspace, 400 days. `chargedProvider`, `chargedDecisions` and
  `chargedEmbeddings` wrap the provider where it is built, so a new caller is
  counted without knowing it; a call that writes an `ai_run` row is never wrapped.
  The usage report shows it apart from the runs (`beside`) and adds it to nothing.
- ADR-154: a figure is drawn in an MCP host's chat by one view. `exo_figure_check`
  names `ui://exocortex/figure` (MCP Apps), one HTML document with everything
  inline, bundled from `packages/mcp-tools/figure-app` with the same `checkFigure`.
  It gets the call's arguments from the host, asks for no right and no address,
  calls no tool (`visibility: ['model']`) and holds nobody's data. The name goes to
  every client, because HTTP keeps no handshake to look it up in; the answer stays
  text. No other tool gets a view without somebody asking.
- ADR-155: a picture on a page is found by a description, not by a picture vector.
  `search.describePictures` is per workspace and off, because the pictures leave
  the deployment. There is one description per picture (`imageDescription`, in the
  workspace owner's language, `writePictureDescription` the only writer for pages);
  it stands in the search text like a file's text and is foreign like it. The
  `describe-pictures` sweep hands out ten per run and compares search text with
  setting, which is how switching off works. A refusal counts against the picture
  (three times), an outage never. Covers, chats, SVG and projects stay out.
- ADR-156: with `ai.deploymentKeyAllowed` off, the deployment pays for nothing.
  The resolver takes `SYSTEM` out of every policy, a caller's own included, so no
  call site can go round it; work that ran on the deployment alone is paid by the
  workspace's own key and never by a person's, or it rests
  (`deployment_key_not_allowed`, `needsOwnKey`; the table in
  `docs/background-jobs.md`). On by default, a workspace only switches it off.
  Services on this host are not providers and go on.
  Full list: `docs/adr/`.

## How to extend the system

Each of these has a step-by-step recipe:

| Task                                                     | Document                    |
| -------------------------------------------------------- | --------------------------- |
| new shadcn component, custom primitive                   | `docs/ui-system.md`         |
| new editor node, block catalog entry, document migration | `docs/editor-extensions.md` |
| new WebSocket event                                      | `docs/architecture.md`      |
| new background job                                       | `docs/background-jobs.md`   |
| new AI provider, agent runner                            | `docs/ai-architecture.md`   |
| new storage backend                                      | `docs/architecture.md`      |
| new database property type, view type                    | `docs/database-views.md`    |
| new MCP tool, new AI tool                                | `docs/mcp.md`               |
| new interface string, message namespace, locale          | `docs/i18n.md`              |
| new mail template, a sender for a new kind of mail       | `docs/mail.md`              |
| new notification occasion or channel, a preference       | `docs/notifications.md`     |
| new admin setting, admin page                            | `docs/admin.md`             |
| new automation trigger or action                         | `docs/automations.md`       |
| new render template, new renderer                        | `docs/render.md`            |
| new project type, project build runner                   | `docs/projects.md`          |
| overview pages, digests, composition prompts             | `docs/overview-pages.md`    |
| new page template placeholder, template UI               | `docs/templates.md`         |
| new feature entry, the help page, the coverage gate      | `docs/features.md`          |
| new palette command, place, settings group in `Strg + K` | `docs/command-palette.md`   |
| new saved-query dimension, smart views, query blocks     | `docs/saved-queries.md`     |
| new work item field, status rule, run behaviour          | `docs/work-items.md`        |
| new kind of proposed change, a route in the propose mode | `docs/changesets.md`        |
| new agent profile field, a limit a profile can set       | `docs/agent-profiles.md`    |
| new attention kind, system option, who sees an item      | `docs/attention.md`         |
| new kind of share, a route that answers with pages       | `docs/sharing.md`           |
| new kind of eval check, a replay mode, an eval metric    | `docs/evals.md`             |
| new workflow node type, its editor form, a run status    | `docs/workflows.md`         |

## Deployment on this machine

The files under `deploy/systemd` and `deploy/nginx` are templates;
`scripts/render-deploy.mjs` fills in the repository's place, its owner and the
host name out of `APP_URL`, and `deploy.sh` installs the result (issue #417).
Nothing under `deploy/`, `apps/` or `packages/` may name this one host. What
only concerns this server (secret manager, neighbouring services, their backups)
lives in the private repository `exocortex-ops`, cloned to
`/var/www/exocortex-ops`.

`exocortex.app` is served by nginx with TLS in front of four
systemd units (`exocortex-web`, `exocortex-api`, `exocortex-collaboration`,
`exocortex-worker`), with the container broker `exocortex-sandbox` beside them
as the only holder of the Docker socket (ADR-081). See `deploy/README.md`.
