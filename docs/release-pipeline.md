# The release pipeline

How this repository checks a commit and how the maintainers' own installation is
rolled out. The first half (`build.sh`, the CI) concerns everybody who changes the
code. The second half (`deploy.sh`, the review gate, the Claude Code guard and the
push hook) is the maintainers' own arrangement for a repository that AI agents
work in: it installs managed settings for Claude Code and a push hook on the host it
runs on. To run eXocortex on a server of your own, follow `deploy/README.md`
instead. "Step 14" and the like count the numbered list below.

## Deploying a change

```bash
bash scripts/deploy.sh
```

That is the whole of it. This section describes what the script does and why,
so a failure part-way through is readable; it is not a list to type out. There
was one until 2026-08-14, and the trouble with a manual is that steps get
skipped, the order drifts from session to session, and nothing records which
commit actually went live.

### Two scripts, one boundary

`scripts/build.sh` answers "is this commit healthy" and **starts nothing**. It
can be run at any time, including on a machine that is serving nothing.
`scripts/deploy.sh` calls it and then does everything that touches the running
system. Nothing above that line lives in `deploy.sh`, and nothing below it lives
in `build.sh`.

```bash
bash scripts/build.sh                 # validate and build, touch no service
bash scripts/build.sh --skip-checks   # hard gates only, no lint/typecheck/tests
bash scripts/build.sh --full-tests    # also integration tests and the styleguide gate (Docker)
bash scripts/build.sh --security-lab  # also the security lab's static checks and PR suite (Docker, up to 3 GB)
bash scripts/deploy.sh --dry-run      # the build and the review, then stop before the first change
```

### What build.sh does

0. **Working tree must be clean.** Hard, first, and not covered by
   `--skip-checks`. Everything downstream identifies a deployment by its commit;
   an uncommitted file changes what gets built without changing what the markers
   record.
1. **Headroom.** Under 1 GB available is a refusal, under 2 GB a warning. This
   host has 16 GB shared with everything else on it, the four units keep serving
   throughout, and the Next.js build alone can summon the OOM killer — which does
   not pick its victim carefully and may take a live unit instead. The step
   also prints which memory limits apply (see "Memory limits" below).
2. **`pnpm install --frozen-lockfile`.** A build installs exactly what the commit
   records. If the lockfile is behind, run `pnpm install` by hand and commit it.
