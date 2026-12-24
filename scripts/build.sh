#!/usr/bin/env bash
#
# Validate and build. Starts nothing, restarts nothing, touches no live service.
#
# This is the answer to "is this commit healthy", and it is the whole of
# `deploy.sh`'s first half: deploy.sh calls this script and only then goes near
# systemd. Keeping the two apart means the question can be asked at any time,
# including on a machine that is not serving anything.
#
#   bash scripts/build.sh                 validate and build
#   bash scripts/build.sh --skip-checks   hard gates only, no lint/typecheck/tests
#   bash scripts/build.sh --full-tests    also the tests that need a database,
#                                         on a throwaway stack of their own,
#                                         and the styleguide gate (Docker)
#   bash scripts/build.sh --security-lab  also the security lab: its static
#                                         checks, the container broker check
#                                         and its PR suite, on a lab of its
#                                         own (Docker, issue #181, ADR-133);
#                                         EXOCORTEX_SECURITY_LAB=1 is the same
#                                         switch, and the one CI sets
#
# Two kinds of check, and the difference matters:
#
#   * hard gates are correctness and always run. `--skip-checks` does not reach
#     them, and they have no flag of their own. Each one exists because
#     something can be wrong in a way nothing else in the repository notices.
#   * soft checks are lint, typecheck, formatting and tests. `--skip-checks`
#     skips them, for the rare hour when something has to go out and the
#     failure is understood.
#
# On this host the build is sequential on purpose. The four units keep serving
# while it runs, there are 16 GB shared with everything else on the machine, and
# the Next.js build on its own is enough to summon the OOM killer. See
# `docs/release-pipeline.md`.
#
# The heavy steps -- each package's build, the linters, the typecheck, the
# tests -- also run inside a memory limit of their own (`scripts/memory-scope.sh`,
# issue #325): EXOCORTEX_TYPECHECK_MEMORY_MAX (default 4G) for the typecheck,
# EXOCORTEX_BUILD_MEMORY_MAX (default 5G) for the rest, `off` for none. Where
# no systemd user session exists, as on the CI runner, they run without one.

set -euo pipefail

ROOT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT_DIR"

SKIP_CHECKS=0
FULL_TESTS=0
SECURITY_LAB="${EXOCORTEX_SECURITY_LAB:-0}"
for arg in "$@"; do
  case "$arg" in
    --skip-checks) SKIP_CHECKS=1 ;;
    --full-tests)  FULL_TESTS=1 ;;
    --security-lab) SECURITY_LAB=1 ;;
    -h|--help)
      sed -n '2,33p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg (allowed: --skip-checks, --full-tests, --security-lab, --help)" >&2
      exit 2
      ;;
  esac
done

GREEN='\033[32m'; RED='\033[31m'; YELLOW='\033[33m'; CYAN='\033[36m'; BOLD='\033[1m'; DIM='\033[2m'; NC='\033[0m'
step() { printf '\n%b▸%b %b%s%b\n' "$CYAN" "$NC" "$BOLD" "$1" "$NC"; }
ok()   { printf '%b✓%b %s\n' "$GREEN" "$NC" "$1"; }
warn() { printf '%b⚠%b %s\n' "$YELLOW" "$NC" "$1" >&2; }
info() { printf '  %b%s%b\n' "$DIM" "$1" "$NC"; }
fail() {
  printf '%b✗%b %b%s%b\n' "$RED" "$NC" "$BOLD" "$1" "$NC" >&2
  [ -n "${2:-}" ] && printf '  %b→%b %s\n' "$YELLOW" "$NC" "$2" >&2
  exit 1
}

# A hard gate prints its own findings and its own hint; all this adds is that
# the build stopped and that there is no way around it.
run_gate() {
  local label="$1"; shift
  if ! "$@"; then
    fail "Gate red: $label" "Hard gate, no bypass. Fix the cause reported above."
  fi
}

# A heavy step, inside the build memory limit (scripts/memory-scope.sh). Its
# exit status is the command's own, or 137 when the limit ended it, in which
# case memory-scope.sh has already said which limit and why.
heavy() {
  local label="$1"; shift
  bash scripts/memory-scope.sh build "$label" -- "$@"
}

# What a failed heavy step reports. 137 is a kill rather than a failure, and
# the hint is about memory then, not about the code.
heavy_failed() {
  local status="$1" title="$2" hint="${3:-}"
  if [ "$status" -eq 137 ]; then
    fail "$title (killed)" \
         "If the lines above name a memory limit, it was this step's own and nothing else was touched. If they do not, it was the host's OOM killer: check 'dmesg | tail' and free memory before retrying. Do not retry in a loop."
  fi
  fail "$title" "$hint"
}

