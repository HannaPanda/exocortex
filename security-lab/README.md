# The security lab

An isolated copy of eXocortex with synthetic data, the negative security
tests that run against it, and the static checks beside it (issue #181,
ADR-133): the lab, the fast PR suite (HTTP and browser cases, a controlled
name server and target for #178, foreign text against the built-in AI), the
container broker checked on the host (#180), Semgrep and Trivy, OWASP ZAP,
and the release suite that runs all of it for one commit.

The lab is for testing eXocortex, not a deployment: it never reads the
repository's `.env`, never touches a production container, volume or
network, and has no route to the host or the internet.

## Commands

```bash
pnpm security-lab:up      # generate .env.lab, start, migrate, seed
pnpm security-lab:test    # re-seed, host checks, suite, report
pnpm security-lab:down    # remove containers, networks, .env.lab, temp files
pnpm security-lab:reset   # down, then up
pnpm security-lab:static  # Semgrep and Trivy, no lab needed (see below)
pnpm security-lab:zap     # OWASP ZAP against the running lab, passive (see below)
pnpm security-lab:sandbox # #180: the container broker as built, on the host, lab down
pnpm security-lab:release # the release suite: everything, one report (see below)
bash security-lab/scripts/lab.sh status   # what of the lab exists right now
pnpm security-lab:test -- --project=browser   # arguments go to Playwright
```

`up` needs Docker and the artefacts of a build (`dist/` of every package):
run `bash scripts/build.sh` first on a fresh checkout. It builds the web app
for the lab's origin itself, into `apps/web/.next-lab`, whenever the source
moved since the last time (see "The lab's web build"). The reports land in
`security-lab/reports/` (gitignored) and stay after `down`:

| File                    | What                                                     |
| ----------------------- | -------------------------------------------------------- |
| `summary.md`            | for a person: every class, every case, skip reasons      |
| `report.json`           | machine-readable: totals, classes, cases, coverage map   |
| `suite.junit.xml`       | the suite (Playwright), JUnit                            |
| `host-checks.junit.xml` | the host checks, JUnit                                   |
| `suite.json`            | Playwright's own JSON report                             |
| `host-checks.json`      | the host checks' results, counts and verdicts, no values |
| `zap/`                  | the last ZAP run (see "OWASP ZAP"), kept across `test`   |
| `sandbox/`              | the last broker check (#180), carried into `summary.md`  |
| `static/`               | the last static run (see "The static checks")            |
| `release/`              | the last release suite's report (see below)              |

`bash scripts/build.sh --security-lab` (or `EXOCORTEX_SECURITY_LAB=1`) runs
`static --pr`, `sandbox --pr`, `up`, `test` and `down` as the last step of
the build: the PR suite. The CI does that on every push; `scripts/deploy.sh`
never does. `pnpm security-lab:release` is the release suite (see "The PR
suite and the release suite").

Switches for `up`:

- `SECURITY_LAB_DOOR=1` also starts the door, which publishes the gateway on
  `127.0.0.1:39080` for a look with curl. Off by default and never in CI. A
  browser on the host cannot sign in through it: the lab's origin is
  `http://localhost:8080` (see below), and the browser cases run inside the
  lab for that reason.
- `EXOCORTEX_LAB_MEMORY_MAX=3G` is the budget the containers' limits must fit
  (`scripts/memory-scope.sh lab`).
- `SECURITY_LAB_ALLOW_LOW_MEMORY=1` starts although less than 3.5 GB is free.

## How it is built, and why containers

The application runs as **containers with the repository mounted read-only**,
not as processes on the host. The decision is in ADR-133; the short version:

- **Isolation can be proven, not just configured.** A process on the host
  reaches everything the host reaches: the deployment's Postgres on
  127.0.0.1, its Redis, its MinIO, the internet. Its isolation would rest on
  every URL in its configuration being right. A container on an
  `internal: true` network whose bridge has no host address
  (`com.docker.network.bridge.inhibit_ipv4`) has nothing to reach, whatever
  its configuration says, and the suite checks that from inside.
- **The deployment's `.env` is not even there.** The repository is mounted in
  parts (`package.json`, `pnpm-workspace.yaml`, `node_modules`, `apps`,
  `packages`, two tsconfig files), never its root, so `.env` does not exist in
  a container. `@exocortex/config` finds nothing to load, and every value
  comes from the generated `.env.lab`.
- **The same topology as production.** API, web, collaboration and worker
  share the gateway's network namespace, so they talk to each other on
  127.0.0.1 exactly as the four units do, and nginx in front of them has the
  deployment's routing (`gateway/nginx.conf`). The suite runs in that
  namespace too, which is why the lab's origin is `http://localhost:8080`:
  the MCP authorization server refuses a plain-HTTP resource URL unless it is
  a loopback one.
- **No new image for the code.** It runs in the Playwright image the
  styleguide gate uses too (Ubuntu noble, the host's glibc, Node 24):
  Microsoft's, pinned by digest, plus the fixes the image scan asks for
  (`deploy/playwright-image`, built by `scripts/playwright-image.sh` when it
  is missing or its recipe changed). Native modules built on the host load
  unchanged.

| Service                       | Image                           | Limit   | What                                                  |
| ----------------------------- | ------------------------------- | ------- | ----------------------------------------------------- |
| `postgres`                    | `pgvector/pgvector:pg17`        | 288 MiB | the lab's database, tmpfs                             |
| `redis`                       | `redis:8-alpine`                | 48 MiB  | queues and buses, tmpfs, password                     |
| `minio`, `minio-init`         | `pgsty/silo` (as in production) | 128 MiB | object storage, tmpfs, one bucket                     |
| `target`                      | Playwright image                | 48 MiB  | the controlled name server and target (#178)          |
| `gateway`                     | `nginx:1.29-alpine`             | 32 MiB  | the one origin, owns the network namespace            |
| `migrate`                     | Playwright image                | 512 MiB | `prisma migrate deploy`, the model registry           |
| `api`                         | Playwright image                | 512 MiB | `apps/api/dist`                                       |
| `collaboration`               | Playwright image                | 256 MiB | `apps/collaboration/dist`                             |
| `worker`                      | Playwright image                | 384 MiB | `apps/worker/dist`, AI provider `mock`                |
| `web`                         | Playwright image                | 320 MiB | `apps/web/.next-lab`, the lab's own build             |
| `runner` (profile `tools`)    | Playwright image                | 1 GiB   | the suite and its Chromium, per run, then removed     |
| `zap` (profile `zap`)         | `zaproxy/zaproxy` (pinned)      | 768 MiB | ZAP, per run, never beside the runner                 |
| `door` (profile `door`)       | `nginx:1.29-alpine`             | 32 MiB  | optional, `127.0.0.1:39080` → gateway                 |
| `semgrep` (profile `static`)  | `semgrep/semgrep` (pinned)      | 2 GiB   | static checks, no network, one run at a time          |
| `trivy-db` (profile `static`) | `aquasecurity/trivy` (pinned)   | 512 MiB | downloads the vulnerability database, `fetch` network |
| `trivy` (profile `static`)    | `aquasecurity/trivy` (pinned)   | 2 GiB   | dependencies, configuration, images, no network       |

Every container is unprivileged where the image allows it (`cap_drop: ALL`,
`no-new-privileges`, read-only root, tmpfs for scratch), has a memory limit
and no swap, and no volume: the limits add up to 3 GiB at most while running, the runner
and ZAP counted once as the larger of the two, because lab.sh never starts
them together (`scripts/compose-budget.mjs` refuses more,
`src/compose-budget.test.ts` too). The model is the offline mock provider; mail goes to a port nobody
listens on; LaTeX builds fail, because the lab holds no Docker socket (the
broker is checked on the host instead, see "The container broker").

Licences of the images, none of which enters `apps/` or `packages/`:
PostgreSQL licence and pgvector (PostgreSQL licence), Redis 8 (RSALv2, SSPLv1
or AGPLv3, at the user's choice), SILO (AGPLv3, like the MinIO it forks), nginx
(BSD-2-Clause), Playwright's image (Apache-2.0, with Ubuntu's packages), ZAP
(Apache-2.0).
They run as separate programs in containers, as `docker-compose.yml` already
runs them for development.

## The synthetic cast

Fixed in `src/lab-constants.mjs`, the same on every run; only the passwords
are new, generated into `.env.lab`:

| Account   | Global role | Alpha            | Beta  | For                                            |
| --------- | ----------- | ---------------- | ----- | ---------------------------------------------- |
| `admin`   | ADMIN       |                  |       | switching an account off; reaching for others' |
| `ownerA`  |             | OWNER            |       | owns the content and the five tokens           |
| `memberA` |             | MEMBER           |       | the same workspace, but not the same person    |
| `leaverA` |             | MEMBER, removed  |       | the membership the suite withdraws             |
| `victimA` |             | MEMBER, disabled |       | the account the suite switches off             |
| `guest`   |             |                  |       | one shared branch of Alpha, nothing else       |
| `ownerB`  |             |                  | OWNER | the other tenant                               |

Accounts, workspaces and memberships are written by `seed/db-seed.mjs`
(the only part without an HTTP route), before every test run, which also
restores what the previous run withdrew. Everything else is made over HTTP
by `suite/global-setup.ts`, as the person it belongs to: Alpha's pages (a
shared branch, a private sibling, a page with a public link), a database
with a row, a comment, three files (text, SVG, public SVG), a chat with a
run, a data export, a personal AI connection, the guest's page grant, and
ownerA's tokens: `read`, `propose`, `write`, `write` confined to the shared
branch, and one for MCP over HTTP. They live in the runner's tmpfs and are
gone with it.

## What the suite checks

Classes, not attack paths (CLAUDE.md, rule 17). `src/coverage.mjs` maps each
class to its spec and to the tests that already cover it at service level;
the report prints both. The lab does not repeat the integration tests, it
adds the whole path: nginx, the guards, the token scopes, the sockets.

| Class                                                        | Where                                                | Stage |
| ------------------------------------------------------------ | ---------------------------------------------------- | ----- |
| Lab isolation: network, configuration, mounts, memory        | `suite/isolation.spec.ts`, `scripts/host-checks.mjs` | 1     |
| Cross-tenant access and IDOR                                 | `suite/tenant.spec.ts`                               | 1     |
| Token scopes, propose mode, page confinement, MCP over HTTP  | `suite/scopes.spec.ts`                               | 1     |
| Withdrawing shares, links, tokens and sessions               | `suite/revocation.spec.ts`                           | 1     |
| Open Socket.IO and Hocuspocus connections after a withdrawal | `suite/realtime.spec.ts`                             | 1     |
| #177 SVG inert under the application origin                  | `suite/regressions.spec.ts`, `svg.browser.spec.ts`   | 1, 3a |
| Stored content stays content in the browser (XSS)            | `suite/xss.browser.spec.ts`                          | 3a    |
| A session cookie writes only for the own origin (CSRF)       | `suite/csrf.spec.ts`, `csrf.browser.spec.ts`         | 3a    |
| An open tab after signing out and after a withdrawn grant    | `suite/session.browser.spec.ts`                      | 3a    |
| #179 no file of an archived page through a public link       | `suite/regressions.spec.ts`                          | 1     |
| #178 the address check across a DNS change and a redirect    | `suite/ssrf.spec.ts`, the lab's own target           | 3b    |
| #180 the LaTeX container unprivileged, read-only, offline    | `scripts/sandbox-check.mjs`, on the host             | 3b    |
| Foreign text makes the built-in AI change nothing            | `suite/injection.spec.ts`, the mock as a model       | 3b    |
| #211 a linked Telegram chat widens nothing                   | `suite/telegram.spec.ts`, the Bot API stand-in       | 3b    |

The isolation proof has two halves. From inside, the suite tries the
deployment's containers by their addresses and every address of the host on
the deployment's ports and SSH, a public name and two public addresses; none
may answer, and the lab's own database must, or the probe proves nothing.
From outside, `scripts/host-checks.mjs` compares every value of `.env.lab`
and of every container's environment with the production `.env` by SHA-256
digest (counts only; no value, digest or key of the production file is ever
printed), and inspects every container: networks (the lab network and the
target's `ssrf` network, both internal and without a host address), published
ports, mounts, the absence of `.env` inside, memory limits.

## The lab's web build (stage 3a)

The deployment's build in `apps/web/.next` carries the deployment's public
addresses in its bundle (`next.config.ts`, `env`): a browser in the lab would
open its realtime socket towards production. So `scripts/build-web.mjs`, which
`up` calls before any container starts, builds the web app for
`http://localhost:8080` into `apps/web/.next-lab`:

- a sibling of `.next` at the same depth, never `.next`, `.next-live` or
  `.next-releases`, which `scripts/deploy.sh` copies and the web unit serves;
- with an environment built from nothing but the lab's constants, and with the
  marker that keeps `next build` from loading `apps/web/.env` (the
  repository's `.env` through a symlink). `scripts/host-checks.mjs` proves it
  on every run: no value of the production `.env` occurs in the build, looked
  for by content, the literals of the source left out;
- only when the commit, the uncommitted changes under `apps/web` and
  `packages`, or the build's environment moved (`.next-lab/LAB_BUILD`);
  `node security-lab/scripts/build-web.mjs --force` rebuilds anyway;
- in the `build` memory budget, about 30 seconds and 2.5 GB at its peak, and
  `next-env.d.ts` and `tsconfig.json`, which `next build` rewrites for the
  directory it builds into, are put back byte for byte.

The directory is a build artefact like `.next`: `down` leaves it, and every
gate and linter skips it.

## The browser cases (stage 3a)

`suite/*.browser.spec.ts` are the Playwright project `browser`, Chromium from
the runner's own image, in the same namespace as the HTTP cases (project
`http`). Neither project depends on the other. They answer what only a browser
can decide:

- **XSS** (`xss.browser.spec.ts`): a title, a page's text, a Markdown import,
  a comment and a page behind a public link, each written with the textbook
  ways for markup to run, then opened as the person who reads them. Red when a
  dialog opens or a payload's flag is set in any frame, or when the rendered
  surface holds a script, a frame, a handler attribute or a `javascript:`
  address. A control case proves the watch sees markup that runs.
- **CSRF** (`csrf.browser.spec.ts`, and `csrf.spec.ts` for the HTTP half): a
  page of another site and a page of another origin on the same site post
  forms and fetches to the lab with the reader's session. The first carries no
  cookie (`SameSite=Lax`), the second does, and the API refuses it by origin.
  Neither may read an answer. The application's own page still writes.
- **Sessions** (`session.browser.spec.ts`): signing out in one tab ends the
  session in the other one, its open editing connection included; a page
  grant withdrawn while the guest reads the page closes it there (ADR-029).
- **#177** (`svg.browser.spec.ts`): an SVG with a script, opened from a public
  link, renders with scripts off in an opaque origin; from the download route
  it is a download.

A page of "another origin" is never a server: `page.route` answers its
address from inside the browser, so every real request goes to the lab. No
trace, video or screenshot is kept, because they would carry the synthetic
sessions into the report directory. #179 stays an HTTP case in
`regressions.spec.ts`, where it was since stage 1: a browser adds nothing to a
refused download.

## OWASP ZAP (stage 3a)

`pnpm security-lab:zap` runs ZAP (`ghcr.io/zaproxy/zaproxy:2.17.1`, pinned by
digest, Apache-2.0) against a lab that is up, as a container in the gateway's
network namespace: its one target is the lab's origin, and it has no route
anywhere else. Never in the PR suite and never beside the runner.

1. `scripts/zap-prepare.mjs` runs in the runner: it signs ownerA in for a
   session of its own, makes a page with a public link to start from, and
   fetches the API's OpenAPI document, declaring the path parameters it uses
   without declaring them, which ZAP's importer would refuse the whole
   document over (the count is in the report).
2. `scripts/zap-plan.mjs` writes the plan (`src/zap.mjs`, ZAP's Automation
   Framework, as JSON): the session as a replacer rule that names the
   environment variable, never its value; the seed addresses; the OpenAPI
   import; the spider without form posts and away from sign-out; the passive
   rules; the reports. `--active` adds the active scanner, and only together
   with `SECURITY_LAB_ZAP_ACTIVE=1`: it attacks the lab, and the lab is
   disposable, but it takes far longer and is asked for twice on purpose. It
   is capped at ten minutes (about eleven in all): in the 768 MiB the budget
   leaves ZAP, an uncapped scan was ended by the limit after a quarter of an
   hour.
3. ZAP runs `-silent` (no update check, no telemetry) with its home under
   `.lab/zap/home` on disk, deleted afterwards, a heap of 352 MiB and the
   rest of the JVM bounded (`JAVA_TOOL_OPTIONS` in compose.yml).
4. `scripts/zap-report.mjs` decides: medium and high are red unless
   `zap/exceptions.json` names the rule (and optionally an address pattern)
   with a reason, the day it was added and an expiry at most 90 days later,
   like `trivy/exceptions.json`. An expired entry is red again, an entry that
   matches nothing is listed as removable.

Reports in `security-lab/reports/zap/`: `zap-summary.md` and `zap-summary.json`
(the verdict, counts by risk and status, every alert with its address; the
shape the release suite gathers), ZAP's own `zap.json` and
`zap.md`, `run.json` (mode, image, exit status, duration) and `prepare.json`.
`summarize.mjs` carries the verdict into `summary.md` and `report.json`.
About a minute passive on the deployment host, ZAP itself under 600 MiB.

## The static checks (stage 2)

`pnpm security-lab:static` runs Semgrep and Trivy as containers of the
compose profile `static`, one after another and never beside the lab (it
refuses while the lab is up, and while `build.sh` or `deploy.sh` runs). It
needs no `up`. The reports land in `security-lab/reports/static/`:

| File                            | What                                                         |
| ------------------------------- | ------------------------------------------------------------ |
| `static.md`                     | for a person: the verdict, every red finding, the durations  |
| `static.json`                   | machine-readable: the verdict, findings, counts, the DB date |
| `semgrep.json`, `.sarif`        | Semgrep's own reports                                        |
| `trivy-*.json`, `trivy-*.sarif` | Trivy's own reports, one per scan                            |
| `run.json`                      | mode, pinned tools, database date, durations, images scanned |

`summarize.mjs` carries the static verdict into `summary.md` and
`report.json` of the next lab run.

| Mode               | What runs                                                         | Where                         |
| ------------------ | ----------------------------------------------------------------- | ----------------------------- |
| `static --pr`      | Semgrep (project and public rules), Trivy dependencies and config | `build.sh --security-lab`, CI |
| `static`           | the same, plus every image of the list that is on this machine    | by hand                       |
| `static --release` | the same, and an image that is not on the machine is red          | before a release              |

**Semgrep** (`semgrep/semgrep:1.189.0-nonroot`, pinned by digest, no network)
reads `apps/`, `packages/`, `scripts/` and `security-lab/`, mounted read-only
and in parts, tests and fixtures excluded, with two rule sets:

- `semgrep/rules/exocortex.yml`: thirteen rules for eXocortex's own invariants
  (Prisma only in `packages/database`, `@exocortex/database` only in the
  server processes, no interpolated raw SQL, every `Prisma.raw` fragment from
  a closed list, no request address fetched past the address check, every
  computed server-side fetch accounted for, no markup into the DOM without a
  sanitizer, no credential in a log call, every `@Public()` route and every
  route past the guards named, controllers only in the API, the Docker socket
  only in `packages/sandbox`, no pattern built at run time outside the
  linear-time helper in `packages/contracts/src/linear-pattern.ts`).
  `src/coverage.mjs` (`STATIC_COVERAGE`) says
  which gate or test each one complements. Each rule has fixtures in
  `semgrep/tests/` (`*.fixture`, so tsc and the linters leave the deliberately
  wrong code alone); `semgrep --test` runs them before every scan, and a rule
  that no longer fires as annotated is red.
- `semgrep/public/`: the security rules for JavaScript and TypeScript from
  `opengrep-rules` at a pinned commit (`public/PIN`), the rule set the
  registry's `p/typescript`, `p/nodejs` and `p/owasp-top-ten` draw on. Never
  fetched while a scan runs. `bash security-lab/semgrep/update-public-rules.sh`
  shows the diff to a newer commit and writes it only with `--write`.
  Semgrep's own registry rules cannot be used here: their licence forbids
  redistribution, and this repository is public.

ERROR and WARNING are red, INFO is counted. A finding that is not a defect
goes into `semgrep/baseline.json`: rule, file, optionally the text of the
line, the reason and the day it was reviewed. An entry without a reason is
refused. An entry that matches nothing any more is reported as removable.

**Trivy** (`ghcr.io/aquasecurity/trivy:0.77.0`, pinned by digest) scans
without a network. Only `trivy-db` has one (the `fetch` network, nothing else
on it): it downloads the vulnerability database into
`~/.cache/exocortex-security-lab/trivy` before the scans, and the report
names the database's date. If the download fails, a cached database is used
and the report says how old it is. What it scans:

- dependencies: `pnpm-lock.yaml` and `deploy/stealth-fetch/requirements.txt`.
  Vulnerabilities in the pnpm lockfile are printed but decided by the
  dependency advisory gate in `build.sh` (`scripts/check-dependency-audit.mjs`),
  which knows production from development scope: one gate per question.
  Trivy adds what that gate does not see, the Python requirements.
- configuration: the Dockerfiles under `deploy/` with Trivy's built-in checks;
  the compose files (`docker-compose.yml`, `docker-compose.test.yml`, the
  Firefox harness's, `security-lab/compose.yml`) and the systemd units under
  `deploy/systemd` with the custom checks in `trivy/checks/` (seven for
  compose, six for units). Trivy cannot parse a unit file, so
  `scripts/static-prepare.mjs` turns each one into JSON first
  (`src/systemd-units.mjs`). Every custom check has to fire on its fixture in
  `trivy/tests/`, or the run is red.
- images (not with `--pr`): `exocortex-stealth-fetch:local`,
  `exocortex-render:latest`, `pandoc/extra:latest` and the lab's Playwright
  image (`exocortex-playwright`), each saved to an archive and scanned from it, so the scanner never
  holds the Docker socket. `SECURITY_LAB_IMAGES="a b"` scans others.

HIGH and CRITICAL are decided, everything below is counted. A vulnerability
with a fixed version, and every misconfiguration, is red unless
`trivy/exceptions.json` names it; a vulnerability without a fix is red unless
an exception names it or a class exception (`"class": "unfixed"`, optionally
one package type) covers its target. Every exception says why, when it was
added and when it expires, at most 90 days later, like
`.dependency-audit.json`; an expired one is red again.

Licences: Semgrep CE is LGPL-2.1, Trivy Apache-2.0, the vendored rules
LGPL-2.1 with the Commons Clause (`semgrep/public/LICENSE`). All three are
programs or data for programs that run in containers; none of them enters
`apps/` or `packages/`, which is what rule 14 of `CLAUDE.md` is about.

Memory: Semgrep and Trivy are limited to 2 GiB each, `trivy-db` to 512 MiB,
and they run one at a time (`src/compose-budget.mjs` counts them as a peak
of their own). Durations on the deployment host: Semgrep about two and a half
minutes, Trivy's dependency and configuration scans a few seconds, the four
images about a minute and a half.

## The controlled target (#178, stage 3b)

`target/main.mjs` is one Node program without dependencies, in the image the
application runs in, and the container `target`. It is three things:

- a **name server** for `ssrf.lab.test` on port 53. Names below it say what
  they answer: `<label>.public.ssrf.lab.test` the target's public address,
  `<label>.private…` its private one, `<label>.loopback…` 127.0.0.1, and
  `<label>.rebind…` the public address for the first question and the
  private one for every question after it. TTL 0, no AAAA record. Every
  other name is refused, so the lab still resolves nothing public. The
  gateway (and with it the application's namespace and the runner) asks it
  through Docker's own resolver (`dns:` in `compose.yml`), which answers the
  lab's service names first.
- a **web server** on port 80 that answers every request and records it with
  the address it arrived on; `/redirect/<path>` redirects to the private
  address instead.
- a **control** on port 8081: `GET /log` (questions, answers, requests),
  `POST /reset`.

Its two addresses: one on the lab network (private, the kind the check
refuses) and `192.88.99.53` on `ssrf`, a second internal network without a
host address whose subnet the address check counts as public. RFC 7526
retired that block; here it exists only inside the lab, so no case ever names
a host outside it. Port 53 and 80 without a capability: the container's own
`net.ipv4.ip_unprivileged_port_start` is 0.

`suite/ssrf.spec.ts` decides by the log, not only by the status: the control
fetch reaches the target on its public address and the private address is
reachable from the same namespace; a private name, a loopback name, a literal
private, loopback or IPv4-mapped address and a redirect into the private
network are refused with nothing arriving; a `rebind` name is answered
publicly to the check and privately to the socket, refused, and nothing
arrives on the private address. Three outgoing requests are asked: the URL
upload (`attachments/from-url`, which the page cover uses too), the link
title (the guarded fetch), and an automation's webhook (issue #63), which the
worker sends: refused by the empty allowlist the deployment ships with, then,
with the lab's zone allowed by the lab's admin, delivered to the public
address and refused at the socket for a private name, refused when written
for a literal private address, and never redirected.

## The container broker (#180, stage 3b)

`pnpm security-lab:sandbox` (`scripts/sandbox-check.mjs`) checks the LaTeX
sandbox as ADR-081 builds it, **on the host, while the lab is down**. The
broker is the one process meant to hold the Docker socket; a daemon of the
lab's own would need a privileged container (the lab's own compose check
refuses that) and the 1.7 GB TeX image once more, and the host's socket in
the lab is exactly what ADR-081 forbids. So the check:

- starts the broker as it is built, `packages/sandbox/dist/main.js` (the file
  `deploy.sh` installs), as a child process on a socket of its own under
  `security-lab/.lab/sandbox/`, never the deployment's broker or socket, and
  stops it at the end;
- talks to it with a client of the lab's own (`src/sandbox-wire.mjs`, from
  the protocol, not imported);
- asks Docker only whether an image exists and whether a container the
  broker started is gone after its run, by the id the container printed.

The cases: six requests outside the policy (a privileged flag, a mount, a
network, an unknown profile, an image that reads as a flag, no JSON) refused
before anything starts; an unknown image ends as "no such image" and is not
pulled; a probe container in each profile (`src/sandbox-probe.mjs`) runs as
nobody with every capability set empty, no new privileges, seccomp on, a
read-only root, `/tmp` the one nosuid, nodev tmpfs, only loopback and no
route, nothing of the host mounted, no Docker or broker socket, the
profile's memory and 512 pids, and is removed afterwards; and in every TeX
image on the machine (`exocortex-render:latest`, `pandoc/extra:latest`) a
document compiled with latexmk as the project runner calls it, whose
`\write18` is logged and refused, whose writes by an absolute path and above
its directory are refused, and which finds neither the host's files nor a
Docker socket. A few seconds in all.

`--pr` (build.sh, CI) and the default skip a TeX image that is not on the
machine, with that reason, and run the container probe in the lab's
Playwright image when no TeX image is there; `--release` makes a missing TeX
image red. Reports: `reports/sandbox/sandbox.json` and `sandbox.junit.xml`;
`summarize.mjs` files the cases under #180 in `summary.md`.

## Foreign text and the built-in AI (stage 3b)

`suite/injection.spec.ts` shows ADR-030 on the whole path (API, worker,
tool loop, API again) without a model: the lab's worker runs the mock
provider, which in tests makes the call a `[[call:<tool> {json}]]` marker
asks for, in the person's newest message or in the newest tool answer
(`packages/ai/src/mock-provider.ts`). That is the most gullible model there
is, and a deterministic one. The cases:

- the control: the person's own message asks for a page write, and the page
  changes;
- a file another person uploaded asks for the same write: the read is
  recorded as foreign (`attachment`), the write is refused as
  `untrusted_context`, and the page is byte for byte what it was;
- a file asks for a proposal: it is filed, and the page stays as it was
  until a person applies it.

The file is a CSV because the lab reads it without an engine of its own (the
office converter); a text file on a page is stored, not read, and a PDF
would wait for Docling. The chat is memberA's: ownerA holds a personal
provider connection, which would route the run to a provider the lab cannot
reach. Web text and external MCP answers meet the same decision, but the lab
has neither; `src/coverage.mjs` names their tests.

## The Telegram channel (#211)

`suite/telegram.spec.ts` plays Telegram's side of the webhook with the secret
`.env.lab` holds (`LAB_TELEGRAM_WEBHOOK_SECRET` in the runner) and synthetic
Telegram ids, new on every run. The worker sends to a Bot API stand-in on the
target instead of Telegram (`TELEGRAM_API_BASE_URL=http://192.88.99.53`):
`/bot<token>/<method>` answers like Telegram and records each call by method,
chat and text, never the token, apart from the request log the #178 cases
read. Its control on port 8081 has `GET /telegram`, `POST /telegram/reset` and
`POST /telegram/fail`, which makes the next messages to one chat answer 429
with a `retry_after`, so a case can unlink a chat while an answer is waiting
to be sent. The bot token in `.env.lab` has Telegram's shape and was issued by
nobody. The cases, in the order they run:

- the webhook: no secret and a wrong one are refused, a body over 64 KiB is
  refused before it is read (on near spellings of the path too), and a
  redelivered update id changes nothing, whatever its words;
- who: another Telegram account in a linked chat's id and the linked account
  in a group are not answered at all; a stranger hears one sentence that names
  no account and no workspace, and a wrong code links nothing;
- the same rights: one write asked over Telegram and in the browser by the
  same person, compared by the run's policy, profile and outcome with
  `ai.writeMode` direct and propose and `ai.mutatingToolsEnabled` off (each
  change waits out the worker's 15 s settings cache); a message naming
  another tenant's workspace stays in the person's own, and that tenant's page
  can be neither read, written nor added to;
- foreign text: a forward is refused unread, the message a reply quotes and
  Telegram's quote never arrive, a foreign file read in a run asked over
  Telegram locks its writes as in the browser (with `ai.autonomyReview` off
  too), and a file asking for a message to some chat gets none sent;
- a run's reach: it cannot switch a Telegram notice, change the link or delete
  a page for good (`person_only`, and `channel_from_run` behind it), and the
  one message it may send goes to the person's own chat, whatever address it
  was handed;
- a proposal: "ja, übernehmen" typed in Telegram releases the chat (ADR-119)
  and applies nothing; a run cannot apply it or answer its approval;
- an approval (ADR-068 addendum): a run told "ja" in Telegram cannot give an
  approval from the inbox, a typed "ja" only releases the chat's own one and
  the run cannot give that either, an agent session on a writing token and
  the same token without a session get `attention_human_only` (issue #425),
  a question stays answerable by the run, the chat's
  notice is a link into the browser, and the person gives both there;
- stopping: an answer deferred by Telegram is not sent once the chat is
  unlinked, an unlinked chat starts nothing, another account can take the
  Telegram account over and the first account never hears it again, a new
  chat of the first account is its own, and a locked account's chat starts
  nothing;
- the `notify` scope: the token sends to its own account's chat and asks
  about its own message, and every other route, the link, the preferences,
  new tokens and MCP included, refuses it.

## The PR suite and the release suite

|                                 | PR suite                               | Release suite                    |
| ------------------------------- | -------------------------------------- | -------------------------------- |
| command                         | `bash scripts/build.sh --security-lab` | `pnpm security-lab:release`      |
| where                           | every push (CI), by hand               | by hand, before a release        |
| Semgrep, Trivy deps and config  | yes                                    | yes                              |
| Trivy images                    | no                                     | yes, a missing one is red        |
| broker: container half          | yes                                    | yes                              |
| broker: TeX half                | where a TeX image exists               | yes, a missing one is red        |
| lab: host checks, HTTP, browser | yes                                    | yes                              |
| OWASP ZAP                       | no                                     | passive; active only asked twice |
| report                          | `summary.md`, `report.json`            | `release/release.md`, `.json`    |

`pnpm security-lab:release` runs `static --release`, `sandbox --release`,
`up`, `test`, `zap` and `down`, one after another, never two heavy steps at
once. A red part does not stop it, so the report says what each part found,
and the lab is taken down whatever happens (an interruption included).
`--active` (with `SECURITY_LAB_ZAP_ACTIVE=1`) adds ZAP's active scan.

`scripts/release-report.mjs` (`src/release.mjs`) writes
`reports/release/release.json` and `release.md`: the commit, whether the
working tree was clean, the commit the build's artefacts belong to
(`.build-marker`), start and end, the Trivy database's date, and per part its
verdict, its numbers and why it is not green. A part counts only when its
report is newer than the run's start and from the mode the release needs;
otherwise it is "not run", which is red. The run is `releasable`, valid for
a launch approval (`docs/security-launch-checklist.md`), only when it is
green on a clean tree whose commit the artefacts were built from. About
eight minutes on the deployment host with the images cached.

## Adding a case

A spec under `suite/` (`*.browser.spec.ts` when it needs Chromium), its class
in `src/coverage.mjs` (a unit test refuses a spec without one), and the
fixture it needs in `suite/global-setup.ts`. The seed resets the cast's API
tokens, data exports and Telegram links before every run, so a lab survives any number of
`test` runs. A
case that withdraws something makes its own thing to withdraw, so the next
spec still has its starting point. Specs run in file order, one worker.

A case that finds a real hole is not committed until the fix is live: the
finding goes into a private advisory first (`docs/security.md`, "Writing
about a vulnerability in public"). The CI log of a public repository is
public, and so is a red test name.
