# The security lab

An isolated copy of eXocortex with synthetic data, the PR suite of negative
security tests that runs against it, and the static checks beside it (issue
#181, ADR-133). Stages 1 and 2 of 3: the lab, the fast regression suite,
Semgrep and Trivy. The dynamic release suite (stage 3) will build on them.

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
bash security-lab/scripts/lab.sh status   # what of the lab exists right now
```

`up` needs Docker and the artefacts of a build (`dist/` of every package and
`apps/web/.next`): run `bash scripts/build.sh` first on a fresh checkout. The
reports land in `security-lab/reports/` (gitignored) and stay after `down`:

| File                    | What                                                     |
| ----------------------- | -------------------------------------------------------- |
| `summary.md`            | for a person: every class, every case, skip reasons      |
| `report.json`           | machine-readable: totals, classes, cases, coverage map   |
| `suite.junit.xml`       | the suite (Playwright), JUnit                            |
| `host-checks.junit.xml` | the host checks, JUnit                                   |
| `suite.json`            | Playwright's own JSON report                             |
| `host-checks.json`      | the host checks' results, counts and verdicts, no values |

`bash scripts/build.sh --security-lab` (or `EXOCORTEX_SECURITY_LAB=1`) runs
`static --pr`, `up`, `test` and `down` as the last step of the build; the CI
does that on every push. `scripts/deploy.sh` never does.

Switches for `up`:

- `SECURITY_LAB_DOOR=1` also starts the door, which publishes the gateway on
  `127.0.0.1:39080` for a look with curl. Off by default and never in CI. A
  browser cannot sign in through it: the lab's origin is
  `http://localhost:8080` (see below), and the web bundle carries the public
  URLs of the build that made it. A browser suite needs its own web build,
  which is stage 3.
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
| `postgres`                    | `pgvector/pgvector:pg17`        | 448 MiB | the lab's database, tmpfs                             |
| `redis`                       | `redis:8-alpine`                | 64 MiB  | queues and buses, tmpfs, password                     |
| `minio`, `minio-init`         | `pgsty/silo` (as in production) | 192 MiB | object storage, tmpfs, one bucket                     |
| `gateway`                     | `nginx:1.29-alpine`             | 32 MiB  | the one origin, owns the network namespace            |
| `migrate`                     | Playwright image                | 512 MiB | `prisma migrate deploy`, the model registry           |
| `api`                         | Playwright image                | 576 MiB | `apps/api/dist`                                       |
| `collaboration`               | Playwright image                | 256 MiB | `apps/collaboration/dist`                             |
| `worker`                      | Playwright image                | 448 MiB | `apps/worker/dist`, AI provider `mock`                |
| `web`                         | Playwright image                | 384 MiB | `apps/web/.next`, `next start`                        |
| `runner` (profile `tools`)    | Playwright image                | 512 MiB | the suite, started per run and removed                |
| `door` (profile `door`)       | `nginx:1.29-alpine`             | 32 MiB  | optional, `127.0.0.1:39080` → gateway                 |
| `semgrep` (profile `static`)  | `semgrep/semgrep` (pinned)      | 2 GiB   | static checks, no network, one run at a time          |
| `trivy-db` (profile `static`) | `aquasecurity/trivy` (pinned)   | 512 MiB | downloads the vulnerability database, `fetch` network |
| `trivy` (profile `static`)    | `aquasecurity/trivy` (pinned)   | 2 GiB   | dependencies, configuration, images, no network       |

Every container is unprivileged where the image allows it (`cap_drop: ALL`,
`no-new-privileges`, read-only root, tmpfs for scratch), has a memory limit
and no swap, and no volume: the limits add up to under 3 GiB while running
(`scripts/compose-budget.mjs` refuses more, `src/compose-budget.test.ts`
too). The model is the offline mock provider; mail goes to a port nobody
listens on; LaTeX builds fail, because the lab holds no Docker socket.

Licences of the images, none of which enters `apps/` or `packages/`:
PostgreSQL licence and pgvector (PostgreSQL licence), Redis 8 (RSALv2, SSPLv1
or AGPLv3, at the user's choice), SILO (AGPLv3, like the MinIO it forks), nginx
(BSD-2-Clause), Playwright's image (Apache-2.0, with Ubuntu's packages).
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
| #177 SVG inert under the application origin                  | `suite/regressions.spec.ts`                          | 1     |
| #179 no file of an archived page through a public link       | `suite/regressions.spec.ts`                          | 1     |
| #178 the address check across a DNS change                   | skipped: needs a DNS server the suite controls       | 3     |
| #180 the LaTeX container unprivileged and read-only          | skipped: the lab holds no Docker socket              | 3     |

The isolation proof has two halves. From inside, the suite tries the
deployment's containers by their addresses and every address of the host on
the deployment's ports and SSH, a public name and two public addresses; none
may answer, and the lab's own database must, or the probe proves nothing.
From outside, `scripts/host-checks.mjs` compares every value of `.env.lab`
and of every container's environment with the production `.env` by SHA-256
digest (counts only; no value, digest or key of the production file is ever
printed), and inspects every container: networks, published ports, mounts,
the absence of `.env` inside, memory limits.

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

## Adding a case

A spec under `suite/`, its class in `src/coverage.mjs` (a unit test refuses a
spec without one), and the fixture it needs in `suite/global-setup.ts`. A
case that withdraws something makes its own thing to withdraw, so the next
spec still has its starting point. Specs run in file order, one worker.

A case that finds a real hole is not committed until the fix is live: the
finding goes into a private advisory first (`docs/security.md`, "Writing
about a vulnerability in public"). The CI log of a public repository is
public, and so is a red test name.