# --- 0. Working tree ---------------------------------------------------------
# Before anything else, and not covered by --skip-checks. Everything downstream
# assumes "what is deployed is a git SHA": the build marker, the deploy marker
# and deploy.sh's change detection all compare commits. An uncommitted file
# breaks that assumption silently, because it changes what gets built without
# changing what the markers record.
step "Step 0 — working tree"
DIRTY="$(git status --porcelain)"
if [ -n "$DIRTY" ]; then
  printf '%s\n' "$DIRTY" | sed 's/^/    /' >&2
  fail "Working tree not clean" \
       "Commit or ignore the files above. A build is identified by its commit, and these are not in one."
fi
HEAD_SHA="$(git rev-parse HEAD)"
ok "Clean at $(git rev-parse --short HEAD)."

# --- 1. Headroom -------------------------------------------------------------
step "Step 1 — memory headroom"
AVAILABLE_MB=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
info "${AVAILABLE_MB} MB available"
if [ "$AVAILABLE_MB" -lt 1024 ]; then
  fail "Only ${AVAILABLE_MB} MB available" \
       "The Next.js build needs more than this and the OOM killer does not choose its victim carefully -- it may take a live unit instead. Find out what is using the memory first."
fi
if [ "$AVAILABLE_MB" -lt 2048 ]; then
  warn "Under 2 GB available. The build will work but has little room; watch 'dmesg | tail' if a step is killed."
fi
ok "Enough headroom."
MEMORY_LIMITS="$(bash scripts/memory-scope.sh --status)" \
  || fail "Memory limit misconfigured" "Set the variable named above to a size like 4G, or to off."
info "$MEMORY_LIMITS"

# --- 2. Dependencies ---------------------------------------------------------
step "Step 2 — pnpm install --frozen-lockfile"
if ! pnpm install --frozen-lockfile; then
  fail "Install failed" \
       "If the lockfile is out of date, run 'pnpm install' by hand and commit the result: a build must install exactly what the commit records."
fi
ok "Dependencies installed."

# --- 3. Prisma client --------------------------------------------------------
# Before the gates and the build: the generated client is an import target for
# half the repository, and a stale one produces type errors that look like real
# ones.
step "Step 3 — Prisma client"
pnpm db:generate >/dev/null
ok "Prisma client generated."

# --- 4. Hard gates -----------------------------------------------------------
step "Step 4 — hard gates (always on, no bypass)"
run_gate "package boundaries"   node scripts/check-dependency-boundaries.mjs
run_gate "configuration sync"   node scripts/check-env-example.mjs
run_gate "brand spelling"       node scripts/check-brand-spelling.mjs
run_gate "semantic colours"     node scripts/check-semantic-colours.mjs
run_gate "MCP catalogue"        node scripts/check-mcp-catalog.mjs
run_gate "capability parity"    node scripts/check-capability-parity.mjs
run_gate "feature registry"     node scripts/check-feature-coverage.mjs
run_gate "command palette"      node scripts/check-palette-coverage.mjs
run_gate "user handbook"        node scripts/check-manual.mjs
run_gate "documentation"        node scripts/check-docs-current.mjs
run_gate "test split"           node scripts/check-test-split.mjs
run_gate "typecheck coverage"   node scripts/check-typecheck-coverage.mjs
run_gate "migration history"    bash scripts/check-migrations-reproducible.sh
run_gate "message catalogues"   node scripts/check-i18n.mjs
# Before anything type-checks, and step 5 does (tsc per package, next build):
# a namespace the German catalogue lacks costs this a second and tsc gigabytes.
run_gate "message keys in use"  node scripts/check-i18n-keys.mjs
run_gate "inline text ratchet"  node scripts/check-i18n-literals.mjs
# Gitleaks, pinned and checksum-verified, over the tracked tree and every
# commit since the full history scan; findings are printed redacted (#218).
run_gate "secret scanning"      bash scripts/check-secrets.sh
# The resolved tree against the advisory database: critical anywhere and high
# in production are red unless .dependency-audit.json carries a dated
# exception for them (#219). Live on purpose, so a commit can go red overnight.
run_gate "dependency advisories" node scripts/check-dependency-audit.mjs
ok "All hard gates green."

# --- 5. Build ----------------------------------------------------------------
# One package at a time, in dependency order, web last. The marker records which
# commit the artefacts in dist/ and .next/ belong to, and nothing else: it is
# not a claim that the checks passed.
step "Step 5 — build (sequential, web last)"
MARKER="$ROOT_DIR/.build-marker"
if [ -f "$MARKER" ] && [ "$(cat "$MARKER")" = "$HEAD_SHA" ]; then
  ok "Artefacts already match $(git rev-parse --short HEAD) — build skipped."
