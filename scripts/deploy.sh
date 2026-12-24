#!/usr/bin/env bash
#
# Roll the current commit out onto this host.
#
#   bash scripts/deploy.sh                 the whole way
#   bash scripts/deploy.sh --skip-checks   passed to build.sh (hard gates still run)
#   bash scripts/deploy.sh --full-tests    passed to build.sh (integration tests, styleguide gate)
#   bash scripts/deploy.sh --dry-run       everything up to the first change
#                                          (the build and the review), then stop
#
# `build.sh` answers "is this commit healthy" and starts nothing. This script
# calls it and then does the parts that touch the running system: migrations,
# the model registry, nginx, the four units, the container broker, the Claude
# Code guard, the push hook, and the readiness check afterwards.
# Everything below the build is here and nothing above it is, so the question
# and the act stay separable.
#
# No `git pull`. Development and deployment happen on this same host, so there
# is nothing to fetch: the script rolls out the local HEAD, which is pushed only
# once it is live (issue #422), and checks that origin has nothing it lacks.
#
# What it refuses to do: deploy a dirty tree, deploy past a red gate, deploy a
# change no separate reviewer approved (step 2b), or write the deploy marker
# after a rollout that did not come back healthy.
#
# What it checks and what only the CI checks: by default the build here skips
# the integration tests and the styleguide gate, which the CI runs on every
# push (`build.sh --full-tests`). Step 1 shows the CI's last verdict on master
# and warns when it is red, but does not stop (issue #192).

set -euo pipefail

ROOT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT_DIR"

BUILD_ARGS=()
DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --skip-checks|--full-tests) BUILD_ARGS+=("$arg") ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help)
      sed -n '2,29p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg (allowed: --skip-checks, --full-tests, --dry-run, --help)" >&2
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

MARKER="$ROOT_DIR/.last-deployed-sha"
# Where step 5g installs the push hook as root, and what core.hooksPath of
# this clone names (issue #422, S2).
PUSH_HOOKS_DIR=/usr/local/lib/exocortex-git-hooks
UNITS=(exocortex-api exocortex-collaboration exocortex-worker exocortex-web)
HEALTH_URL="http://127.0.0.1:3211/health/ready"

