# Local development

## Requirements

- Node.js 24 LTS (`nvm use` reads `.nvmrc`)
- Corepack (`corepack enable`) — pnpm 11 is pinned in `packageManager`
- Docker with the Compose plugin, and a user in the `docker` group

## Setup

```bash
pnpm install
cp .env.example .env
```

Generate the two secrets:

```bash
openssl rand -hex 32   # BETTER_AUTH_SECRET
openssl rand -hex 32   # COLLABORATION_TICKET_SECRET
```

`@exocortex/config` validates the environment at startup. A missing or malformed
variable aborts the process with an English message that lists every offending
variable at once.

## Infrastructure

```bash
pnpm infra:up     # waits for all health checks
pnpm infra:down
pnpm infra:logs
```

Host ports are non-default so the stack can coexist with other services:

| Service       | Host port | Notes                                       |
| ------------- | --------- | ------------------------------------------- |
| PostgreSQL    | `5433`    | `pgvector/pgvector:pg17`                    |
| Redis         | `6380`    | append-only, `noeviction`                   |
| MinIO API     | `9110`    | bucket `exocortex` is created automatically |
| MinIO console | `9111`    |                                             |
| `minio-init`  | none      | one-shot: creates the bucket, then exits    |
| Mailpit SMTP  | `1026`    |                                             |
| Mailpit UI    | `8026`    | verification and reset mails land here      |
| Docling       | `5010`    | optional, see below                         |
| embeddings    | `11434`   | optional, profile `embeddings`, see below   |
| SearXNG       | `8090`    | optional, see below                         |
| stealth-fetch | `8092`    | optional, profile `stealth`, see below      |

Application ports: web `3210`, api `3211`, collaboration `3212`.

`docling` is the only service `pnpm infra:up` does not need. It is a ~7.7 GB
image that reads scanned PDFs through OCR, and nothing breaks without it: leave
`DOCLING_BASE_URL` empty and PDF extraction stays on the hosted OpenRouter
engine. To turn it on:

```bash
docker compose up -d docling
# then set DOCLING_BASE_URL=http://127.0.0.1:5010 in .env and restart the worker
```

Model weights are baked into the image, so the first conversion needs no
download. Conversion is CPU-bound at roughly 1.5 seconds per page.

`embeddings` is an Ollama server that turns pages and questions into vectors for
the semantic search on this host (ADR-146). The image has 8.6 GB, so it sits
behind a profile. `docs/admin.md` describes how to change over to it:

```bash
docker compose --profile embeddings up -d embeddings
docker exec exocortex-embeddings ollama pull embeddinggemma-2:270m
# then set EMBEDDING_LOCAL_BASE_URL=http://127.0.0.1:11434 in .env
```

`searxng` is optional in the same way. It is the search half of web research
(ADR-033): a metasearch engine that forwards a query to the real engines and
merges what comes back, so a run can find an address instead of having to know
one. The fetch half is a Steel browser, which is not in this compose file
because it runs outside it (`deploy/README.md` says where).

```bash
docker compose up -d searxng
# then in .env:
#   SEARXNG_BASE_URL=http://127.0.0.1:8090
#   STEEL_BASE_URL=http://127.0.0.1:3000
# and switch `ai.webResearchEnabled` on, which defaults to off.
```

Its configuration is `deploy/searxng/settings.yml`, mounted as a single file.
Two things there are worth knowing before changing them: `search.formats` has to
list `json` or every API request answers `403`, and mounting a directory over
`/etc/searxng` instead of that one file hides the image's own template and ends
in the same `403`.