3. **Prisma client**, before anything type-checks against it.
4. **The hard gates.** Always on, no bypass, about twenty seconds together (half of it the migration gate's container):

   | Gate                               | Catches                                                                                                                                                                     |
   | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `check-dependency-boundaries.mjs`  | a manifest depending on a package the graph forbids                                                                                                                         |
   | `check-env-example.mjs`            | a variable the code reads and `.env.example` does not document, or the reverse                                                                                              |
   | `check-brand-spelling.mjs`         | `Exocortex` where a human reads it (rule 10)                                                                                                                                |
   | `check-semantic-colours.mjs`       | a literal colour in the interface instead of a token (rule 9, `DESIGN.md` §7, issue #128)                                                                                   |
   | `check-mcp-catalog.mjs`            | a REST route with no tool behind it, and a tool calling a route that is gone (rule 11, ADR-014)                                                                             |
   | `check-capability-parity.mjs`      | a tool the built-in AI does not get, a screen no agent can reach, a stale matrix (rule 12, ADR-025)                                                                         |
   | `check-feature-coverage.mjs`       | a tool, screen or automation trigger the feature registry does not describe, and a claim that matches nothing (rule 15, ADR-040)                                            |
   | `check-palette-coverage.mjs`       | a screen the command palette cannot open and no reason excuses, a command opening a gone screen, a settings group without search words (rule 16)                            |
   | `check-manual.mjs`                 | a feature without a place in the user handbook, a chapter that does not say what the application says, a relative link in the documentation that leads nowhere (issue #440) |
   | `check-docs-current.mjs`           | a package, queue, maintenance task, compose service or unit no central document names, and claims the tree disproves (rule 13, issue #58)                                   |
   | `check-test-split.mjs`             | a unit test that opens a database, and a workspace whose tests no CI run executes (issue #93)                                                                               |
   | `check-typecheck-coverage.mjs`     | a TypeScript file outside every tsconfig, tests included, and a project file nothing runs (issue #95, issue #99)                                                            |
   | `check-migrations-reproducible.sh` | a migration history that does not rebuild `schema.prisma` from zero                                                                                                         |
   | `check-i18n.mjs`                   | a locale missing a key German has, a translation whose ICU arguments or plural categories drifted, a stale machine translation (ADR-062)                                    |
   | `check-i18n-keys.mjs`              | a namespace or literal key the code asks a translator for that the German catalogue lacks, with file and line, before tsc sees it (issue #325)                              |
   | `check-i18n-literals.mjs`          | a file that gained inline German interface text, and a baseline left looser than the code it describes (issue #98)                                                          |
   | `check-secrets.sh`                 | a credential in a tracked or new file, or in any commit since the full history scan; printed redacted (issue #218)                                                          |
   | `check-dependency-audit.mjs`       | a critical advisory anywhere or a high one in production, without a dated exception in `.dependency-audit.json`; a lockfile no scan covers (#219)                           |

   Each one prints its findings and one sentence on how to fix them. The
   migration gate replays the whole history onto a throwaway Postgres container
   and never touches the live database.

   The secret-scanning gate runs Gitleaks 8.30.1 (MIT), downloaded once from
   the release into `~/.cache/exocortex/tools` (`EXOCORTEX_TOOL_CACHE`) and
   checked against its pinned SHA-256 before every run; offline and without a
   cached copy it is red, not skipped. It copies the tracked files and the new
   ones git does not ignore into a scratch directory first, so the root `.env`
   is never read, and it scans every commit after the full history scan
   recorded in the script (which is why the CI checks out with
   `fetch-depth: 0`). Findings name rule, file, line, commit and fingerprint,
   never the value. Exceptions live in `.gitleaks.toml` only, each with path,
   value pattern and reason; `docs/security.md` ("Secret scanning") says what
   to do with a real finding.

   The dependency gate asks the advisory database through `pnpm audit` (and
   `npm audit` for the Firefox harness's own lockfile), so it needs the
   registry and is red without it, like the install step before it. It is live:
   a commit that was green yesterday can be red today because an advisory was
   published overnight. That must not hold up an urgent deploy unnoticed, so
   the red message says how to take the fix or add a dated exception to
   `.dependency-audit.json`; `docs/security.md` ("Dependency advisories") has
   the severity rules and the process. The same script runs daily in
   `.github/workflows/dependency-audit.yml`, and Dependabot proposes the
   security updates as pull requests that go through this build.

5. **Build**, one package at a time in dependency order, web last. The order
   comes out of `scripts/dependency-graph.mjs`, so a new package cannot be
   forgotten. `.build-marker` records which commit the artefacts belong to, and
   a matching marker skips the build.
6. **Soft checks**, skippable with `--skip-checks`: `oxlint` and then
   `eslint .`, both from the root and both over the whole tree — the root
   scripts, `apps/api/scripts` and `e2e` are covered by the size policy too, and
   a per-package `src` run never saw them. Since issue #84 oxlint carries almost
   all of the policy and ESLint is left with the handful of rules it cannot
   express. Since issue #137 oxlint also reads the types (about 12 seconds and
   2 GB instead of one second), which is why it runs after the build: the
   packages' `dist` declarations are what it sees across a package boundary. Then `pnpm format:check`, `pnpm typecheck`, the gate tests, and
   `pnpm test:unit` — every test in every workspace that needs no
   infrastructure, with its parallelism bounded by `scripts/run-tests.mjs`
   (issue #313): the tests may keep half the cores busy, as two vitest workers
   per workspace and as many workspaces side by side as the rest allows (on
   the deployment host two workspaces of two workers each). `EXOCORTEX_TEST_CPUS` changes the budget (`all` or
   a number); the CI workflow sets `all`, because its runner serves nothing
   else. Before, turbo ran ten workspaces at once and every vitest one worker
   per core but one: up to 70 test processes, a load of 60 to 70, eight of
   twenty workspaces red on their 5 s limits and every one of them green alone.
   The answer to a test that runs out of time is that bound, never a longer
   limit in the test; a test that is close to its limit on its own is a test
   to repair. `pnpm test:integration` goes through the same helper.
   `--full-tests` adds `pnpm test:integration`, which brings up
   a Postgres and a Redis of its own (`docker-compose.test.yml`), migrates
   them, runs the suites and removes them again. Until issue #94 those suites
   talked to the **production** database on the deployment host; a guard now refuses any
   connection but the throwaway one, so the flag is a question of half a minute
   of container startup rather than of risk. After them `--full-tests` runs the
   styleguide gate, `pnpm test:styleguide` (issue #127): screenshot baselines,
   an axe scan and keyboard smoke tests against `/design-system`, served from
   the web build this step just made by a `next start` of its own on port 3290,
   with the browser in the pinned Playwright image. It touches no live unit.
   `docs/local-development.md` says what to do when a screenshot goes red.
   Last, and only with `--security-lab` or `EXOCORTEX_SECURITY_LAB=1`, the
   security lab (issue #181, ADR-133): first its static checks without the
   images (`lab.sh static --pr`: Semgrep and Trivy in pinned containers
   without a network, about three minutes, 2 GiB at most), then the
   container broker as built, asked for probe containers on a socket of its
   own (`lab.sh sandbox --pr`, a few seconds; the TeX half only where a TeX
   image exists), then
   `pnpm security-lab:up`, `test` and
   `down`, a closed copy of the application built from this step's artefacts
   on an internal network with synthetic data (and a web build of its own for
   the lab's origin, `apps/web/.next-lab`, never `.next`), and the PR suite of
   negative tests against it, HTTP and browser. Its containers are limited to 3 GB together
   (`EXOCORTEX_LAB_MEMORY_MAX`), and `down` runs whatever happens.
   `deploy.sh` sets the switch to 0: the lab never runs beside a rollout.

   Which half a test is in follows from its name (`*.integration.test.ts`) and
   is enforced by the test-split gate above. Until issue #93 the default step
   named twelve packages by hand instead, so nothing under `apps/` was ever run
   by CI, and nine failing tests sat on `master` behind a green build.

   `format:check` is a soft check rather than a hard gate on purpose: an
   unformatted file is not a wrong file. It only became runnable in `73009f7`,
   which is `prettier --write .` over 315 files and nothing else — a config had
   been describing the repository since the first commit without ever having been
   applied to it. Fix a red one with `pnpm format`, and keep the reformat out of
   the commit that caused it.

### What deploy.sh adds

Before any of the steps below, and again right before the migrations and right
before the restart, the script refuses while an AI run is alive: `RUNNING`
with a heartbeat younger than 60 seconds, or `PENDING` and younger than five
minutes (the reaper's own thresholds from `packages/contracts/src/ai-runtime.ts`,
so a run the reaper would close blocks nothing). A restart cuts a run off in
the middle of writing pages, so there is no flag around this, and a database
that cannot be asked counts as a refusal, not as "nothing running". The third
check exists because a run can start while the build is going; if it trips,
the migrations have run and the old code is still serving, which is the state
every deploy passes through anyway. The check hands psql the database password
in its environment rather than in the connection string on its command line,
where `ps` would show it.

Right after the first of those checks, the script warns (and does not refuse)
when the password in `DATABASE_URL` is still the one `.env.example` ships. The
two are compared, never printed. Rotating it: `ALTER ROLE` with the new
password through `docker exec -i exocortex-postgres psql` (stdin, not an
argument), then `DATABASE_URL` and `POSTGRES_PASSWORD` in `.env`, then a
restart of the four units. `POSTGRES_PASSWORD` only matters when the volume is
initialised; the backups reach the database through the container's local
socket and need no password.

7. **Where we are.** Refuses when `origin/master` has commits this checkout does
   not; says how many commits are not pushed yet, which is the normal case,
   because they are pushed only once they are live (see "The push hook"). No
   `git pull` — development and deployment are the same host here, so there
   is nothing to fetch. It also reads `core.hooksPath` and stops, before the
   build, when the setting names anything but the push hook's directory.
8. **Review** (issue #422), after the build and before anything on the live
   system changes: `scripts/review.mjs` has `git diff <live commit> HEAD` read
   by a separate `claude -p` that knows nothing of the author's reasons.
   `deploy.sh` tells it which commit it is rolling out
   (`EXOCORTEX_REVIEW_HEAD`), and it gives no verdict for any other; from
   here on, every step that changes the live system first checks that HEAD is
   still that commit and the tree still clean (`refuse_if_moved`), so what
   was reviewed is what goes live.

   The live commit is `.last-deployed-sha`. Without one, or with one this
   repository does not know, the step refuses and asks for
   `EXOCORTEX_REVIEW_BASE=<sha>`. A base named by hand has to be an ancestor
   of HEAD with another tree, and with a readable marker the marker or an
   ancestor of it: it can widen the review, never narrow it. Naming one is
   recorded and reported like the emergency switch below. HEAD equal to the
   live commit, or with its tree, needs no review.

   **The gate runs as the live commit has it.** `deploy.sh` decides which
   copy runs, from the marker alone: when the live commit has
   `scripts/review.mjs`, its `scripts/` and `deploy/` are taken out of it
   (`git archive`) into a directory made with `mktemp` and the gate runs from
   there, template `scripts/review/prompt.md` included; the directory is
   removed afterwards, and only that one. The gate's code and instructions
   are then the live ones, and a change to the gate takes effect one deploy
   later. The commit being rolled out runs its own gate
   whenever the live commit offers none: while it has no gate (the first
   deploy with this step), and also when the marker is missing or is not a
   full 40-character commit name this repository has. The gate then refuses
   for want of a base unless one is named by hand, but that refusal is the
   new commit's own code.

   **The reviewer can only read.** Its working directory is a copy of HEAD
   written straight from git's objects into a directory of its own under the
   temporary directory: no checkout, so no hook, filter or attribute of the
   commit runs or decides what is written, and a symbolic link arrives as a
   file holding its target. There are no ignored files in it, so no `.env`.
   The directory names the process that made it and is removed afterwards;
   one an interrupted run left is removed by the next run once that process
   is gone. Its tools are Read, Grep and Glob, in `dontAsk` mode, which
   refuses everything else, a path outside its directory included. It has no
   shell: several git options name a file to read or write, so a read-only
   git allowlist is not one. What git would tell it is written into
   `review-material/` in its directory: `diff.patch` (lockfile included),
   `commits.txt` with the full messages, `stat.txt`, and under `base/` the
   changed files as the live commit has them; up to 100,000 characters the
   diff is in the prompt too. It loads no settings file, so no hook, plugin
   or permission of this machine and none from a `.claude/` inside the
   change, no MCP server, no auto memory, and it saves no session; the memory
   hooks' own switch `EXOCORTEX_MEMORY_DISABLED=1` is set as well, because
   the result can describe an open gap and must not reach the agents'
   memory. Its environment is built from an allowlist (PATH, HOME, locale,
   terminal, temporary and XDG directories, proxy and certificate settings,
   and how `claude` signs in), so nothing of a surrounding Claude Code
   session and nothing else a shell exported reaches it. `claude` is found in
   PATH, then in `~/.local/bin`; no variable names another binary. Every git
   call of the gate runs without hooks, file system monitor, system or global
   configuration, and its diffs without external diff programs or text
   conversion. Ctrl+C or a SIGTERM to the gate ends the reviewer's whole
   process group, and the run is no verdict.

   The template tells the reviewer to treat any change to `scripts/deploy.sh`,
   the gate, the marker or another deploy check as security-critical, and a
   change that weakens one as a `blocker`, and to read the lockfile's hunks
   when `pnpm-lock.yaml` changed.

   The answer is a structured verdict (`--json-schema`): `approve` or
   `changes_required`, the latter exactly when a finding is a `blocker`, each
   finding with severity, file, line and its sequence of events. It is kept
   in `${XDG_STATE_HOME:-~/.local/state}/exocortex/reviews/<base>-<tree>-<messages>.json`
   (directory 700, files 600, never in the repository, rule 17), bound to the
   live commit, HEAD's tree and a hash of the commit messages (public text
   too, so a reworded commit is a new question). The same question is never
   asked twice: a re-run after a deploy that failed further down costs no
   review, and asking again cannot turn a refusal into an approval. A wrong
   finding: delete that one file by hand, or use the switch below. Anything
   else is no verdict and is not kept, and the step stops with exit 2 rather
   than "changes required": no answer within
   `EXOCORTEX_REVIEW_TIMEOUT_SECONDS` (1800 by default, at most 3600, below
   the age at which a later run takes a reviewer's copy for left behind; a
   larger value is itself no verdict), an answer that is not
   a consistent verdict (raw output beside the verdicts as
   `*.unreadable-*.txt`), no `claude` program, a `claude` that is not signed
   in (start it interactively as this user and sign in again), or any error of
   the gate itself. `EXOCORTEX_REVIEW_MODEL` picks the model, otherwise the
   account's default.

   The emergency switch is `EXOCORTEX_REVIEW_BYPASS="<reason>"`, only with a
   reason. It skips the review, appends time, HEAD, base, tree and reason to
   `protocol.log` beside the verdicts (as it does for a base named by hand),
   and tells the maintainer through `deploy/notify-lib.sh` (Hermes when that fails)
   which commit went out unreviewed, without the reason or anything else
   about the change.

   What this step cannot hold on its own: the gate trusts files and
   environment variables the deploying user can write, and code of the commit
   being rolled out runs as that user before the gate does. For Claude Code
   agents on the deployment host, the guard installed in step 14 refuses the review
   variables, a changed PATH, HOME or XDG directory for a deploy, and any
   write to the marker or the gate's state, and the push hook keeps a commit
   off master on GitHub until it is live. A commit that changes `scripts/deploy.sh` itself still runs before
   the gate, which is why the live template tells the reviewer that any
   change to `scripts/deploy.sh` or to the gate is security-critical.

   One deploy runs at a time: `deploy.sh` takes a lock (`flock`) outside the
   repository before anything else and refuses while another holds it.

   `--dry-run` runs this step too: it changes nothing live, and its verdict is
   kept for the real deploy. `scripts/review.test.ts` (in `pnpm test:gates`)
   holds the decisions against a stand-in for `claude`, and that
   `deploy.sh` asks before every live step.

Before the migrations comes step 2c: `scripts/render-deploy.mjs` fills the
templates under `deploy/systemd` and `deploy/nginx` from the repository's
place, its owner and `APP_URL`. A value that does not fit stops the deploy
while nothing has changed. The files are filled in again right before each step
that installs some of them as root.

9. **Migrations.** `prisma migrate status` first so the pending list is on screen,
   then `pnpm db:migrate` (`prisma migrate deploy`). Never `migrate dev` against
   this database: it offers a reset when it sees drift, and the drift it sees
   here is the search index it cannot model.
10. **Model registry**, only when `seed-ai-models.ts` changed since the deployed
    commit. Idempotent either way — it upserts by slug and re-wires vision
    companions — but it is still a write against the live database.
11. **nginx**, only when the configuration changed. The new file is installed,
    tested with `nginx -t`, and restored from a backup if the test fails: `nginx -t`
    can only judge what is installed, so without the restore a rejected file
    would sit in `sites-available` waiting for an unrelated reload days later.

    `/api/` is `proxy_read_timeout 300s` / `proxy_send_timeout 300s` (ADR-017):
    nothing behind it is allowed to take longer, because an AI run's own time
    budget (`ai.maxRunMs`) lives in the worker, not in an HTTP request —
    `POST /api/ai/runs` and `.../conversations/:id/messages` answer as soon as
    the job is enqueued. `/` stays at 120s; Next.js has no long-running routes.

12. **The API's module graph**, compiled once before any unit is touched
    (`app.module.integration.test.ts`). It catches the one failure that is invisible to
    everything else: a module that injects a provider it does not list compiles,
    type-checks, passes every unit test and then refuses to boot. The test needs
    Postgres and Redis, so `build.sh` leaves it out of its default set — and
    that is how issue #83 got a green build and a dead API. Here is still
    before the restart.

    It gets those two from `scripts/test-integration.sh --run` rather than from
    the deployment (issue #94): what it needs is _a_ database, not _the_
    database. Everything else about the configuration is still the real one,
    and compiling the graph no longer has Better Auth write its OAuth resource
    rows into production on every deploy.

13. **Web release** (issue #130). The web unit never serves `apps/web/.next`:
    `next build` rewrites that directory in place for minutes, and a server
    reading it meanwhile hands out pages whose stylesheets are already gone.
    The unit sets `EXOCORTEX_WEB_DIST_DIR=.next-live`, which `next.config.ts`
    reads as `distDir`, and `.next-live` is a symlink into
    `apps/web/.next-releases/<UTC timestamp>-<sha>`. This step copies the
    finished build there (without `cache/`, the 750 MB incremental cache
    `next start` never reads) under a `.partial` name and renames it when
    complete. A failed build never reaches this step, so the previous release
    keeps serving.

    The build contains symlinks with relative targets: Turbopack writes
    `.next/node_modules/<package>-<hash>` → `../../../../node_modules/.pnpm/…`
    for every package it keeps outside the server bundle (today
    `prosemirror-tables`). A release lies one directory deeper than `.next`, so
    a verbatim copy points into nothing and every server render that imports
    the package fails with `ERR_MODULE_NOT_FOUND`. That was the state of every
    release from #130 until 2026-09-25. The step therefore sets each link again
    to the target it has in `.next`, relative to its new place, and refuses the
    release if any link still dangles. The links are kept as links rather than
    copied as files: Node resolves a package's own imports from its real path,
    and only the real path inside `.pnpm` has its dependencies beside it.

14. **systemd units.** The four service units, filled in by step
    2c, are installed when they differ, followed by `daemon-reload`, which
    restarts nothing. Without it a web unit that lagged behind would quietly
    keep serving the directory the next build writes into.

    Then the container broker: the system user `exocortex-sandbox` is created
    if it does not exist, `packages/sandbox/dist/*.js` is installed as root
    into `/usr/local/lib/exocortex-sandbox`, the socket and service units are
    installed, both are enabled, and the broker restarts only when its code or
    a unit changed. It comes before the restart on purpose: the worker that
    restarts next can no longer reach Docker, so the broker has to be
    listening already. The image the assistant's Python runs in (issue #209,
    ADR-144) is pulled here when it is missing, by the digest in the broker's
    policy, because the broker itself never pulls; a failed pull is a warning.

    Then the Claude Code guard (issues #422, #419, see "The Claude Code
    guard" below). Each version is a directory of its own as root,
    `/usr/local/lib/exocortex-claude-guard/releases/<hash of its names and contents>`,
    written as `.partial` and renamed when complete. That copy is asked about
    one command it must refuse and one it must let through; only then does
    `current` point at it, switched with one rename like the web release, so
    no session ever runs a half-copied or untested guard, and a guard that
    fails the test leaves the previous one in use. Then
    `deploy/claude-guard/managed-settings.json` is installed as
    `/etc/claude-code/managed-settings.json`, naming `current/guard.mjs`. The
    previous release stays for a switch back by hand; older ones go when `current`
    moves to a new release. The step
    checks that the directories and every file are `root:root` with mode 755
    or 644, that `current` is root's link to this release, that
    `/usr/bin/node` and every directory above them is root's and closed to
    group and others, and that the guard in use is exactly this commit's.

    Then the push hook (issue #422, see "The push hook" below):
    `deploy/git-hooks/pre-push` is installed as root into
    `/usr/local/lib/exocortex-git-hooks/`. A new copy is written beside the
    old one as `pre-push.next`, asked about a push it must refuse (deleting
    master) and one it must let through (a new branch), and only then renamed
    over the old one. An unset `core.hooksPath` of this clone is set to the
    directory, and the setting is read back; any other value has already
    stopped the deploy in step 7. The step checks that the directory and the
    hook are `root:root` with mode 755, that the directory holds nothing but
    the hook, and that the hook in use is exactly this commit's.

15. **Restart**, API first (everything talks to it), web last (it is what people
    have open):

    ```text
    exocortex-api → exocortex-collaboration → exocortex-worker → exocortex-web
    ```

    `SIGTERM` is a graceful shutdown everywhere (in-flight jobs finish, pending
    document stores are flushed) and every process reconnects, so the order is
    about shrinking the window in which a request meets a stale peer, not about
    correctness.

    Never `pkill -f`: a pattern like `node dist/main.js` matches the live
    services. Use `systemctl`, or an exact PID.

    Right before `exocortex-web` restarts, `.next-live` is pointed at the new
    release with one `rename(2)` (`ln -sfn` alone unlinks first and leaves an
    instant without the link). The unit then has to answer `/anmelden` on port
    3210 within thirty seconds, and `/arbeitsbereich` must not answer 5xx:
    `/anmelden` only proves the process is up, while `/arbeitsbereich` renders
    the application shell on the server (without a session it redirects). If
    either fails, the link goes back to the previous release and the unit is
    restarted on it before the script fails.
    Switching back by hand is the same two lines against an older directory
    under `.next-releases/`, followed by `sudo systemctl restart exocortex-web`.

16. **Readiness**, `/health/ready` with up to fifteen tries two seconds apart,
    then `systemctl is-active` for all four and for `exocortex-sandbox`, and
    for all four that the running unit has `ProtectSystem=strict`, no
    `ReadWritePaths` (ADR-082) and `NoNewPrivileges`.
17. **The marker.** `.last-deployed-sha` is written last and only on full
    success, so a rollout that fell over halfway leaves nothing behind claiming
    it worked, and the next run does everything again rather than believing this
    one.
18. **Old web releases.** The three newest stay, so there is always one to
    switch back to, and the one being served is never removed whatever its age.
    Leftover `.partial` copies from an interrupted deploy go too.

    The API, the collaboration server and the worker are not staged this way:
    they load nearly all of their modules at start, so `tsc` rewriting `dist/`
    during the build mostly passes a process that already has them in memory.
    The exception is a module imported lazily, such as the OpenTelemetry SDK
    in `otel.ts`, which could meet a newer file; no deploy has shown that.

### Expected right after a deploy

The deploy refuses while a run is alive (see above), so the worker restart
no longer cuts a working run off. An `ai_run_abandoned` right after a deploy is
one of two things: a run that had already lost its worker, which the reaper
would have closed anyway, or one that started in the few seconds between the
last check and the worker restart. Neither is a deploy failure, but the second
one cost somebody an answer, so look at which it was:
`SELECT id, status, "createdAt", "heartbeatAt", "errorCode" FROM ai_run WHERE "errorCode" = 'ai_run_abandoned' ORDER BY "createdAt" DESC LIMIT 5;`.

### Memory limits

Every heavy step of `build.sh` runs in a systemd scope of its own with a hard
memory limit (`scripts/memory-scope.sh`, issue #325): each package's build,
oxlint, ESLint, the typecheck, the gate tests and the test suites. The scope
is a cgroup, so reaching the limit ends the largest process inside it and
nothing else: no live unit, no other session. `MemorySwapMax=0`, because a
step pushed into swap thrashes the whole host instead of failing, and
`OOMPolicy=continue`, so the script inside the scope survives to say what
happened.

| Variable                         | Default | Applies to                                             | Measured peak                                                           |
| -------------------------------- | ------- | ------------------------------------------------------ | ----------------------------------------------------------------------- |
| `EXOCORTEX_TYPECHECK_MEMORY_MAX` | `4G`    | `pnpm typecheck` (by hand too: `scripts/typecheck.sh`) | 2.6 GB uncached, each tsc admitted by its measured peak (2026-11-28)    |
| `EXOCORTEX_BUILD_MEMORY_MAX`     | `5G`    | builds, linters, gate tests, test suites               | cold `next build` 2.8 GB, gate tests 2.7 GB, oxlint 2.6 GB (2026-12-17) |

oxlint's figure is with `GOMEMLIMIT=2GiB`, which `build.sh` and the gate test
give its type checker (a Go program) and which only makes its garbage collector
work harder near that mark. Without it the same run took 3.5 to 4.0 GB, close
enough to the 5 GB that the gate test linting the whole repository died there.

Both take a size systemd understands (`6G`, `3500M`) or `off`, in front of the
command: `EXOCORTEX_TYPECHECK_MEMORY_MAX=6G bash scripts/deploy.sh`. The limits
cover the steps, not the scripts: `pnpm install`, the gates and everything
`deploy.sh` does after the build (sudo, systemctl, migrations) run as before.
Where `systemd-run --user` cannot open a scope (the CI runner, a container) the
steps run without a limit; step 1 says which applies.

Why the typecheck has its own, tighter limit: a namespace the German catalogue
lacks makes tsc explain every `t()` against the whole catalogue, and on
2026-11-27 that took the web typecheck past 5 GB and held the deployment host for most
of an hour. `check-i18n-keys.mjs` now catches the literal cases in seconds
before anything type-checks; the limit is for what it cannot see. Turbo runs
the typecheck at a concurrency of four, and every tsc goes through
`scripts/tsc-in-budget.mjs`: TypeScript 7 already checks one project on four
threads, `apps/api` alone peaks at 1.9 GB, `apps/web` at 1.7 GB, mcp-tools at
1.1 GB, and whether turbo put them side by side decided whether the same tree
passed 4G or was killed at it (2026-12-01). Now each project reserves the
largest of its last twenty measured peaks before it starts and waits while
that would not fit; the measurements stay in
`node_modules/.cache/exocortex/typecheck-peaks.json`. Uncached that is 20 to
37 seconds at a peak of 2.6 GB, against 16 seconds and a peak that depended on
luck. A run killed anyway has its peak recorded, so the retry plans with it.

A step ended at its limit exits 137 and prints which step, which limit and
which variable, and the most common cause.

### When a build is killed rather than failing

If the lines above it name a memory limit, it was that step's own scope (see
"Memory limits"): nothing else was touched, and the usual cause is a missing
catalogue key or a stale `dist/` of `@exocortex/i18n`. Otherwise it is the
host's OOM killer, not a bug in the code. Check `dmesg | tail`, free memory,
and do not retry in a loop.

### What the CI adds

For a long time there was none, and the reasoning held: one person, always on
`master`, and checks that belong where the deployment happens. What it missed is
that the deployment host is not a neutral witness. It has a warm `node_modules`, a
`.build-marker` from the last build, a root `.env`, generated Prisma output and
four units running the previous commit. A commit that builds here is not yet a
commit that builds.

`.github/workflows/build.yml` is that second opinion and nothing more. It
installs Node and pnpm and runs `bash scripts/build.sh` — the same script, the
same gates, the same order, on a checkout that has never seen this repository.
The workflow file itself contains no checks, on purpose: a rule that lives in
the workflow instead of the script is a rule the deploy does not know about.

Its settings are two variables on that step. `EXOCORTEX_TEST_CPUS=all`: the
runner serves nothing else, so the tests may use every core there, while the
same script on the deployment host keeps them to half (issue #313). It is a budget
handed to `scripts/run-tests.mjs`, not a rule; how the budget is spent is
decided there. `EXOCORTEX_SECURITY_LAB=1` switches on the last soft check of
`build.sh`, the security lab's static checks and PR suite (ADR-133), which the
runner can afford and the deployment host only on request. The static checks pull
Semgrep from Docker Hub; a rate limit there (429) is answered with
`gh run rerun <id> --failed`.

It needs no secrets and touches nothing here. Its databases are throwaway
containers: the migration gate's, and the integration tests' own Postgres and
Redis, which it runs because the workflow calls `build.sh --full-tests`
(issue #94). The same flag runs the styleguide gate (issue #127): it builds the
Playwright image (`deploy/playwright-image`, Microsoft's pinned by digest plus
the package fixes the image scan asks for) and serves the fresh web build on the runner itself, so a
change that moves a canonical example, breaks a keyboard path or drops a
contrast below AA fails here, before anything is deployed. It adds about two
minutes, most of it the screenshots, plus the image build. When a run fails, its
one step after the build uploads `e2e/test-results` as the artifact
`styleguide-test-results` (expected, actual and diff per screenshot):
`gh run download <run-id> -n styleguide-test-results`. That step checks nothing;
it only keeps the evidence a reviewer needs once the runner is gone.

What it deliberately does not do: the Playwright
suite against a deployment, and anything resembling a deployment. `scripts/deploy.sh` on this machine
stays the only thing that puts code in front of a user, and it runs `build.sh`
again rather than trusting a green tick from somewhere else.

A run takes around a quarter of an hour, and a private repository pays for its
minutes, so the workflow cancels an older run on the same ref when a new push
lands.

A second workflow, `.github/workflows/dependency-audit.yml`, runs only the
dependency advisory gate (`node scripts/check-dependency-audit.mjs --all`),
daily at 05:17 UTC and by hand (`gh workflow run dependency-audit`). It installs
nothing and checks no rule `build.sh` does not; it exists because an untouched
commit never asks the advisory database again. A red run arrives as GitHub's
failed-workflow notice. GitHub pauses scheduled workflows in a repository
without activity for sixty days; a push re-enables them.

### What is checked here and what only in the CI

| Check                                               | `deploy.sh` here         | CI on every push |
| --------------------------------------------------- | ------------------------ | ---------------- |
| hard gates, build, lint, format, typecheck, units   | yes                      | yes              |
| integration tests (`pnpm test:integration`)         | only with `--full-tests` | yes              |
| styleguide gate (screenshots, axe, keyboard)        | only with `--full-tests` | yes              |
| security lab PR suite (`pnpm security-lab:test`)    | never                    | yes              |
| security lab static checks without images           | never                    | yes              |
| image scans (`pnpm security-lab:static`)            | never (by hand)          | no               |
| OWASP ZAP against the lab (`pnpm security-lab:zap`) | never (by hand)          | no               |
| container broker check (`lab.sh sandbox --pr`)      | never                    | yes, without TeX |
| release suite (`pnpm security-lab:release`)         | never (before a release) | no               |
| a checkout that has never seen the deployment host  | no                       | yes              |

So the CI judges things the deploy does not, and for three weeks in
September and October nobody read its verdict: master was red, the screenshot
baselines were stale, and a real visual regression would have gone through
unseen (issue #192). Two things now carry the verdict to a person:

- **`deploy.sh` shows it.** Step 1 runs `deploy/ci-status.sh`, which reads the
  newest finished (not cancelled) `build.yml` run on master. Green is one line;
  red is a warning with the lines `build.sh` marked `✗` and the run's link. It
  warns and goes on, on purpose: a switch for emergencies would become the
  habit.
- **`exocortex-ci-watch.timer` says it without a deploy.** Every half hour it
  runs `deploy/ci-status.sh --alert` as the repository's owner (gh's token). It speaks only
  on a change: once per newly red run, once when master is green again. Since
  issue #211 the message goes through eXocortex first, as an outside client
  of the general route (ADR-135 addendum): `deploy/notify-lib.sh` posts it to
  `http://127.0.0.1:3211/api/me/notify` with the `notify`-only token
  `EXOCORTEX_HOST_NOTIFY_TOKEN`, and it reaches that token's owner on their
  devices and their linked Telegram chat, as far as "Nachrichten von
  Agenten" is on there. The script then waits up to `CI_ALERT_WAIT` seconds
  (60) for `GET /api/me/notify/<id>` to report a device or the chat `sent`.
  When eXocortex does not answer, refuses, answers zero deliveries, or
  reports nothing delivered within the wait, the message goes through
  `hermes send` instead. Waiting because the watch speaks once per change and
  never repeats itself; a message eXocortex delivers late arrives twice,
  which is harmless. `CI_ALERT_VIA=hermes` in the unit skips eXocortex (the
  way back). The last
  judged run sits in `~/.local/state/exocortex/ci-watch.last`; a message
  neither path could
  deliver is retried on the next tick. `journalctl -u exocortex-ci-watch`
  shows every answer and which path took it. The unit is not installed by
  `deploy.sh`; after changing it, fill the templates in (`node scripts/render-deploy.mjs --out <directory>`),
  install the file and run `sudo systemctl daemon-reload`.

## The Claude Code guard

Issues #422 and #419. Rules in a prompt get lost after a compaction and never
reach a subagent written from memory; this one is enforced. Every Claude Code
session on the deployment host, every subagent of one and every headless `claude -p`
runs `deploy/claude-guard/guard.mjs` before a shell command (`Bash`, and
`Monitor`), before a file write (`Write`, `Edit`, `NotebookEdit`) and before a
command a skill injects (`PreSkillShellCommand`). It refuses:

- getting round the review gate and the push order: setting or exporting an
  `EXOCORTEX_REVIEW_*` variable in any form, a changed PATH, HOME, XDG
  directory, TMPDIR or NODE_OPTIONS (or an emptied environment) where
  `deploy.sh` or `review.mjs` runs, a deploy from a session whose own
  environment already carries a review variable, `--no-verify` (for commit
  also `-n`), `core.hooksPath` through `git -c`, `--config-env` or
  `git config`, `GIT_CONFIG_*`, `GIT_DIR` and friends where git pushes or
  commits, a force push or a deletion on master, a push into the GitHub
  repository from another clone, and `gh pr merge` or a `gh api` call that
  writes refs, contents or merges;
- writing, moving or deleting what the gates and the guard rest on:
  `.last-deployed-sha`, everything under `~/.local/state/exocortex/`,
  `/etc/claude-code/`, the installed guard and push hook, Claude Code's user and project
  settings, the session environment files, the shell's start-up files, the
  global git configuration, `.git/hooks` and `.git/config`, by redirection,
  the usual file commands, inline interpreter code that writes, or the file
  tools. Reading stays allowed;
- root where it touches the gate: the main session (a headless `claude -p`
  included) may use `sudo`, `su`, `doas`, `pkexec`, `runuser`, `sudoedit`,
  `machinectl shell` and `systemd-run` without `--user`, so it can do server
  work (packages, services, system files) without a prompt, also unattended;
  a privileged command is refused when one of its words, or the script it
  reads on stdin, names `/etc/claude-code`, the installed guard or push hook,
  `~/.local/state/exocortex`, `.last-deployed-sha`, `scripts/deploy.sh`,
  `scripts/review*` or an `EXOCORTEX_REVIEW_*` variable, and what it runs
  still passes every other rule. `deploy.sh` is started without sudo; it
  calls sudo itself. A subagent gets no root at all: Claude Code puts an
  `agent_id` on the hook's input inside a subagent and never in the main
  session, and the refusal tells the subagent to hand root work back.
  Docker and Podman get a check of their own, because a container with host
  rights is root by another door: the main session may start one
  (`--privileged`, `--cap-add`, `--device`, `--pid`/`--userns`/`--ipc=host`,
  `--security-opt …unconfined`, the Docker socket mounted), a subagent may
  not. No session may start a container (`run`, `create`, `compose run`)
  where an argument or a mount names one of those gate paths, read-only
  included, or that mounts writable a directory above one (`/`, `/etc`,
  `/usr`, the home directory, the repository, `scripts/`) or another
  protected path, because the container could then write it. The same
  directories read-only stay allowed, as `sudo ls /etc` does, since reading
  the repository into a container is ordinary work. For a container the
  check covers the words of the call that starts it and the sources of its
  mounts: it is a check of the command line, and like the rest of the guard
  it catches mistakes rather than drawing a boundary;
- the habits of #419: `pkill`, `killall`, `kill` with a PID found by pattern,
  `… | xargs kill`, `fuser -k`, `kill` to 0, 1 or a process group; a
  `while`/`until` loop with `sleep` that does not run under `timeout`;
  `pgrep -f` in any loop; `gh run watch` and `gh pr checks --watch` without
  `timeout`; `--commit` with a shortened hash; `tail -f` without `--pid`;
  `sleep infinity`; `rm -r` with a variable, a substitution or paths from
  `xargs`/`find -exec`, and recursive deletion of `/`, the home directory,
  `/var/www`, the repository, a system directory, a glob at the top of one,
  or a directory above a protected path; `git clean -x`.

Each refusal says, in German, why and what the allowed way is, so the agent
can carry on. Waiting goes through `scripts/wait-for.sh` (`pid`, `file`,
`log`, `port`, 600 seconds unless `--timeout` says otherwise, exit 124 when
the time runs out), `tail --pid=<pid> -f /dev/null`, `wait <pid>`, a `for`
loop with a fixed count, or a loop under `timeout 600 bash -c '…'`. A command
the `Monitor` tool runs may wait, because the monitor ends it.

Why an agent cannot switch it off: it is named in Claude Code's managed
settings, the highest settings level, which no user, project, local or
`--settings` value overrides; hooks from every level merge, and
`disableAllHooks` outside the managed settings cannot turn a managed hook
off. Both the settings and the guard are root's and outside the repository,
the guard refuses writes to them, also through a root command that names
them, and the managed settings
leave `allowManagedHooksOnly` unset, so the memory hooks in
`~/.claude/settings.json` keep running beside it. Settings changes reach
running sessions when the file changes.

When it fails: a refusal of the guard's own (a command it cannot read, an
internal error) refuses that one command and says so. A guard that cannot
start or answers after 30 seconds blocks every call it covers
(`onFailure: "block"`) with a visible hook error, so nothing passes silently;
step 14 never installs a copy that does not answer its two test commands.
Should it ever block everything, it is fixed from an ordinary terminal
outside Claude Code: remove or correct `/etc/claude-code/managed-settings.json`
with sudo.

What it is not: a sandbox or a security boundary. It guards against
mistakes and drift, not against an agent set on getting round it: the main
session may use sudo and containers with host rights by decision, and a
root command or container that does not name the gate can still change it. It reads command lines and file paths; what a
program does once it runs is not visible to it, and a shell command cannot be
parsed completely. It closes the known ways round the gates and the known bad
habits, and the review gate, the push hook and the units' own hardening stay
in place behind it. A refusal of ordinary work is a fault in the guard:
report it on #422 rather than working round it. `scripts/claude-guard.test.ts`
(in `pnpm test:gates`) holds the table of commands it must let through and
must refuse, and the self-test of `scripts/wait-for.sh`.

Changing it: edit `deploy/claude-guard/` and its test, then a reviewed
deploy installs it. Nothing in the repository is read at run time.

## The push hook

Issue #422: first live, then pushed, for every commit. Git runs
`/usr/local/lib/exocortex-git-hooks/pre-push` before every push from this
clone, whichever program pushes, because `core.hooksPath` names that
directory. A push that updates `master` goes through only when the commit it
puts there is the live one (`.last-deployed-sha`) or an ancestor of it; a
push that deletes `master` is refused. A refused push sends nothing, not even
the other refs it named. Every other branch and every tag goes through
unchecked, so work in progress can still be shared on a branch of its own.
Without a marker, or with one that names no commit of this repository, the
hook refuses: no live commit, nothing onto master. A linked worktree reads
the marker of the main working tree.

The order therefore is: commit, `bash scripts/deploy.sh`, and the push once
it has reported `<sha> is live`. A refusal says so in German and names that
way.

It is installed and checked by step 14 as root, outside the repository, for
the reason the guard is: the hook that decides a push is the reviewed copy of
a live commit, not a file in the working tree. The setting is this clone's
own (`.git/config`); step 7 stops a deploy when it names anything else, in any
scope, and the guard refuses agents every way of changing the setting or the
installed hook. Should the setting ever be wrong, a person removes it by hand
(`git config --show-origin --get-all core.hooksPath` says where), and the
next deploy sets it again. The CI never pushes and never runs the hook.

Changing it: edit `deploy/git-hooks/pre-push` and
`scripts/pre-push-hook.test.ts` (in `pnpm test:gates`: real pushes into a
throwaway remote through the hook, and step 7's reading of the setting), then
a reviewed deploy installs it.
