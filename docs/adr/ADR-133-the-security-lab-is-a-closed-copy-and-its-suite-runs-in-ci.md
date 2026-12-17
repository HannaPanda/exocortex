# ADR-133: The security lab is a closed copy, and its PR suite runs in CI

Status: accepted
Date: 2026-12-17
Issue: #181 (stage 1 of 3)
Relates to ADR-029, ADR-044, ADR-070, ADR-108, ADR-120, ADR-128, ADR-129.

## Context

Before eXocortex is opened to tenants nobody here knows, its security
properties have to be shown by tests that run against the whole system:
nginx, the guards, the token scopes, the sockets, the processes as they are
deployed. The integration tests cannot do that: they call services with a
throwaway database, below every guard. The Playwright suite in `e2e/` can,
but only against a running deployment, and the only one is production. Two
things were missing: a copy of the system that negative tests may attack
without risk, and a place where those tests run without anybody deciding to.

The host is the constraint. It has 16 GB, shared with the four live units and
a dozen other containers, and `scripts/build.sh` already keeps its own heavy
steps inside memory limits (issue #325).

## Decision

1. **The lab is containers, not processes on the host.** API, web,
   collaboration and worker run from the repository's build artefacts,
   mounted read-only and in parts, in the pinned Playwright image. A process
   on the host reaches whatever the host reaches, and its isolation would
   rest on every URL in its configuration being right; a container on an
   internal network has nothing to reach. The four processes share the
   gateway's network namespace, so the topology is production's: nginx in
   front, everything on 127.0.0.1 behind it.

2. **Isolation is a property of the network, not of the configuration.** The
   lab network is `internal: true`, and its bridge has no address on the host
   (`com.docker.network.bridge.inhibit_ipv4`). Without that option an
   internal network still hands the host a gateway address, and through it
   every service the host binds to a wildcard address, the reverse proxy in
   front of the deployment included. Nothing is published unless a person
   starts the optional door, which binds 127.0.0.1 only. No volume exists;
   every data directory is tmpfs.

3. **The lab never reads the deployment's configuration.** Its own
   `.env.lab` is generated on every `up` with new synthetic secrets and
   deleted on `down`. The repository root is not mounted, so the root `.env`
   does not exist inside a container. Whether that holds is checked on every
   run: the host compares the lab's values and every container's environment
   with the production `.env` by digest, and only counts leave that step.

4. **The isolation is proven, not assumed.** The suite tries, from inside
   the application's namespace, the deployment's containers by address, every
   address of the host on the deployment's ports, a public name and public
   addresses, and the lab's own database as the control. The host checks
   inspect what only the host can see: networks, ports, mounts, limits.

5. **The memory budget is a sum of hard limits.** Docker applies a
   container's limit itself, outside any scope `scripts/memory-scope.sh`
   could open, so every lab container has `mem_limit` equal to
   `memswap_limit`, and `up` refuses a compose file whose limits add up to
   more than `EXOCORTEX_LAB_MEMORY_MAX` (default 3G, a third budget of
   `memory-scope.sh`, which also holds the lab's host-side Node steps). A
   unit test holds the sum too. `up` also refuses to start beside a running
   `build.sh` or `deploy.sh`.

6. **The PR suite is a switch of `build.sh`, and the CI sets it.**
   `bash scripts/build.sh --security-lab`, or `EXOCORTEX_SECURITY_LAB=1`,
   runs `up`, the suite and `down` as the last soft check, after every other
   heavy step has ended. The workflow sets the variable beside
   `EXOCORTEX_TEST_CPUS`, so the check itself stays in the script, as
   CLAUDE.md asks. It is not part of `--full-tests`, because on this host the
   lab costs up to 3 GB on top of the live units, and `deploy.sh --full-tests`
   should not acquire that by accident; `deploy.sh` sets the switch to 0
   explicitly. On the runner, which serves nothing, the lab adds about two
   minutes, most of them image pulls the styleguide gate already makes.

7. **The lab tests the outside, not the code.** `@exocortex/security-lab`
   depends on no workspace package (`scripts/dependency-graph.mjs`), like
   `e2e`: a client that shares the code under test passes when both share a
   mistake. It does not repeat the integration tests either. Each class it
   covers names the service-level tests of the same property
   (`security-lab/src/coverage.mjs`), and the report prints both, with a unit
   test holding every named file to existence.

8. **A new finding is not committed as a red test.** The repository and its
   CI logs are public. A case that finds a hole stays local until the fix is
   live, as rule 17 of CLAUDE.md requires for any public text; regressions
   for fixed issues (#177 to #180) are what the PR suite carries.

## Consequences

- The CI judges the security properties of every push, through the same
  guards a browser or an agent meets, without a deployment and without any
  secret.
- A developer runs the same suite locally with three commands and leaves
  nothing behind (`lab.sh down` converges from any state and lists what is
  left, which is nothing).
- Stage 3 builds on the same lab: a browser project in the same runner (with
  a web build that carries the lab's origin), a DNS server and a target the
  suite controls for #178, and the container broker for #180, which needs a
  decision about a Docker socket in a lab that today holds none.
- The lab uses the build's artefacts, so it tests what was built, not the
  working tree. `build.sh` runs it after the build for that reason.

## Addendum, 2026-12-17: the static checks (stage 2)

9. **Semgrep and Trivy run as containers of the lab's compose file**
   (profile `static`), pinned by digest, one at a time, never beside the
   running lab, and without a network. The one exception is `trivy-db`, which
   downloads the vulnerability database into a cache outside the repository
   before the scans and is the only container on a network with a route
   out; the report names the database's date. Rules are never fetched while
   a scan runs: the project's own rules live in `security-lab/semgrep/rules`,
   the public ones in `security-lab/semgrep/public` at a pinned commit of
   `opengrep-rules`, because Semgrep's registry rules may not be
   redistributed. Both tools and the vendored rules stay outside `apps/` and
   `packages/` (CLAUDE.md, rule 14).

10. **Every finding is fixed or accepted in writing.** Semgrep: ERROR and
    WARNING are red unless `semgrep/baseline.json` names rule, file and,
    where it matters, the line, with a reason. Trivy: HIGH and CRITICAL are
    red unless `trivy/exceptions.json` names them with a reason and an
    expiry at most 90 days ahead; vulnerabilities without a fixed version
    may be accepted per target as a class. Every project rule and custom
    check has a fixture it must fire on, so a check that stopped matching is
    red, not quietly green.

11. **No second gate for the same question.** Vulnerabilities in
    `pnpm-lock.yaml` stay with the dependency advisory gate in `build.sh`,
    which knows production from development scope; Trivy prints its view of
    the lockfile beside it and adds what that gate cannot see: the Python
    requirements of the stealth fetch service, the images, the compose files,
    the Dockerfiles and the systemd units (the last two kinds through custom
    checks on a JSON or YAML reading, because Trivy parses neither).

12. **Where they run.** Measured on the deployment host: Semgrep about two
    and a half minutes with two jobs, Trivy's dependency and configuration
    scans and the database download a few seconds, the four images about a
    minute and a half plus saving them (the Playwright image alone is
    several gigabytes). The PR suite therefore runs everything except the
    images: `build.sh --security-lab` calls `lab.sh static --pr` before `up`,
    and the CI pays about three minutes for it, one image pull from Docker
    Hub (Semgrep) and one from GHCR (Trivy). The images run in the release
    suite (`pnpm security-lab:static --release`, which is red when an image
    is missing) and in a plain `pnpm security-lab:static` on a machine that
    has them: two of them are built by hand on the host and none exists on
    the runner. A Docker Hub rate limit (429) in CI is answered with a rerun
    of the failed job, not with a skip.

## Addendum, 2026-12-17: the browser and ZAP (stage 3a)

13. **The browser cases run against a web build of the lab's own.** The
    deployment's `apps/web/.next` carries its public addresses in the bundle,
    so a browser in the lab would open its realtime socket towards
    production. `security-lab/scripts/build-web.mjs` builds the web app for
    `http://localhost:8080` into `apps/web/.next-lab`, a sibling of `.next`
    at the same depth (so Turbopack's relative symlinks stay valid), and
    never touches `.next`, `.next-live` or `.next-releases`. It runs with an
    environment built from nothing but the lab's constants and with
    `__NEXT_PROCESSED_ENV` set, so `next build` does not load
    `apps/web/.env`; the host checks prove the outcome on every run: no
    value of the production `.env` occurs in the build, by content, with the
    literals of the source left out. `lab.sh up` builds it before any
    container starts, and only when the source moved (about 30 seconds in
    CI). It puts `next-env.d.ts` and `tsconfig.json` back byte for byte.

14. **The browser is Chromium in the runner, one project of the same
    suite.** `*.browser.spec.ts` are the `browser` project, the HTTP cases
    the `http` project; the two do not depend on each other. A page of
    another origin is answered by `page.route` inside the browser, never by
    a server, so the only real requests go to the lab. The runner's limit
    rose to 768 MiB (two tabs of the editor took 512 to its end), and the
    application's limits gave up what it needed: each stays under two
    thirds of its limit in a full run.

15. **ZAP is a container of the lab, in the gateway's namespace.** Pinned by
    digest, profile `zap`, never beside the runner: `compose-budget.mjs`
    counts the larger of the two. It reaches the lab's origin and nothing
    else, runs `-silent`, and gets a synthetic session through an
    environment variable that its plan names but never holds. The plan
    (`src/zap.mjs`) is ZAP's Automation Framework: seed addresses, the API's
    OpenAPI document (fetched with the session, its undeclared path
    parameters declared for ZAP's importer and counted in the report), the
    spider without form posts, and the passive rules. The active scanner is
    in the plan only with `--active` and `SECURITY_LAB_ZAP_ACTIVE=1`, and
    capped at ten minutes: inside the 768 MiB the lab can give it, an
    uncapped one was ended by the limit after a quarter of an hour.
    Medium and high are red unless `zap/exceptions.json` names the rule
    (and optionally the address) with a reason and an expiry at most 90
    days ahead, like `trivy/exceptions.json`. `zap-summary.json` is the
    shape the release suite gathers.

16. **Where they run.** The browser cases are in the PR suite: on the
    deployment host they add about half a minute to the suite and the lab
    web build half a minute more, well inside the three minutes stage 3
    allowed the CI. ZAP is not: `pnpm security-lab:zap` takes about a minute
    passive and eleven active, so it belongs to the release suite,
    whose own command and gathered report are stage 3b.

## Addendum, 2026-12-17: the target, the broker, injection and the release suite (stage 3b)

17. **#178 has a target and a name server of the lab's own.** One Node
    program without dependencies (`security-lab/target/`), in the image the
    application runs in, answers DNS for `ssrf.lab.test` and HTTP, and logs
    every question and request for the suite to read. It sits on the lab
    network with a private address and on a second internal network, `ssrf`,
    whose bridge has no host address either and whose subnet,
    `192.88.99.0/24`, the address check counts as public (RFC 7526 retired
    the block). So "a public address" in a case is the target, inside the
    lab, and never anybody's server. The gateway's namespace resolves through
    it behind Docker's own resolver, which still answers the lab's service
    names; every other name is refused, so the lab still resolves nothing
    public. A case decides by what reached the target, not only by the status:
    the control fetch arrives on the public address, the private address is
    shown reachable from the same namespace, and a name that answers publicly
    to the check and privately to the socket is refused with nothing arriving
    on the private address. The URL upload, the link title (the guarded
    fetch the external MCP client and the calendar share) and an
    automation's webhook (sent by the worker, issue #63) are asked.

18. **#180 runs against the real broker, on the host, never in the lab.** A
    Docker daemon of the lab's own (Docker in Docker) needs a privileged
    container, the rootless variant still an unconfined one; either is a
    daemon with root's reach in a lab built to have none, the lab's own
    compose check (`EXO-COMPOSE-001`) refuses it, and the 1.7 GB TeX image
    would be loaded into it once more beside a 3 GB budget. Mounting the
    host's socket into the lab is what ADR-081 exists to prevent. So
    `lab.sh sandbox` starts the broker as it is built
    (`packages/sandbox/dist/main.js`, the file `deploy.sh` installs) as a
    child process on a socket of its own under `security-lab/.lab/`, never
    the deployment's broker or its socket, and asks it through a client of
    the lab's own (`src/sandbox-wire.mjs`, written from the protocol, not
    imported). It runs while the lab is down, because a profile's containers
    have 2 and 3 GB limits. Docker itself is only asked whether an image
    exists and whether a container the broker started is gone afterwards;
    nothing else on the host is looked at or touched. The cases: requests
    outside the policy refused before anything starts, an unknown image not
    pulled, the container in both profiles (nobody, every capability set
    empty, no new privileges, seccomp on, a read-only root, one nosuid tmpfs,
    loopback only, nothing mounted, its memory and pids limits, removed after
    the run), and TeX in every TeX image on the machine (`\write18` logged and
    refused, no file written by an absolute path or above its directory, no
    host file and no Docker socket to find). The CI runner holds no TeX
    image, so there the TeX half is a skip with its reason and the container
    half runs in the lab's own image; the release suite requires every TeX
    image. The skipped Playwright case is gone: #180 is a host check, filed
    under its issue in the report like the isolation checks.

    The runner's limit rose again, from 768 MiB to 1 GiB: the cgroup counted
    two kills of a Chromium renderer at 768 MiB in the session case, which
    reported them as a crashed page. Postgres, Redis, MinIO and the target
    gave up what it needed and each still uses under half its limit; the
    sum is the 3 GiB budget.

19. **Prompt injection is shown with a gullible mock, not a model.** The
    lab's worker runs the mock provider, which in tests makes the call a
    `[[call:<tool> {json}]]` marker asks for, in the person's newest message
    or in the newest tool answer, its brackets escaped by Markdown or not. A
    model that obeys every file is the worst case, and a deterministic one:
    `suite/injection.spec.ts` uploads a file (a CSV, the format the lab reads
    without an engine of its own) whose text asks for a write and checks that
    the read is recorded as foreign, the write is refused as
    `untrusted_context`, and the page is unchanged; a file asking for a
    proposal gets one and the page stays as it was; and, as the control, the
    same write in the person's own message succeeds. The chat runs as a
    member without a personal provider connection, because the owner's would
    route it to a provider the lab cannot reach (ADR-129). Web text and
    external MCP answers meet the same decision (`decideMutation`), but the
    lab has no web and no external server; their tests are named in
    `src/coverage.mjs`. No model is called and nothing is paid for.

20. **The PR suite and the release suite are two commands.**

    |                                    | PR suite                    | Release suite                        |
    | ---------------------------------- | --------------------------- | ------------------------------------ |
    | started by                         | `build.sh --security-lab`   | `pnpm security-lab:release`          |
    | where                              | every push (CI), by hand    | by hand, before a release            |
    | Semgrep, Trivy deps and config     | yes (`static --pr`)         | yes (`static --release`)             |
    | Trivy images                       | no                          | yes, a missing image is red          |
    | broker, container half             | yes                         | yes                                  |
    | broker, TeX half                   | where a TeX image exists    | yes, a missing image is red          |
    | lab, host checks, HTTP and browser | yes                         | yes                                  |
    | OWASP ZAP                          | no                          | passive; active only asked twice     |
    | report                             | `summary.md`, `report.json` | `release/release.md`, `release.json` |

    `lab.sh release` runs its parts one after another, never two heavy ones
    at once, goes on after a red part so the report says what each found,
    and takes the lab down whatever happens. A part counts only when its
    report is newer than the run's start and from the mode the release
    needs; anything else is "not run", which is red. The report names the
    commit, whether the tree was clean, the commit the build artefacts
    belong to (`.build-marker`), the Trivy database's date and each part's
    numbers. It is valid for a launch approval (`releasable`) only when it is
    green, the tree was clean and the artefacts are the commit's.

21. **The launch is gated in writing.** `docs/security-launch-checklist.md`
    states that the first launch with tenants nobody here knows needs a
    releasable release suite on the release commit and a documented approval,
    that an open high or critical finding blocks it and every accepted one is
    assessed before the approval, who approves and where the approval is
    kept, and which points hold today.