else
  while read -r package; do
    info "$package"
    status=0
    heavy "Build $package" pnpm --filter "$package" build || status=$?
    [ "$status" -eq 0 ] || heavy_failed "$status" "Build failed: $package" \
      "Read the compiler's output above."
  done < <(node scripts/lib/build-order.mjs)
  printf '%s' "$HEAD_SHA" > "$MARKER"
  ok "Build complete."
fi

# --- 6. Soft checks ----------------------------------------------------------
if [ "$SKIP_CHECKS" -eq 1 ]; then
  step "Step 6 — soft checks SKIPPED (--skip-checks)"
  warn "Lint, typecheck, formatting and tests did not run. Meant for the rare hour when the failure is already understood."
else
  step "Step 6 — soft checks"

  # Two linters over the whole repository, in that order. Since issue #84
  # oxlint carries almost all of the policy; since issue #137 it reads the
  # types too (it needs the packages' dist from the build above). ESLint is
  # left with the handful of rules oxlint cannot express
  # (`eslint.config.mjs` says which, and why). Both run from the root rather
  # than per package, because the root scripts, the deploy helpers,
  # apps/api/scripts and e2e belong to the size policy too and a per-package
  # `src` run never sees them. Neither is a typecheck, which is what issue #95
  # was: those same files had been outside every tsconfig for as long as they
  # had existed.
  #
  # OXLINT_GO_MEMORY_LIMIT: the type-aware half is a Go program
  # (oxlint-tsgolint), and Go collects garbage by growth, not by need. Over the
  # whole repository it reached 3.5 to 4.0 GB of anonymous memory, most of it
  # garbage, which is close enough to the 5 GB of the build scope that the gate
  # test running the same lint died there (issue #181). GOMEMLIMIT is Go's
  # soft ceiling: it makes the collector run harder near it and never fails a
  # run. Measured 2026-12-17 on this host: 2.6 GB instead of 3.5 to 4.0, 30 s
  # instead of 20. scripts/gates.test.ts passes the same value.
  OXLINT_GO_MEMORY_LIMIT=2GiB
  info "oxlint, whole repository …"
  heavy "oxlint" env GOMEMLIMIT="$OXLINT_GO_MEMORY_LIMIT" pnpm exec oxlint \
    || heavy_failed $? "oxlint found problems" "Run 'pnpm exec oxlint --fix' for the mechanical ones."

  info "ESLint, the rules oxlint cannot express …"
  heavy "ESLint" pnpm exec eslint . \
    || heavy_failed $? "ESLint found problems" "Run 'pnpm exec eslint . --fix' for the mechanical ones."

  # A soft check and not a hard gate on purpose: an unformatted file is not a
  # wrong file, and stopping a deploy over a line break would be out of
  # proportion. It is only runnable at all since the tree was formatted once in
  # its own commit -- the config had described the repository since the first
  # commit without ever having been applied to it. Keep the fix separate from
  # whatever turned it red: `pnpm format` and its own commit.
  info "Prettier …"
  pnpm format:check >/dev/null || fail "Files are not formatted" \
    "Run 'pnpm format'. If it touches files you did not change, commit that on its own -- a reformat mixed into a real change makes the real change unreadable."

  # `pnpm typecheck` is scripts/typecheck.sh: the catalogue keys first, then
  # turbo at a concurrency of four inside its own, tighter memory limit, each
  # tsc admitted by its measured peak (scripts/tsc-in-budget.mjs).
  info "Typecheck …"
  pnpm typecheck || heavy_failed $? "Type errors" "Every TypeScript file in the repository, tests included, is covered by one of these projects; the coverage gate above is what keeps that true."

  # The watchmen. Each gate is run twice, once clean and once with a violation
  # written into the tree, so a gate that has quietly stopped matching anything
  # is caught here rather than by the bug it was supposed to prevent. Fifteen
  # seconds, and it runs wherever this script runs -- here and in CI, which is
  # this script and nothing else.
  info "Gate tests …"
  heavy "Gate tests" pnpm test:gates || heavy_failed $? "A gate does not behave the way it is documented to" \
    "Read which case failed: a gate that cannot go red is worse than no gate, because it reports success on a question it no longer asks."

  # The default set is every test that needs no database, no Redis and no
  # object storage -- in every workspace, apps included. Which tests those are
  # is decided by the file name and enforced by the test-split gate above, not
  # by a list of packages here: the list used to name twelve packages and
  # therefore never ran `apps/api`, `apps/web` or `apps/worker` at all, and nine
  # failing tests sat on `master` behind a green build (issue #93).
  #
  # The infrastructure-backed half is one flag away rather than hidden. It is
  # not the default here because it needs Docker and half a minute of container
  # startup, not because it is dangerous any more: since issue #94 it brings up
  # its own Postgres and Redis and cannot reach the deployment's.
  # How many of them run at once is decided in one place,
  # `scripts/run-tests.mjs`: half the cores by default, because the four units
  # keep serving meanwhile, and `EXOCORTEX_TEST_CPUS=all` on a machine that
  # does nothing else (the CI). Unbounded, turbo and vitest together started
  # some 70 test processes on eight cores and tests ran into their limits
  # under the load they made themselves (issue #313).
  info "Tests without infrastructure (--full-tests adds the rest) …"
  heavy "Unit tests" pnpm test:unit || heavy_failed $? "Unit tests failed"

  # The Claude Code plugin is no workspace: plain Node without dependencies,
  # because it is copied onto other people's machines. Its hooks are tested
  # the way Claude Code runs them, as processes against a fake API (issue #188).
  info "Claude Code plugin hooks …"
  pnpm test:plugin || fail "Plugin hook tests failed"

  if [ "$FULL_TESTS" -eq 1 ]; then
    info "Integration tests on a throwaway Postgres and Redis …"
    heavy "Integration tests" pnpm test:integration || heavy_failed $? "Integration tests failed"

    # The styleguide gate (issue #127): screenshot baselines, axe and keyboard
    # checks against /design-system, served from the web build step 5 just
    # made on a port of its own, with the browser in the pinned Playwright
    # image. Here rather than in the default set for the same reason as the
    # integration tests: it needs Docker, and two minutes.
    info "Styleguide: screenshots, accessibility, keyboard …"
    heavy "Styleguide" pnpm test:styleguide || heavy_failed $? "Styleguide gate failed" \
      "A red screenshot is a difference to review, not a verdict: open the diff in e2e/test-results. Meant? Rerun with 'pnpm test:styleguide:update' and commit the baseline on its own. Not meant? Fix the code. Never rewrite baselines just to get green."
  fi

  # The security lab's PR suite (issue #181, ADR-133): the application once
  # more, from the artefacts step 5 just built, on an internal network with
  # synthetic data, and the negative cases against it. Its own switch rather
  # than part of --full-tests, because on this host it costs up to 3 GB on top
  # of the live units; the CI, which serves nothing, sets it. Last, so it
  # never runs beside another heavy step, and taken down whatever happens:
  # `down` converges from any state.
  if [ "$SECURITY_LAB" = 1 ]; then
    info "Security lab: up, PR suite, down …"
    # An interrupted run must not leave the lab behind either.
    trap 'bash security-lab/scripts/lab.sh down >/dev/null 2>&1 || true' EXIT INT TERM
    lab_status=0
    # The static checks first (stage 2): Semgrep and Trivy without the images,
    # which the release suite scans (ADR-133, addendum). They need no lab and
    # never run beside it.
    info "Security lab: static checks (Semgrep, Trivy) …"
    static_status=0
    EXOCORTEX_SECURITY_LAB_FROM_BUILD=1 bash security-lab/scripts/lab.sh static --pr || static_status=$?
    # The container broker (#180, stage 3b), on the host and before the lab
    # comes up, so its containers never sit beside it. Without a TeX image (the
    # CI runner) the TeX half is a skip; the release suite requires it.
    info "Security lab: the container broker (#180) …"
    sandbox_status=0
    EXOCORTEX_SECURITY_LAB_FROM_BUILD=1 bash security-lab/scripts/lab.sh sandbox --pr || sandbox_status=$?
    EXOCORTEX_SECURITY_LAB_FROM_BUILD=1 pnpm security-lab:up || lab_status=$?
    [ "$lab_status" -eq 0 ] && { pnpm security-lab:test || lab_status=$?; }
    pnpm security-lab:down || lab_status=$?
    [ "$sandbox_status" -eq 0 ] || lab_status=$sandbox_status
    [ "$static_status" -eq 0 ] || lab_status=$static_status
    trap - EXIT INT TERM
    [ "$lab_status" -eq 0 ] || fail "The security lab is red" \
      "security-lab/reports/summary.md names the case, security-lab/reports/static/static.md the static finding, security-lab/reports/sandbox/sandbox.json the broker's. A new finding is described in private first (docs/security.md, rule 17 in CLAUDE.md)."
  fi

  ok "Soft checks green."
fi

step "Done"
ok "build.sh green — $(git rev-parse --short HEAD) validated and built. No service was touched."