`stealth-fetch` is optional too, and the only service built from this
repository (`deploy/stealth-fetch`) rather than pulled. It is the second
browser of web research (issue #407, ADR-130): a patched Chromium behind
Scrapling that reads pages Steel only gets a bot check for. It sits in the
compose profile `stealth`, so `pnpm infra:up` never builds the image (about
1.7 GB, and the build runs the service's tests, a real browser included);
naming the service starts it anyway:

```bash
docker compose build stealth-fetch && docker compose up -d stealth-fetch
# then in .env:
#   STEALTH_FETCH_BASE_URL=http://127.0.0.1:8092
# and switch `ai.webStealthFetchEnabled` on, which defaults to off.
```

It has no volume and keeps nothing: every request runs in a new process in a
new empty directory on a tmpfs, deleted afterwards. It runs alone on the bridge
`br-stealth` (network `exocortex-stealth-fetch`), which a deployment's host
firewall uses to keep it off private addresses; `deploy/README.md` has the
rules. Its own tests run without Docker too:
`cd deploy/stealth-fetch/tests && PYTHONPATH=.. python3 -m unittest`.

`minio-init` is the only service that is meant to be gone when `docker compose
ps` is run: it sets the bucket up once MinIO is healthy and exits. An `Exited
(0)` beside it is the success case, not a crashed container.

All data lives in named volumes (`exocortex-postgres-data`, `exocortex-redis-data`,
`exocortex-minio-data`, `exocortex-mailpit-data`). `stealth-fetch` has none.

## Database

```bash
pnpm db:migrate            # apply migrations (prisma migrate deploy)
pnpm db:seed               # users, workspace, nested example pages
pnpm db:reset              # drop, re-migrate, re-seed
pnpm --filter @exocortex/database db:studio
```

`packages/database/.env` is a symlink to the repository root `.env` so the Prisma
CLI finds `DATABASE_URL`.

#### Never apply a `prisma migrate dev` diff unread

The schema contains objects Prisma cannot express: the generated column
`document_search_index.searchVector` and four raw-SQL indexes
(`document_title_trgm_idx`, `document_property_value_json_gin`,
`document_search_index_searchVector_idx`, `document_search_index_title_trgm_idx`).
Prisma reads them as drift, so _every_ generated migration tries to drop them,
and the migration then fails halfway on the generated column:

```
ERROR: column "searchVector" of relation "document_search_index" is a generated column
```

Write the migration by hand instead: run `prisma migrate dev` to get a starting
diff, delete everything that is not your change, and apply it with
`prisma migrate deploy`. If a run already failed, clear the bookkeeping row with
`prisma migrate resolve --rolled-back <migration_name>` first. Prisma wraps each
migration in a transaction, so a failed one leaves the database untouched --
check with `\d document_search_index` before assuming otherwise.

### Seed data and credentials

`pnpm db:seed` creates the users **Johanna** (`OWNER`) and **Stefan** (`MEMBER`),
the shared workspace _eXocortex Team_ and six nested example pages whose content is
real Yjs state.

Passwords are never hardcoded. Either set them yourself:

```env
SEED_JOHANNA_PASSWORD=…
SEED_STEFAN_PASSWORD=…
```

or leave them empty and the script generates one-time passwords and prints them:

```text
  One-time development credentials (not stored anywhere else):
    johanna@exocortex.test  <generated>
    stefan@exocortex.test   <generated>
```

The two are sample people. Their addresses take the host of `APP_URL`, or
`exocortex.test` where that is no domain.

The seed is idempotent: re-running it rebuilds the example pages and resets the
credentials.

On a deployment that is in use, re-seeding is not an option — it would rebuild
example pages in a workspace people are working in. To issue a new password for
one account and change nothing else:

```bash
pnpm db:provision-user --email <address> --reset-password
```

It prints the password once. Put it back into `.env` under
`SEED_JOHANNA_PASSWORD` / `SEED_STEFAN_PASSWORD`, which is where the end-to-end
suite reads it from.

**These two accounts are not the person who runs the deployment.** They are
`johanna@` and `stefan@` the deployment's host in the _eXocortex Team_
workspace, and the suite creates and deletes pages as them; pointing it at a real
account would let it loose in a real workspace. They are also ordinary users
globally — `invitations.spec.ts` asserts that a signed-in seed user gets 403 from
`/api/admin/*`, so promoting one to global `ADMIN` breaks the suite rather than
enabling anything.

## Running

```bash
pnpm dev      # web + api + collaboration + worker in watch mode
```

The browser always talks to its own origin. In development Next.js rewrites
`/api/*` to the API process, so session cookies stay first-party exactly as they do
behind nginx in production.

## Checks

```bash
pnpm lint             # dependency boundaries, then oxlint, then ESLint
                      # (both linters walk the whole repository; oxlint
                      #  carries the policy, ESLint the few rules it cannot
                      #  express -- see eslint.config.mjs; oxlint is
                      #  type-aware and reads the packages' dist, so build
                      #  first after changing a package's exported types)
pnpm lint:fix         # the mechanical half of both
pnpm typecheck
pnpm test:unit        # everything that needs no infrastructure, on half the
                      # cores (EXOCORTEX_TEST_CPUS=all|<n>, scripts/run-tests.mjs)
pnpm test:integration # *.integration.test.ts on a throwaway stack (needs Docker)
pnpm test             # both halves
pnpm test:gates       # the root suite, scripts/**/*.test.ts: the gates against
                      # the repository, the host's alert scripts
                      # (scripts/notify-lib.test.ts) against a stand-in API,
                      # deploy.sh's review gate (scripts/review.test.ts)
                      # against a stand-in for claude, the Claude Code
                      # guard with scripts/wait-for.sh
                      # (scripts/claude-guard.test.ts), and the push hook
                      # against a throwaway remote
                      # (scripts/pre-push-hook.test.ts)
pnpm test:e2e         # Playwright against a running deployment
pnpm test:styleguide  # screenshots, axe and keyboard checks on /design-system
                      # (needs the web build and Docker; see below)
pnpm security-lab:up && pnpm security-lab:test && pnpm security-lab:down
                      # the security lab's PR suite (needs the build and
                      # Docker; see below)
pnpm security-lab:static
                      # Semgrep and Trivy in pinned containers, no lab needed
                      # (Docker; --pr without the images, --release requires
                      # them)
pnpm security-lab:zap # OWASP ZAP against the running lab, passive (Docker;
                      # --active with SECURITY_LAB_ZAP_ACTIVE=1 attacks it)
pnpm security-lab:sandbox
                      # #180: the container broker as built, on the host,
                      # while the lab is down (Docker)
pnpm security-lab:release
                      # the release suite: all of the above for one commit,
                      # one report (security-lab/reports/release/)
```

### The styleguide gate

`pnpm test:styleguide` (`scripts/test-styleguide.sh`, issue #127) checks the
canonical examples on `/design-system` three ways: screenshot baselines
(`e2e/styleguide/visual.spec.ts`), an axe scan against WCAG 2.2 A and AA plus
keyboard smoke tests (`a11y.spec.ts`), and the page's own behaviour
(`design-system.spec.ts`). `test:visual` and `test:a11y` run one file each.

It needs no deployment and no account. The script serves the existing web
build with `next start` on port 3290 (`STYLEGUIDE_PORT` moves it) and runs the
browser inside `mcr.microsoft.com/playwright` at the version `e2e` pins, because
a baseline only compares with a screenshot rasterised by the same Chromium, fonts
and FreeType. Never run these specs with a bare `playwright test` on the host:
the antialiasing alone differs, and every shot goes red. Rebuild the web app
first when the change is in CSS or a component, or the gate checks the old
build.

A red screenshot is a difference to review, not a verdict. Open the diff in
`e2e/test-results` (from CI: `gh run download <run-id> -n styleguide-test-results`), then either fix the code or, when the change is meant, run
`pnpm test:styleguide:update` and commit the new baselines on their own with the
decision they record. Rewriting baselines to get a build green defeats the
gate. An axe exception goes into `EXCEPTIONS` in `e2e/support/axe.ts` with its
reason, scoped to the elements it covers; the rule keeps running everywhere
else. The same helper scans the real screens in `e2e/tests/accessibility.spec.ts`
(issue #151), which runs with the rest of `pnpm test:e2e` against a deployment;
one file alone is `cd e2e && npx playwright test tests/accessibility.spec.ts`.

### The security lab

`security-lab/` (issue #181, ADR-133) is where negative security tests run:
cross-tenant access, token scopes, withdrawn rights, open sockets after a
withdrawal, the regressions of #177 to #180, the address check against a
name server and target the lab controls, foreign text that asks the built-in
AI for a write, and in a real Chromium the cases
only a browser decides (stored XSS, CSRF from a foreign page, an open tab
after signing out or a withdrawn grant: `security-lab/suite/*.browser.spec.ts`). They run against a closed copy
of the application, never against a deployment, and that is the line between
this suite and `e2e/tests/security.spec.ts`, which asks the same kind of
question of a running deployment. A service-level test of the same property
stays an integration test; `security-lab/src/coverage.mjs` names both halves.

`pnpm security-lab:up` builds the lab out of the existing build artefacts,
with a web build of its own for the lab's origin in `apps/web/.next-lab`
(Docker, about a minute, up to 3 GB), `pnpm security-lab:test` runs the suite
and writes `security-lab/reports/summary.md`, `pnpm security-lab:down` removes
everything again. On this host never beside `build.sh` or `deploy.sh`; `up`
refuses while one runs. `bash scripts/build.sh --security-lab` runs all three
after the build, and the CI does so on every push. `pnpm security-lab:static`
(stage 2) needs no lab: Semgrep with the project's own rules and pinned
public ones, Trivy over the Python requirements, the Dockerfiles, the compose
files, the systemd units and the images on this machine; it writes
`security-lab/reports/static/`, and build.sh runs it without the images
before the lab comes up. A finding is fixed or accepted with a reason in
`security-lab/semgrep/baseline.json` or `security-lab/trivy/exceptions.json`.
`pnpm security-lab:zap` (stage 3a) runs OWASP ZAP against a lab that is up,
passive unless asked twice, and decides its findings against
`security-lab/zap/exceptions.json`; it is part of the release suite, not of
CI. `pnpm security-lab:sandbox` checks the LaTeX container broker as built,
on the host and while the lab is down, and build.sh runs it before the lab
comes up. `pnpm security-lab:release` is the release suite: every part for
one commit, one report in `security-lab/reports/release/`, and what the
multi-tenant launch needs (`docs/security-launch-checklist.md`). Services,
the synthetic accounts and how to add a case: `security-lab/README.md`.

### The Firefox WebSocket harness

`bash e2e/firefox-harness/run.sh` (issue #166) replays deploys and outages
against an isolated eXocortex in a real Firefox release and watches an
unrelated WebSocket origin in the same browser while it does. It is not part
of `build.sh`: one run takes the better part of an hour. It needs Docker and
the built API and collaboration server, fetches Firefox and geckodriver into
`e2e/firefox-harness/.bin` on its own, builds its own copy of the web app
(`apps/web/.next-harness-<label>`) and never touches a live unit, database,
Redis or bucket. Run it after a change to `collaboration-connection.ts`,
`realtime-provider.tsx`, the wake signals or the proxy configuration;
`e2e/firefox-harness/README.md` has the scenarios, the variants (negative
control, several tabs, a lowered WebSocket cap) and how to read the results.

### README screenshots

The pictures in `README.md` come from the running application, never from a
mock-up, and are made by `e2e/readme/screenshots.spec.ts` through its own
config (issue #190). It is not part of any gate: run it by hand when the
interface has moved on far enough that the pictures no longer show it.

1. Hand out a throwaway account on `@exocortex.test` with a neutral name and an
   empty workspace. The script refuses any other domain, so it can never sign
   in as a real person or fill a real workspace:

   ```bash
   pnpm db:provision-user --email readme-demo@exocortex.test \
     --name "Demo User" --workspace "Field Notes"
   ```

2. Take the pictures (against `E2E_BASE_URL`, default `APP_URL`).
   The script fills the workspace with made-up English pages, links and a task
   database, then writes five WebP files of 1600 × 1000 pixels into
   `docs/images/readme/`. The AI picture costs one real run of the default
   model; `README_DEMO_AI=0` leaves it out.

   ```bash
   cd e2e
   README_DEMO_EMAIL=readme-demo@exocortex.test README_DEMO_PASSWORD=<printed> \
     npx playwright test -c readme.config.ts
   ```

3. Look at every picture before committing it: no real name, address, avatar,
   token, host name or file may be in it. The AI answer is new on every run,
   so read it too.

4. Remove the account and its workspace again. Both are test data by their
   domain; `--older-than 0` lifts the sweep's two-hour grace, so run it only
   while no test suite is running:

   ```bash
   pnpm --filter @exocortex/api test-data:prune -- --older-than 0
   ```

### Which half a test belongs in

The file name decides, and the test-split gate
(`scripts/check-test-split.mjs`) is what keeps the name true:

| Name                            | May open                         | Run by                  |
| ------------------------------- | -------------------------------- | ----------------------- |
| `something.integration.test.ts` | the throwaway Postgres and Redis | `pnpm test:integration` |
| `something.test.ts`             | nothing but the process it is in | `pnpm test:unit`        |

`pnpm test:unit` is what `build.sh` runs and therefore what CI runs, so a unit
test that quietly connects to a database is two problems at once: red on a
machine that has no containers, and on this host pointed at the _live_ database
rather than a throwaway one. The gate reads the tests for the constructors that
open a connection (`createPrismaClient`, `new Redis`, `Test.createTestingModule`
and the rest) and names the file and the line when it finds one in the wrong
half. The fix is a `git mv`, or a fake handed to the subject instead of a real
client — most service tests already do the latter.

The other half of the gate is the manifest: a workspace with test files has to
declare `test:unit` and `test:integration`, spelled the same way everywhere,
because `turbo run test:unit` reaches a workspace only through the task it
names. Four apps once had tests that no CI run ever executed for exactly that
reason (issue #93).

### What `pnpm typecheck` covers

Every TypeScript file in the repository, tests included, and it takes several
projects per place rather than one, because what is checked and what is emitted
are two different lists:

| Project                                   | Holds                                                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------ |
| `<workspace>/tsconfig.json`               | all of `src/`, the shipped code and its tests: what `typecheck` runs                       |
| `<workspace>/tsconfig.build.json`         | the same without `src/**/*.test.ts`: what `build` emits into `dist/`                       |
| `apps/api/tsconfig.scripts.json`          | the operator scripts: Obsidian import, deletions, prune, token creation                    |
| `packages/database/tsconfig.scripts.json` | the seeds, `provision-user`, `prisma.config.ts`                                            |
| `tsconfig.tools.json`                     | every `vitest.config.mts`, the integration guard, `next.config.ts`, `scripts/**/*.test.ts` |

Only `tsconfig.build.json` emits, and it is the shorter list: a compiled test
belongs in no bundle. Everything else checks without emitting, which is what
lets the tests and the operator scripts be checked at all. They had not been,
for as long as they had existed: `apps/api/scripts/import-obsidian/verify.ts`
had lost every one of its imports and would have thrown a `ReferenceError` on
its first run against the live database, with lint and CI both green (issue
#95), and the 164 test files behind the old `exclude` turned out to hold some
230 type errors of their own -- incomplete mocks, constructors that had grown an
argument, a compaction test passing three options the function had stopped
taking (issue #99).

`scripts/check-typecheck-coverage.mjs` is the gate under it. It asks `tsc
--showConfig` which files each project resolves to and compares that with the
tree, so a new file in a directory nothing covers fails the build, and so does a
`tsconfig` that neither a `typecheck` nor a `build` script runs. There is no
exception for tests.

### What the frontend tests and what it leaves to Playwright

`apps/web` has a Vitest suite of its own (issue #59), and it is deliberately
narrow. It holds state and transformation logic that fails identically with and
without a browser: the page tree's bookkeeping, the optimistic move behind a
drag, a table view's column layout, the icon ranking, the German error messages,
the diagnostic ring buffer. Each case is one function call, and a failure names
the branch rather than the pixel.

Everything a browser is actually needed for stays in `e2e/`: the editor,
drag-and-drop itself, collaboration, and whole page flows. The rule of thumb is
the runner's environment — the suite runs in `node`, so a test that would need a
DOM is a test that belongs in Playwright. The one module that talks to `window`
(`src/lib/connection-log.ts`) is handed a stub, which is also the only way to
see what it writes into storage after a bad hour.

```bash
pnpm --filter @exocortex/web test:unit
```

### Where the integration tests run

Not against the infrastructure from `pnpm infra:up`, and since issue #94 they
cannot be made to. `pnpm test:integration` is `scripts/test-integration.sh`,
which brings up a second stack from `docker-compose.test.yml` — its own
Postgres on 5435 and its own Redis on 6382, both empty — applies the migration
history to it, seeds the AI model registry, runs the suites and removes the
stack again.

```bash
pnpm test:integration                                    # all of it
bash scripts/test-integration.sh @exocortex/api          # one workspace
bash scripts/test-integration.sh --keep                  # leave it up to poke at
```

Two properties are worth knowing:

- **The tests cannot reach anything else.** `vitest.setup.integration.ts` runs
  before every integration test file and refuses the run unless `DATABASE_URL`
  and `REDIS_URL` are literally the ones the script just created. A suite
  started by hand fails with a message saying so rather than opening a
  connection to whatever `.env` points at — which on the deployment host is
  production. Nothing is exempt and there is no override flag.
- **Nothing survives the run.** Both data directories are tmpfs, so the
  database exists only in memory, and the stack is torn down before it is
  brought up as well as afterwards — the pre-flight teardown is what heals a
  run that was killed before its trap could fire. The tmpfs mounts are also
  what keeps anonymous volumes away: the Postgres and Redis images declare a
  `VOLUME`, and a container removed without `-v` leaves one behind. 919 of
  those, 46.7 GB, had accumulated from the migration gate by 2026-09-19.

A consequence worth saying out loud: the suites start against an **empty**
database, so a test may not assume anything exists that it did not create. The
one exception is the AI model registry, which the script seeds because it is
reference data rather than somebody's content.

`apps/api/scripts/delete-test-data.ts` still exists and still works. It is now
an operator tool for the leftovers of the old arrangement, not part of any test
run: it recognises test data by the accounts, which live at `@exocortex.test`
(reserved by RFC 6761, so it can never be a real address), and spares any
workspace with even one real member or anything younger than `--older-than`.
`--dry-run` only reads: it lists every test signing key, test OAuth client and
workspace the real run would remove and writes nothing in any step (#359; the
decisions and their unit test are in `apps/api/scripts/prune-test-data.ts`).

The Playwright suite reads the repository's `.env` itself
(`e2e/support/env.ts`), so on this host `pnpm test:e2e` needs no preparation at
all. It wants `SEED_JOHANNA_PASSWORD` and `SEED_STEFAN_PASSWORD` to be in there;
see "Seed data and credentials" above for how to reissue one.

Anything already exported wins over the file, which is how a run is pointed
somewhere else:

```bash
E2E_BASE_URL=https://staging.example.com pnpm test:e2e
E2E_BASIC_USER=…  E2E_BASIC_PASSWORD=…   # only if that deployment has a basic auth realm
```

Browsers are installed once with
`pnpm --filter @exocortex/e2e exec playwright install chromium firefox --with-deps`
(Firefox only for the `firefox` project, which runs `spellcheck.spec.ts`).

The teardown (`e2e/support/global-teardown.ts`) cleans up in two halves, because
the run leaves two kinds of thing behind:

- **the workspaces it created**, one per scenario, deleted outright. The ids are
  in `e2e/.created-workspaces`:
  `pnpm --filter @exocortex/api workspaces:delete -- --ids-file e2e/.created-workspaces`
- **the pages it created in the seeded workspace it signed in to**, which cannot
  be deleted with the workspace because that workspace has to survive. The
  teardown removes the pages in it that are newer than the moment the run
  started, with their files. A file uploaded to an older page or into a chat
  stays. The window is in `e2e/.run-scope`:
  `pnpm --filter @exocortex/api documents:delete -- --workspace <id> --created-after <iso>`

A window rather than a list of page ids, because tests create pages through the
tree, the editor and the API, and a list would miss whichever path someone adds
next. It was written after the seeded workspace reached 1,271 pages against the
six that belong there.

Both halves need database and object-storage access, so a run against a
deployment on another host warns and leaves things behind rather than failing.
`E2E_SKIP_CLEANUP=1` keeps everything on purpose, for inspecting what a failed
test built.

Also worth knowing: `AI_PROVIDER` is read by the suite itself. The AI test
asserts the mock provider's echo only when it is set to `mock`, so a run
against a deployment on a real provider still checks everything that does not
depend on which provider answered.

## Troubleshooting

| Symptom                                                            | Cause and fix                                                                                         |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `EnvironmentValidationError` on startup                            | a variable is missing; the message lists them. Compare with `.env.example`.                           |
| `permission denied … docker.sock`                                  | add your user to the `docker` group and start a new login session.                                    |
| `Environment variable not found: DATABASE_URL` from the Prisma CLI | the `packages/database/.env` symlink is missing: `ln -s ../../.env packages/database/.env`.           |
| Editor shows "Editor nicht verfügbar"                              | the collaboration server is not running, or `PUBLIC_COLLABORATION_URL` does not match the deployment. |
| Search finds nothing right after typing                            | persistence and materialization are debounced (about 2 s each). Watch the job progress indicator.     |
| `Too many requests` while logging in                               | the deliberate sign-in rate limit (10/minute per IP). Wait a minute.                                  |
| Browser bundle points at `localhost` in production                 | `next build` needs the env file: check the `apps/web/.env` symlink and rebuild.                       |