# Refuse while an AI run is alive. Restarting the worker cuts a run off in
# the middle of writing pages, and the API and collaboration restarts pull the
# ground from under its tool calls. There is no flag around this: a deploy can
# wait, a half-edited page is damage.
#
# "Alive" mirrors the reaper's own definition (`reapStaleAiRuns`,
# apps/worker/src/processors/maintenance-tasks/cleanup.ts): RUNNING with a
# heartbeat younger than AI_RUN_HEARTBEAT_STALE_MS (60 s), or PENDING and
# younger than AI_RUN_PICKUP_GRACE_MS (5 min), both in
# packages/contracts/src/ai-runtime.ts. A run the reaper would close does not
# block a deploy. It fails closed: a database that cannot be asked is not an
# answer of "nothing running".
#
# Asked three times: before the build (fail before ten minutes of work),
# before the first write to the live system, and right before the restart,
# because a run can start while the build is going.
DATABASE_URL_PSQL="$(grep -m1 '^DATABASE_URL=' "$ROOT_DIR/.env" 2>/dev/null | cut -d= -f2- || true)"
DATABASE_URL_PSQL="${DATABASE_URL_PSQL%%\?*}" # libpq refuses Prisma's ?schema=
# The password travels to psql in its environment, never on its command line,
# where `ps` shows it to every local user for as long as the query runs.
DATABASE_PASSWORD_PSQL=""
if [[ "$DATABASE_URL_PSQL" =~ ^([a-z]+://[^:/@]+):([^@]*)@(.*)$ ]]; then
  DATABASE_PASSWORD_PSQL="${BASH_REMATCH[2]}"
  DATABASE_URL_PSQL="${BASH_REMATCH[1]}@${BASH_REMATCH[3]}"
  if [[ "$DATABASE_PASSWORD_PSQL" == *%* ]]; then # percent-encoded in the URL
    DATABASE_PASSWORD_PSQL="$(printf '%b' "${DATABASE_PASSWORD_PSQL//%/\\x}")"
  fi
fi

# The example password is public, in .env.example. A warning and not a
# refusal: the database listens on loopback only, and a deploy blocked by a
# credential would stop the fix for it as well. Compared, never printed.
example_database_password() {
  local url
  url="$(grep -m1 '^DATABASE_URL=' "$ROOT_DIR/.env.example" 2>/dev/null | cut -d= -f2- || true)"
  [[ "$url" =~ ^[a-z]+://[^:/@]+:([^@]*)@ ]] && printf '%s' "${BASH_REMATCH[1]}"
}
warn_on_example_database_password() {
  if [ -n "$DATABASE_PASSWORD_PSQL" ] && [ "$DATABASE_PASSWORD_PSQL" = "$(example_database_password || true)" ]; then
    warn "The database still uses the example password from .env.example."
    info "Rotate it: ALTER ROLE with a new password, then DATABASE_URL and POSTGRES_PASSWORD in .env, then restart the four units."
  fi
}

refuse_while_ai_runs_active() {
  local runs
  [ -n "$DATABASE_URL_PSQL" ] || fail "No DATABASE_URL in .env — cannot check for active AI runs" \
    "The deploy refuses rather than guess that nothing is running."
  runs=$(PGPASSWORD="$DATABASE_PASSWORD_PSQL" psql "$DATABASE_URL_PSQL" -XAtq -v ON_ERROR_STOP=1 -F ' | ' -c "
    SELECT id, status, model, to_char(\"createdAt\" AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') || ' UTC'
      FROM ai_run
     WHERE (status = 'RUNNING'
            AND COALESCE(\"heartbeatAt\", \"startedAt\", \"createdAt\") > now() - interval '60 seconds')
        OR (status = 'PENDING' AND \"createdAt\" > now() - interval '5 minutes')
     ORDER BY \"createdAt\"") \
    || fail "Could not ask the database for active AI runs" \
      "The deploy refuses rather than guess that nothing is running. Nothing has been touched by this check."
  if [ -n "$runs" ]; then
    printf '%s\n' "$runs" | while IFS= read -r line; do info "$line"; done
    fail "An AI run is active — $1" \
      "Wait until it has finished (or cancel it in the chat), then run the deploy again."
  fi
  ok "No active AI run."
}

printf '%beXocortex deploy%b — started %s\n' "$BOLD" "$NC" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# One deploy at a time (issue #422). Two at once would build into the same
# directories, and the second's review gate could take the first's for
# leftovers. The lock lives outside the repository and goes with the process.
DEPLOY_LOCK_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/exocortex"
mkdir -p "$DEPLOY_LOCK_DIR"
exec 9>"$DEPLOY_LOCK_DIR/deploy.lock"
flock -n 9 || fail "Another deploy is running on this host" \
  "Wait for it to finish, then start this one again. If none is running, fuser -v $DEPLOY_LOCK_DIR/deploy.lock names what holds the lock."

step "Step 0 — active AI runs"
refuse_while_ai_runs_active "nothing was built and nothing was touched"
warn_on_example_database_password

# --- 1. Where we are ---------------------------------------------------------
step "Step 1 — the commit being rolled out"
HEAD_SHA="$(git rev-parse HEAD)"
SHORT="$(git rev-parse --short HEAD)"
info "HEAD $SHORT — $(git log -1 --format=%s)"

# Being ahead of origin is the normal case: this repository's order is "first
# live, then pushed" (issue #422), and the push hook refuses master until this
# deploy has reported the commit live. Being behind is not.
if git remote get-url origin >/dev/null 2>&1; then
  if git fetch --quiet origin master 2>/dev/null; then
    AHEAD=$(git rev-list --count origin/master..HEAD)
    BEHIND=$(git rev-list --count HEAD..origin/master)
    if [ "$BEHIND" -gt 0 ]; then
      fail "origin/master has $BEHIND commit(s) this checkout does not" \
           "Someone else pushed, or this checkout was reset. Reconcile before rolling out -- deploying now would take those commits back off the deployment."
    fi
    if [ "$AHEAD" -gt 0 ]; then
      info "$AHEAD commit(s) not pushed yet. Push them once this deploy reports them live."
    fi
    ok "Nothing on origin/master that this checkout lacks."
  else
    warn "Could not reach origin. Rolling out the local HEAD without checking it against the remote."
  fi
fi

# The CI runs what this deploy does not: `build.sh --full-tests`, so the
# integration tests and the styleguide gate. Its verdict is shown here because
# for three weeks it was shown nowhere (issue #192). A warning, not a refusal:
# an escape hatch for emergencies would become the habit, and
# `exocortex-ci-watch.timer` reports a red master over Telegram anyway.
# The `|| CI_STATUS=$?` is what keeps `set -e` from ending the deploy on "red".
CI_STATUS=0
CI_REPORT="$(bash deploy/ci-status.sh 2>&1)" || CI_STATUS=$?
case $CI_STATUS in
  0) ok "$(head -n 1 <<< "$CI_REPORT")" ;;
  1)
    warn "$(head -n 1 <<< "$CI_REPORT")"
    tail -n +2 <<< "$CI_REPORT" | while IFS= read -r line; do warn "$line"; done
    warn "This deploy runs build.sh without --full-tests and will not see that. Look at the run before going on."
    ;;
  *) warn "CI result unknown: $(head -n 1 <<< "$CI_REPORT")" ;;
esac

# The marker counts only as a full commit name this repository has (the same
# check scripts/review.mjs makes): it decides which review gate runs.
if [ -f "$MARKER" ]; then
  PREVIOUS="$(tr -d '[:space:]' < "$MARKER")"
  if [[ "$PREVIOUS" =~ ^[0-9a-f]{40}$ ]] && git cat-file -e "${PREVIOUS}^{commit}" 2>/dev/null; then
    if [ "$PREVIOUS" = "$HEAD_SHA" ]; then
      info "Already the deployed commit. Continuing anyway -- a re-run is how a half-finished deploy is finished."
    else
      info "Live now: ${PREVIOUS:0:8} ($(git rev-list --count "$PREVIOUS..HEAD") commit(s) behind HEAD)"
    fi
  else
    PREVIOUS=""
    warn "The deploy marker is not a full commit name this repository has. Treating everything as changed."
  fi
else
  PREVIOUS=""
  warn "No deploy marker yet. Treating everything as changed."
fi

# The push hook (issue #422, S2): core.hooksPath of this clone names the
# directory step 5g installs it into, and nothing else does. Read here, before
# the build, so a setting somebody changed stops the deploy before anything is
# touched; written only in step 5g. Every scope counts (system, global, this
# clone, includes): a second value anywhere is a change too.
# >>> push hook setting (scripts/pre-push-hook.test.ts runs this part on its own)
# Leaves `ours`, `unset` or `other` in PUSH_HOOK_SETTING, and in
# PUSH_HOOK_VALUES what git reads.
push_hook_setting() {
  PUSH_HOOK_VALUES="$(git config --get-all core.hooksPath 2>/dev/null || true)"
  if [ -z "$PUSH_HOOK_VALUES" ]; then
    PUSH_HOOK_SETTING=unset
  elif [ "$PUSH_HOOK_VALUES" = "$PUSH_HOOKS_DIR" ]; then
    PUSH_HOOK_SETTING=ours
  else
    PUSH_HOOK_SETTING=other
  fi
}
refuse_other_push_hook_setting() {
  [ "$PUSH_HOOK_SETTING" != other ] && return 0
  fail "core.hooksPath is not what this deploy sets — $1" \
    "It reads '$(printf '%s' "$PUSH_HOOK_VALUES" | tr '\n' ' ')', expected only $PUSH_HOOKS_DIR. Somebody changed it, which switches the push hook off or swaps it. 'git config --show-origin --get-all core.hooksPath' says where; Johanna removes it there by hand, and the next deploy sets it again."
}
# <<< push hook setting
push_hook_setting
refuse_other_push_hook_setting "nothing was built and nothing was touched"
if [ "$PUSH_HOOK_SETTING" = ours ]; then
  ok "core.hooksPath names the push hook."
elif [ -n "$PREVIOUS" ] && git cat-file -e "$PREVIOUS:deploy/git-hooks/pre-push" 2>/dev/null; then
  warn "core.hooksPath is not set although the live commit installs the push hook. Step 5g sets it again."
else
  info "core.hooksPath is not set yet: step 5g sets it."
fi

# Did `path` change since the deployed commit? Unknown history answers yes: the
# expensive branch is the safe one for every caller below.
changed_since_deploy() {
  [ -z "$PREVIOUS" ] && return 0
  ! git diff --quiet "$PREVIOUS" HEAD -- "$1"
}

# --- 2. Validate and build ---------------------------------------------------
step "Step 2 — build.sh"
info "Working tree, headroom, install, Prisma client, hard gates, build, soft checks"
# Never the security lab: it would run beside a rollout (ADR-133).
EXOCORTEX_SECURITY_LAB=0 bash scripts/build.sh ${BUILD_ARGS[@]+"${BUILD_ARGS[@]}"} || fail "build.sh is red — nothing was touched" \
  "The output above says which step. No service has been restarted and no migration has run."
ok "Commit validated and built."

# --- 2b. Review --------------------------------------------------------------
# Issue #422. Nothing goes live that a separate Claude process, without the
# author's context, has not read and approved: `git diff <live commit> HEAD`.
# After the build, so no reviewer reads code that does not build; before
# anything on the live system changes. The verdict is bound to the live
# commit, HEAD's tree and the commit messages and kept outside the repository,
# so a re-run of the same change (a deploy that failed further down) asks
# nobody again. `scripts/review.mjs` says what it decided and why; the
# emergency switch is EXOCORTEX_REVIEW_BYPASS="<reason>", recorded and
# reported.
#
# Which gate judges is decided here, from the marker alone: when the live
# commit (PREVIOUS, step 1) has `scripts/review.mjs`, its `scripts/` and
# `deploy/` are taken out of it into a directory of their own and the gate
# runs from there, template included. The gate's code and instructions are
# then the live ones; a change to the gate takes effect one deploy later.
# This commit's gate runs whenever the live commit offers none: while it
# has no gate (the first deploy with this step), and also when the marker is
# missing or names no commit here. The gate then refuses for want of a base
# unless one is named by hand, but that refusal is this commit's own code.
#
# What this cannot hold on its own: the gate trusts files and environment
# variables the deploying user can write, and code of the commit being rolled
# out runs as that user before it (this script, and the build). S2 and S3 of
# issue #422 close that for agents; the live template tells the reviewer that
# any change here or to the gate is security-critical.
#
# The gate is told which commit this deploy is rolling out (HEAD_SHA from
# step 1) and gives no verdict for another one. And because what was reviewed
# and what goes live must stay the same thing, every step that changes the
# live system from here on first asks again that HEAD is still that commit
# and the tree still clean (`refuse_if_moved`).
step "Step 2b — review"
# >>> review gate launcher (scripts/review.test.ts runs this part on its own)
REVIEW_COPY=""
# Removes the directory run_review_gate made with mktemp, and nothing else:
# a path that is not under the temporary directory with the gate's prefix, or
# that is a link, is left alone.
remove_review_copy() {
  local copy="$REVIEW_COPY" temporary="${TMPDIR:-/tmp}"
  REVIEW_COPY=""
  [ -n "$copy" ] || return 0
  case "$copy" in
    "${temporary%/}"/exocortex-review-gate-?*) ;;
    *) warn "Left $copy alone: not the review gate's copy."; return 0 ;;
  esac
  if [ -d "$copy" ] && [ ! -L "$copy" ]; then
    rm -r -- "$copy"
  fi
}
# Runs the review gate, as the live commit has it when it has one, and leaves
# its exit status in REVIEW_STATUS.
run_review_gate() {
  local gate="scripts/review.mjs" made parts temporary
  REVIEW_STATUS=0
  if [ -n "$PREVIOUS" ] && git cat-file -e "$PREVIOUS:scripts/review.mjs" 2>/dev/null; then
    temporary="${TMPDIR:-/tmp}"
    if ! made="$(mktemp -d "${temporary%/}/exocortex-review-gate-XXXXXXXX")"; then
      warn "Could not make a directory for the live commit's review gate."
      REVIEW_STATUS=2
      return 0
    fi
    REVIEW_COPY="$made"
    trap remove_review_copy EXIT
    parts=(scripts)
    if git cat-file -e "$PREVIOUS:deploy" 2>/dev/null; then parts+=(deploy); fi
    if ! git -c core.hooksPath=/dev/null archive --format=tar "$PREVIOUS" "${parts[@]}" \
        | tar -x -C "$REVIEW_COPY"; then
      warn "Could not take the review gate out of the live commit ${PREVIOUS:0:8}."
      remove_review_copy
      trap - EXIT
      REVIEW_STATUS=2
      return 0
    fi
    gate="$REVIEW_COPY/scripts/review.mjs"
    info "The review gate runs as the live commit ${PREVIOUS:0:8} has it."
  else
    info "The live commit has no review gate yet: it runs as this commit has it."
  fi
  EXOCORTEX_REVIEW_HEAD="$HEAD_SHA" node "$gate" || REVIEW_STATUS=$?
  remove_review_copy
  trap - EXIT
}
# <<< review gate launcher
run_review_gate
case $REVIEW_STATUS in
  0) ;;
  1) fail "The reviewer asked for changes — nothing was touched" \
       "The findings are above. No migration has run and no service has been restarted." ;;
  *) fail "No review verdict — nothing was touched" \
       "The reason is above. Without an approval nothing goes live; no migration has run and no service has been restarted." ;;
esac

# What was built and reviewed is HEAD_SHA with a clean tree. Anything else is
# a different deploy. Ignored files are not covered: build output in `dist/`,
# `.next` and `packages/sandbox/dist` is not in `git status`, so this cannot
# see it rewritten. The deploy lock at the top keeps a second deploy from doing
# that; a build started by hand beside a deploy still could.
refuse_if_moved() {
  local now dirty
  now="$(git rev-parse HEAD)"
  [ "$now" = "$HEAD_SHA" ] || fail "HEAD moved to ${now:0:8} after ${HEAD_SHA:0:8} was built and reviewed — $1" \
    "Something committed or checked out while the deploy ran. Start it again."
  dirty="$(git status --porcelain)"
  [ -z "$dirty" ] || fail "The working tree changed after it was built and reviewed — $1" \
    "Files on disk are no longer the reviewed commit. Put them back or commit them, then start again."
}
refuse_if_moved "nothing was touched"

if [ "$DRY_RUN" -eq 1 ]; then
  step "Dry run"
  ok "Stopping here. Everything from this point changes the running system."
  exit 0
fi

# --- 2c. This host's units and nginx configuration ---------------------------
# The files under deploy/systemd and deploy/nginx are templates (issue #417).
# What they are filled with -- the repository's place, its owner, the host name
# in APP_URL -- is read from the installation itself, so there is nothing to
# configure. Before the migrations, so a value or a placeholder that does not
# fit stops the deploy while nothing on the live system has changed.
step "Step 2c — units and nginx for this host"
RENDERED_DIR=$(mktemp -d)
# Called again right before each step that installs one of these files as root,
# so what is installed comes from the tree `refuse_if_moved` has just checked.
render_for_this_host() {
  node scripts/render-deploy.mjs --out "$RENDERED_DIR" \
    || fail "The units and the nginx configuration could not be filled in" "$1 See: node scripts/render-deploy.mjs --show"
}
render_for_this_host "Nothing has been changed."
ok "Filled in for this host."

# --- 3. Migrations -----------------------------------------------------------
# `migrate status` first, so what is about to be applied is on screen before it
# is applied. Never `migrate dev` against this database: it offers a reset when
# it sees drift, and the drift it sees here is the search index it cannot model.
step "Step 3 — database migrations"
refuse_while_ai_runs_active "the build is done, but nothing on the live system was touched"
refuse_if_moved "the build is done, but nothing on the live system was touched"
if ! pnpm --filter @exocortex/database exec prisma migrate status; then
  info 'migrate status exits non-zero whenever migrations are pending, which is the normal case here.'
fi
pnpm db:migrate || fail "Migration failed" \
  "The old code is still running and still serving. Read the error before restarting anything."
ok "Database migrated."

# --- 4. Model registry -------------------------------------------------------
# Idempotent (upsert by slug, re-wires the vision companions), but it is a write
# against the live database, so it only runs when its own seed changed.
step "Step 4 — model registry"
refuse_if_moved "the steps above ran; this one and everything after it did not"
if changed_since_deploy 'packages/database/prisma/seed-ai-models.ts'; then
  pnpm --filter @exocortex/database db:seed:ai-models \
    || fail "Seeding the model registry failed"
  ok "Model registry seeded."
else
  info "seed-ai-models.ts unchanged — skipped."
fi

# --- 5. nginx ----------------------------------------------------------------
step "Step 5 — nginx"
refuse_if_moved "the steps above ran; this one and everything after it did not"
render_for_this_host "The steps above ran; this one and everything after it did not."
NGINX_SRC="$RENDERED_DIR/nginx/exocortex.conf"
NGINX_DST="/etc/nginx/sites-available/exocortex"
# The second question repeats a reload that failed: by then the installed file
# is already the new one, and only the marker, not yet moved, still says so.
if ! sudo diff -q "$NGINX_SRC" "$NGINX_DST" >/dev/null 2>&1 \
  || changed_since_deploy 'deploy/nginx/exocortex.conf'; then
  # `nginx -t` can only test what is installed, so the new file has to go in
  # before it can be judged. The backup is what makes that safe: a rejected
  # configuration is put back immediately, because otherwise sites-available
  # would hold a broken file that the next reload -- for any reason, days later
  # -- would trip over.
  BACKUP=$(mktemp)
  sudo cp "$NGINX_DST" "$BACKUP" 2>/dev/null || true
  sudo cp "$NGINX_SRC" "$NGINX_DST"
  if ! sudo nginx -t; then
    sudo cp "$BACKUP" "$NGINX_DST"
    rm -f "$BACKUP"
    fail "nginx rejected the configuration" \
      "The previously installed file has been put back and nginx was never reloaded, so the site is still up on the old configuration. Fix deploy/nginx/exocortex.conf and re-run."
  fi
  rm -f "$BACKUP"
  sudo systemctl reload nginx
  ok "nginx configuration installed and reloaded."
else
  info "Configuration unchanged and identical to the installed one — skipped."
fi

# --- 5b. Module graph --------------------------------------------------------
# The API's dependency injection, resolved once before any unit is touched.
#
# `app.module.integration.test.ts` exists for exactly one failure and says so in its own
# doc comment: a module that injects `OutboxService` without listing it among
# its providers compiles, type-checks and passes every unit test, and then
# refuses to boot. But it needs Redis and Postgres, so it is not in build.sh's
# default set -- which is how issue #83 shipped a green build and a dead API.
# Here is still before the restart.
#
# It runs on a throwaway stack of its own rather than against the deployment
# (issue #94). What it needs is *a* database, not *the* database: everything
# else about the configuration is still the real one, and compiling the graph
# no longer has Better Auth write its OAuth resource rows into production on
# every deploy.
step "Step 5b — the API's module graph"
bash scripts/test-integration.sh --run 'pnpm --filter @exocortex/api exec vitest run src/app.module.integration.test.ts'   || fail "The API cannot construct its module graph"      "A provider is missing from a module, or a module is not imported. Nothing has been restarted; the deployment is still on the previous build."
ok "Every provider of every module resolves."

# --- 5c. Web release ---------------------------------------------------------
# The web unit does not serve `apps/web/.next` (issue #130). `next build`
# rewrites that directory in place for minutes, and a server reading it
# meanwhile hands out pages whose stylesheets are already gone. The unit
# serves `.next-live` instead, a symlink to a finished copy under
# `.next-releases/`. This step makes the copy; step 6 turns the symlink just
# before it restarts the unit, so the switch is one rename and the running
# server never sees a half-written build. A build that failed never got here,
# and the previous release keeps serving.
#
# `cache/` stays behind: it is the build's incremental cache, three quarters of
# a gigabyte that `next start` does not read.
step "Step 5c — web release"
refuse_if_moved "the steps above ran; this one and everything after it did not"
WEB_DIR="$ROOT_DIR/apps/web"
RELEASES_DIR="$WEB_DIR/.next-releases"
LIVE_LINK="$WEB_DIR/.next-live"
KEEP_RELEASES=3
[ -f "$WEB_DIR/.next/BUILD_ID" ] || fail "apps/web/.next has no BUILD_ID" \
  "build.sh reported green but left no web build behind. Nothing has been restarted."
RELEASE="$(date -u +%Y%m%dT%H%M%SZ)-$SHORT"
mkdir -p "$RELEASES_DIR"
# Copied under a temporary name and renamed when complete, so a release
# directory that exists is always a whole one.
rsync -a --delete --exclude '/cache/' "$WEB_DIR/.next/" "$RELEASES_DIR/$RELEASE.partial/" \
  || fail "Copying the web build into a release failed" "Nothing has been restarted."

# The build's symlinks point back into the repository with *relative* paths:
# Turbopack writes `.next/node_modules/<package>-<hash>` as
# `../../../../node_modules/.pnpm/...` for every package it keeps external to
# the server bundle (prosemirror-tables, so far). A release sits one directory
# deeper than `.next`, so a verbatim copy of that link points into nothing,
# and every server render that imports the package fails with
# ERR_MODULE_NOT_FOUND -- which is what every release did from #130 until this
# step existed. Each link is therefore set again to the target it has in
# `.next`, recomputed relative to where the copy lives.
#
# Relinked rather than copied as files (`rsync --copy-unsafe-links`): Node
# resolves a package's own imports from its real path, and only the real path
# inside `.pnpm` has the package's dependencies beside it.
relink_release_symlinks() {
  local release_dir="$1" link rel source_target dest_dir
  while IFS= read -r -d '' link; do
    rel="${link#"$release_dir"/}"
    source_target="$(readlink -f "$WEB_DIR/.next/$rel" || true)"
    [ -n "$source_target" ] && [ -e "$source_target" ] || return 1
    dest_dir="$(dirname "$link")"
    ln -sfn "$(realpath --relative-to="$dest_dir" "$source_target")" "$link" || return 1
  done < <(find "$release_dir" -type l -print0)
}
relink_release_symlinks "$RELEASES_DIR/$RELEASE.partial" \
  || fail "A symlink in the web build points nowhere, even in apps/web/.next" \
    "Nothing has been restarted. Check: find apps/web/.next -xtype l"
# And proven, not assumed: a release with a dangling link never goes live.
DANGLING="$(find "$RELEASES_DIR/$RELEASE.partial" -xtype l)"
[ -z "$DANGLING" ] || fail "The staged web release has symlinks that point nowhere" \
  "Nothing has been restarted. Links: $(echo "$DANGLING" | tr '\n' ' ')"
mv "$RELEASES_DIR/$RELEASE.partial" "$RELEASES_DIR/$RELEASE"
PREVIOUS_RELEASE="$(readlink "$LIVE_LINK" 2>/dev/null || true)"
ok "Release $RELEASE staged ($(du -sh "$RELEASES_DIR/$RELEASE" | cut -f1))."

# Point `.next-live` at a release with one rename(2): `ln -sfn` alone unlinks
# and recreates, which leaves an instant without the link.
switch_web_release() {
  ln -sfn ".next-releases/$1" "$LIVE_LINK.next"
  mv -Tf "$LIVE_LINK.next" "$LIVE_LINK"
}

# --- 5d. systemd units -------------------------------------------------------
# The four service units are installed from the repository, the way nginx is:
# the web unit's EXOCORTEX_WEB_DIST_DIR is what makes the release above the
# thing it serves, so a unit that lagged behind would quietly keep serving the
# directory the next build writes into. `daemon-reload` restarts nothing; the
# restart below is what takes the new definition into use.
step "Step 5d — systemd units"
refuse_if_moved "the steps above ran; this one and everything after it did not"
render_for_this_host "The steps above ran; this one and everything after it did not."
UNITS_CHANGED=0
for unit in "${UNITS[@]}"; do
  if ! sudo diff -q "$RENDERED_DIR/systemd/$unit.service" "/etc/systemd/system/$unit.service" >/dev/null 2>&1; then
    sudo cp "$RENDERED_DIR/systemd/$unit.service" "/etc/systemd/system/$unit.service"
    info "$unit.service installed"
    UNITS_CHANGED=1
  fi
done
if [ "$UNITS_CHANGED" -eq 1 ]; then
  sudo systemctl daemon-reload
  ok "Unit definitions installed and reloaded."
else
  info "All four identical to the installed ones — skipped."
fi

# --- 5e. The container broker ------------------------------------------------
# Issue #183. The four units above hide the Docker socket; LaTeX builds go to
# `exocortex-sandbox` instead, which runs as its own system user from a
# root-owned copy of `packages/sandbox/dist`. Not from the repository: the
# repository is writable by the processes the broker protects against, and a
# file they could edit would run with the Docker socket at the next restart.
#
# Runs before step 6 on purpose: the worker that restarts there can no longer
# reach Docker, so its broker has to be listening already.
step "Step 5e — container broker"
refuse_if_moved "the steps above ran; this one and everything after it did not"
render_for_this_host "The steps above ran; this one and everything after it did not."
SANDBOX_USER=exocortex-sandbox
SANDBOX_DIR=/usr/local/lib/exocortex-sandbox
if ! getent passwd "$SANDBOX_USER" >/dev/null; then
  sudo useradd --system --user-group --no-create-home --home-dir /nonexistent \
    --shell /usr/sbin/nologin "$SANDBOX_USER" || fail "Could not create the $SANDBOX_USER user"
  info "System user $SANDBOX_USER created."
fi
SANDBOX_CHANGED=0
sudo install -d -o root -g root -m 0755 "$SANDBOX_DIR"
for file in packages/sandbox/dist/*.js; do
  target="$SANDBOX_DIR/$(basename "$file")"
  if ! sudo cmp -s "$file" "$target"; then
    sudo install -o root -g root -m 0644 "$file" "$target"
    SANDBOX_CHANGED=1
  fi
done
for unit in exocortex-sandbox.socket exocortex-sandbox.service; do
  if ! sudo diff -q "$RENDERED_DIR/systemd/$unit" "/etc/systemd/system/$unit" >/dev/null 2>&1; then
    sudo cp "$RENDERED_DIR/systemd/$unit" "/etc/systemd/system/$unit"
    info "$unit installed"
    SANDBOX_CHANGED=1
  fi
done
[ "$SANDBOX_CHANGED" -eq 1 ] && sudo systemctl daemon-reload
sudo systemctl enable --quiet exocortex-sandbox.socket exocortex-sandbox.service
sudo systemctl start exocortex-sandbox.socket || fail "exocortex-sandbox.socket did not start" \
  "Check: journalctl -u exocortex-sandbox.socket -n 50 --no-pager"
if [ "$SANDBOX_CHANGED" -eq 1 ]; then
  # A build still running in the old broker is killed here, the way a worker
  # restart below would kill it anyway; the build row records the cancel.
  sudo systemctl restart exocortex-sandbox.service || fail "exocortex-sandbox did not restart" \
    "Check: journalctl -u exocortex-sandbox -n 50 --no-pager"
  ok "Broker installed and restarted."
else
  sudo systemctl start exocortex-sandbox.service || fail "exocortex-sandbox did not start" \
    "Check: journalctl -u exocortex-sandbox -n 50 --no-pager"
  info "Broker unchanged — skipped."
fi
# The image Python runs in (issue #209, ADR-144), pinned by digest in the
# broker's own policy. The broker never pulls, so it is fetched here. Without
# it `exo_code_execute` answers that Python is not available and nothing else
# is affected, which is why a failed pull is a warning and not a stop.
CODE_IMAGE=$(node -e 'process.stdout.write(require("./packages/sandbox/dist/policy.js").CODE_IMAGE)')
if ! docker image inspect "$CODE_IMAGE" >/dev/null 2>&1; then
  docker pull --quiet "$CODE_IMAGE" >/dev/null \
    && info "Python image for the code sandbox pulled." \
    || warn "Could not pull $CODE_IMAGE; the assistant cannot run Python until it is there."
fi

# --- 5f. The Claude Code guard -----------------------------------------------
# Issues #422 and #419. Every Claude Code session on this host, and every
# subagent of one, asks `deploy/claude-guard/` before a shell command
# or a file write: no way round this script's review gate or the push order,
# no root command that names the gate (and no root in a subagent), no pkill by
# pattern, no wait without a limit, no `rm -r` of a variable. It is named in Claude Code's managed settings, which a user's own
# settings can neither override nor switch off, and it runs from a root-owned
# copy outside the repository, for the reason the broker above does: a file
# the agents it governs could edit would not govern them.
#
# The installed copy is tried on one refused and one allowed command before
# the managed settings name it, so a copy that cannot start is never what
# every session runs. The managed settings block a tool call when the hook
# fails or times out (`onFailure: "block"`).
step "Step 5f — Claude Code guard"
refuse_if_moved "the steps above ran; this one and everything after it did not"
GUARD_DIR=/usr/local/lib/exocortex-claude-guard
GUARD_SOURCE_DIR=deploy/claude-guard
MANAGED_DIR=/etc/claude-code
MANAGED_SOURCE=deploy/claude-guard/managed-settings.json
MANAGED_FILE=/etc/claude-code/managed-settings.json
NODE_BIN=/usr/bin/node
[ "$(stat -c '%U %a' "$NODE_BIN")" = "root 755" ] || fail "$NODE_BIN is not a root-owned program" \
  "The managed settings run the guard with it. Nothing about the guard was changed."
"$NODE_BIN" -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$MANAGED_SOURCE" \
  || fail "$MANAGED_SOURCE is not valid JSON" "Claude Code refuses to start on a managed settings file it cannot parse. Nothing about the guard was changed."
GUARD_CHANGED=0
# Each version of the guard is a directory of its own under releases/, named
# by the hash of its files, and `current` points at the one in use. A new
# one is written and tried in its own directory first; only then does
# `current` move, with one rename(2), so no session ever runs a half-copied
# or untested guard. The previous release stays, so a switch back is one
# link; older ones go.
GUARD_RELEASES="$GUARD_DIR/releases"
GUARD_CURRENT="$GUARD_DIR/current"
# Names and contents both, so a renamed module is a new release.
GUARD_ID="$(cd "$GUARD_SOURCE_DIR" && sha256sum -- *.mjs | sha256sum | cut -c1-16)"
GUARD_RELEASE="$GUARD_RELEASES/$GUARD_ID"
sudo install -d -o root -g root -m 0755 "$GUARD_DIR" "$GUARD_RELEASES"
PREVIOUS_GUARD="$(readlink "$GUARD_CURRENT" 2>/dev/null || true)"
PREVIOUS_GUARD="${PREVIOUS_GUARD#releases/}"
if [ ! -d "$GUARD_RELEASE" ]; then
  sudo rm -rf -- "${GUARD_RELEASE:?}.partial"
  sudo install -d -o root -g root -m 0755 "$GUARD_RELEASE.partial"
  for file in "$GUARD_SOURCE_DIR"/*.mjs; do
    sudo install -o root -g root -m 0644 "$file" "$GUARD_RELEASE.partial/$(basename "$file")"
  done
  sudo mv -T "$GUARD_RELEASE.partial" "$GUARD_RELEASE"
fi
diff -rq -x managed-settings.json "$GUARD_SOURCE_DIR" "$GUARD_RELEASE" >/dev/null \
  || fail "The guard release $GUARD_ID differs from this commit's files" "Check: diff -r $GUARD_SOURCE_DIR $GUARD_RELEASE"
guard_answer() {
  printf '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"%s"},"cwd":"%s"}' "$2" "$ROOT_DIR" \
    | "$NODE_BIN" "$1/guard.mjs"
}
DENIED="$(guard_answer "$GUARD_RELEASE" 'pkill -f exocortex-guard-self-test')" || DENIED=""
PASSED="$(guard_answer "$GUARD_RELEASE" 'git status')" || PASSED="failed"
[[ "$DENIED" == *'"permissionDecision":"deny"'* ]] && [ -z "$PASSED" ] || fail "The new guard does not answer as it should" \
  "Refused command answered: ${DENIED:-<nothing>}; allowed command answered: ${PASSED:-<nothing>}. Sessions still run the previous guard."
if [ "$(readlink "$GUARD_CURRENT" 2>/dev/null)" != "releases/$GUARD_ID" ]; then
  sudo ln -sfn "releases/$GUARD_ID" "$GUARD_CURRENT.next"
  sudo mv -T "$GUARD_CURRENT.next" "$GUARD_CURRENT"
  GUARD_CHANGED=1
fi
SETTINGS_NAMED_CURRENT=0
grep -q "$GUARD_CURRENT/guard.mjs" "$MANAGED_FILE" 2>/dev/null && SETTINGS_NAMED_CURRENT=1
sudo install -d -o root -g root -m 0755 "$MANAGED_DIR"
if ! sudo cmp -s "$MANAGED_SOURCE" "$MANAGED_FILE"; then
  sudo install -o root -g root -m 0644 "$MANAGED_SOURCE" "$MANAGED_FILE"
  GUARD_CHANGED=1
fi
# The modules the first version installed straight into the directory go
# one deploy after the managed settings first named `current`, so a session
# that has not reloaded them yet still finds its guard. Releases older than
# the previous one go when `current` moves, and only then: on a deploy that
# leaves the guard as it is, the release before it stays the previous one.
for file in "$GUARD_DIR"/*.mjs; do
  [ -e "$file" ] && [ "$SETTINGS_NAMED_CURRENT" -eq 1 ] || continue
  sudo rm -f -- "$file"
done
if [ "$PREVIOUS_GUARD" != "$GUARD_ID" ]; then
  for old in $(ls -1 "$GUARD_RELEASES"); do
    [ "$old" = "$GUARD_ID" ] || [ "$old" = "$PREVIOUS_GUARD" ] && continue
    sudo rm -rf -- "${GUARD_RELEASES:?}/$old"
  done
fi
# Proven, not assumed: whoever can write the guard, the settings or a
# directory above them can switch the guard off.
for path in "$MANAGED_FILE:644" "$GUARD_DIR:755" "$GUARD_RELEASES:755" "$GUARD_RELEASE:755" "$MANAGED_DIR:755" "$GUARD_RELEASE"/*.mjs; do
  file="${path%:*}"
  mode="644"
  [ "$file" = "$path" ] || mode="${path##*:}"
  actual="$(stat -c '%U:%G:%a' "$file")"
  [ "$actual" = "root:root:$mode" ] || fail "$file is $actual, expected root:root:$mode" \
    "An agent that can write it can switch the guard off. Restore it with this step."
done
[ "$(stat -c '%U:%G' "$GUARD_CURRENT")" = "root:root" ] && [ "$(readlink "$GUARD_CURRENT")" = "releases/$GUARD_ID" ] \
  || fail "$GUARD_CURRENT does not point at releases/$GUARD_ID as root's link" "Restore it with this step."
for dir in /usr/local/lib /usr/local /usr /etc /; do
  [ "$(stat -c '%U' "$dir")" = "root" ] && [ $(( 0$(stat -c '%a' "$dir") & 022 )) -eq 0 ] \
    || fail "$dir is not root-owned and closed to group and others" "Whoever can write it can replace the guard."
done
cmp -s "$MANAGED_SOURCE" "$MANAGED_FILE" && diff -rq -x managed-settings.json "$GUARD_SOURCE_DIR" "$GUARD_CURRENT/" >/dev/null \
  || fail "The guard in use differs from this commit's" "Check: diff -r $GUARD_SOURCE_DIR $GUARD_CURRENT/"
if [ "$GUARD_CHANGED" -eq 1 ]; then
  ok "Guard release $GUARD_ID in use; sessions pick the managed settings up when they change."
else
  info "Guard unchanged — skipped."
fi

# --- 5g. The push hook -------------------------------------------------------
# Issue #422, S2: first live, then pushed. `deploy/git-hooks/pre-push` refuses a
# push to master whose commit is not the live one or an ancestor of it, and a
# deletion of master; other branches and tags pass. It runs for every program
# that pushes from this clone, not only for Claude Code, because git runs it.
#
# Installed as root outside the repository, for the reason the guard is: what
# decides whether a push may go must not be a file the pusher can edit. So the
# hook in use is always the reviewed one of a live commit. A new copy is
# written beside the old one and asked about one push it must refuse and one
# it must let through before it takes the old one's name with a rename.
#
# core.hooksPath of this clone names the directory. Step 1 has already stopped
# a deploy whose setting names anything else; here an unset one is set, and
# the result is read back. The Claude Code guard refuses agents every way of
# changing either.
step "Step 5g — push hook"
refuse_if_moved "the steps above ran; this one and everything after it did not"
PUSH_HOOK_SOURCE=deploy/git-hooks/pre-push
PUSH_HOOK="$PUSH_HOOKS_DIR/pre-push"
PUSH_HOOK_CHANGED=0
# Asks a hook about two pushes: deleting master must be refused, a new branch
# let through. Neither needs the marker, so the answer does not depend on
# which commit is live.
try_push_hook() {
  local zero=0000000000000000000000000000000000000000
  if printf '(delete) %s refs/heads/master %s\n' "$zero" "$HEAD_SHA" \
      | "$1" origin "$ROOT_DIR" >/dev/null 2>&1; then
    return 1
  fi
  printf 'refs/heads/deploy-hook-probe %s refs/heads/deploy-hook-probe %s\n' "$HEAD_SHA" "$zero" \
    | "$1" origin "$ROOT_DIR" >/dev/null 2>&1
}
sudo install -d -o root -g root -m 0755 "$PUSH_HOOKS_DIR"
sudo rm -f -- "$PUSH_HOOK.next" # what an interrupted deploy left
if ! sudo cmp -s "$PUSH_HOOK_SOURCE" "$PUSH_HOOK"; then
  sudo install -o root -g root -m 0755 "$PUSH_HOOK_SOURCE" "$PUSH_HOOK.next"
  if ! try_push_hook "$PUSH_HOOK.next"; then
    sudo rm -f -- "$PUSH_HOOK.next"
    fail "The new push hook does not answer as it should" \
      "It let a deletion of master through or refused a new branch. The previous hook, if any, is still in use."
  fi
  sudo mv -T "$PUSH_HOOK.next" "$PUSH_HOOK"
  PUSH_HOOK_CHANGED=1
fi
push_hook_setting
refuse_other_push_hook_setting "the steps above ran; the push hook is installed, but this step and everything after it did not run"
if [ "$PUSH_HOOK_SETTING" = unset ]; then
  git config --local core.hooksPath "$PUSH_HOOKS_DIR"
  PUSH_HOOK_CHANGED=1
  push_hook_setting
fi
[ "$PUSH_HOOK_SETTING" = ours ] || fail "core.hooksPath does not name $PUSH_HOOKS_DIR after setting it" \
  "Check: git config --show-origin --get-all core.hooksPath"
# Proven, not assumed: the directory holds the hook and nothing else, both
# root's, and the hook is this commit's.
[ "$(stat -c '%U:%G:%a' "$PUSH_HOOKS_DIR")" = "root:root:755" ] \
  && [ "$(stat -c '%U:%G:%a' "$PUSH_HOOK")" = "root:root:755" ] \
  || fail "$PUSH_HOOKS_DIR or its hook is not root:root with mode 755" \
    "Whoever can write it can switch the push hook off. Restore it with this step."
[ "$(ls -A "$PUSH_HOOKS_DIR")" = "pre-push" ] || fail "$PUSH_HOOKS_DIR holds more than the push hook" \
  "Git would run every hook in it. Check: ls -la $PUSH_HOOKS_DIR"
cmp -s "$PUSH_HOOK_SOURCE" "$PUSH_HOOK" || fail "The push hook in use differs from this commit's" \
  "Check: diff $PUSH_HOOK_SOURCE $PUSH_HOOK"
if [ "$PUSH_HOOK_CHANGED" -eq 1 ]; then
  ok "Push hook installed and named in core.hooksPath."
else
  info "Push hook unchanged — skipped."
fi

# --- 6. Restart --------------------------------------------------------------
# API first, because everything talks to it; web last, because it is what people
# have open. SIGTERM is a graceful shutdown everywhere (in-flight jobs finish,
# pending document stores are flushed) and every process reconnects, so the
# order is about shrinking the window in which a request meets a stale peer, not
# about correctness.
#
# Never `pkill -f`: a pattern like "node dist/main.js" matches the live services.
step "Step 6 — restart the four units"
refuse_while_ai_runs_active "migrations have run, but no unit was restarted and the old code is still serving"
refuse_if_moved "migrations have run, but no unit was restarted and the old code is still serving"
for unit in "${UNITS[@]}"; do
  info "$unit"
  [ "$unit" = "exocortex-web" ] && switch_web_release "$RELEASE"
  sudo systemctl restart "$unit" || fail "$unit did not restart" \
    "Check: journalctl -u $unit -n 50 --no-pager"
done
ok "All four restarted."

# The web unit answers on its own port. A release it cannot serve goes back to
# the previous one straight away, rather than leaving the site down until
# somebody reads this output.
#
# Two probes, because "answers" was not enough. `/anmelden` proves the process
# is up; it renders nothing of the application, so a release whose server
# render of the workspace failed on every request passed it for a day (the
# dangling symlink above). `/arbeitsbereich` renders the application shell on
# the server; without a session it redirects, and anything from 500 up means
# the render itself broke.
WEB_ORIGIN="http://127.0.0.1:3210"
WEB_READY=0
for attempt in $(seq 1 15); do
  if curl -fsS -o /dev/null --max-time 5 "$WEB_ORIGIN/anmelden" 2>/dev/null; then
    WEB_READY=1
    break
  fi
  sleep 2
done
if [ "$WEB_READY" -eq 1 ]; then
  SSR_STATUS="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$WEB_ORIGIN/arbeitsbereich" || echo 000)"
  if [ "$SSR_STATUS" -ge 500 ] || [ "$SSR_STATUS" = "000" ]; then
    WEB_READY=0
    info "GET /arbeitsbereich answered $SSR_STATUS: the server render fails"
  fi
fi
if [ "$WEB_READY" -ne 1 ]; then
  if [ -n "$PREVIOUS_RELEASE" ] && [ -d "$WEB_DIR/$PREVIOUS_RELEASE" ]; then
    switch_web_release "$(basename "$PREVIOUS_RELEASE")"
    sudo systemctl restart exocortex-web || true
    fail "The web unit did not answer on release $RELEASE" \
      "Switched back to $(basename "$PREVIOUS_RELEASE") and restarted it. Check: journalctl -u exocortex-web -n 50 --no-pager"
  fi
  fail "The web unit did not answer on release $RELEASE" \
    "There is no previous release to go back to. Check: journalctl -u exocortex-web -n 50 --no-pager"
fi
ok "Web serves release $RELEASE."

# --- 7. Readiness ------------------------------------------------------------
# Retried, because the API needs a moment and a single early probe would report
# a healthy deploy as broken. Reported per dependency: database, Redis, storage.
step "Step 7 — readiness"
READY=0
for attempt in $(seq 1 15); do
  BODY=$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null || true)
  if [ -n "$BODY" ] && [[ "$BODY" == *'"status":"ok"'* ]]; then
    info "$BODY"
    READY=1
    break
  fi
  [ "$attempt" -eq 1 ] || info "attempt $attempt/15 …"
  sleep 2
done
[ "$READY" -eq 1 ] || fail "The deployment did not become ready within 30 seconds" \
  "Last answer: ${BODY:-<none>}. Look at 'journalctl -u exocortex-api -n 50 --no-pager'. The marker was NOT written, so a re-run will do the whole thing again."

for unit in "${UNITS[@]}"; do
  state=$(systemctl is-active "$unit" || true)
  [ "$state" = "active" ] || fail "$unit is $state" "Check: journalctl -u $unit -n 50 --no-pager"
done
# Issue #184, ADR-082: the repository holds what this script later runs or
# installs as root, so none of the four may write to it. Read from the running
# units rather than from the files in deploy/, because the files are what this
# script trusts and the running definition is what a process gets.
for unit in "${UNITS[@]}"; do
  protect=$(systemctl show -p ProtectSystem --value "$unit")
  writable=$(systemctl show -p ReadWritePaths --value "$unit")
  [ "$protect" = "strict" ] && [ -z "$writable" ] || fail "$unit can write outside its private /tmp (ProtectSystem=$protect, ReadWritePaths=$writable)" \
    "A process there could edit scripts/deploy.sh or packages/sandbox/dist before the next deploy runs them as root. Restore the unit from deploy/systemd/."
  nnp=$(systemctl show -p NoNewPrivileges --value "$unit")
  [ "$nnp" = "yes" ] || fail "$unit may gain privileges (NoNewPrivileges=$nnp)" \
    "A process there could become another user through a setuid program. Restore the unit from deploy/systemd/."
done
state=$(systemctl is-active exocortex-sandbox.service || true)
[ "$state" = "active" ] || fail "exocortex-sandbox is $state" \
  "LaTeX builds cannot start without it. Check: journalctl -u exocortex-sandbox -n 50 --no-pager"
ok "Ready, and all four units active, with the container broker beside them."

# --- 8. Marker ---------------------------------------------------------------
# Last, and only here. A deploy that fell over halfway leaves no green marker
# behind, so the next run re-does everything rather than believing this one.
printf '%s' "$HEAD_SHA" > "$MARKER"
rm -rf -- "${RENDERED_DIR:?}"

# --- 9. Old web releases -----------------------------------------------------
# Only now, with the new release answering: the newest three stay, so there is
# always one to switch back to by hand, and the one being served is never
# removed whatever its age. Names start with a UTC timestamp, so sorting by
# name is sorting by age. A `.partial` is a copy an interrupted deploy left.
step "Step 9 — old web releases"
LIVE_NAME="$(basename "$(readlink "$LIVE_LINK")")"
rm -rf "$RELEASES_DIR"/*.partial
PRUNED=0
while read -r old; do
  [ -z "$old" ] || [ "$old" = "$LIVE_NAME" ] && continue
  rm -rf "${RELEASES_DIR:?}/$old"
  PRUNED=$((PRUNED + 1))
done < <(ls -1 "$RELEASES_DIR" | sort -r | tail -n +$((KEEP_RELEASES + 1)))
info "$PRUNED removed, kept: $(ls -1 "$RELEASES_DIR" | sort -r | tr '\n' ' ')"

step "Done"
ok "$SHORT is live. Finished $(date -u +%Y-%m-%dT%H:%M:%SZ)."
# The gate at the top keeps live runs out of a restart, so an
# `ai_run_abandoned` now is either a run that had already lost its worker
# (the reaper would have closed it anyway) or one that started in the seconds
# between the last check and the worker restart. Worth a look, not an alarm.
info "An ai_run_abandoned in the worker journal now is a run that was already dead, or one that started in the last seconds before the restart. Worth a look, not an alarm."
