#!/usr/bin/env bash
#
# The security lab (issue #181, ADR-133): start it, test it, take it apart.
#
#   pnpm security-lab:up       generate .env.lab, build the lab's web app if
#                              its source moved, start, migrate, seed
#   pnpm security-lab:test     re-seed, host checks, the suite, the report
#   pnpm security-lab:down     remove containers, networks, .env.lab, temp files
#   pnpm security-lab:reset    down, then up
#   pnpm security-lab:static   Semgrep and Trivy, without the lab (stage 2);
#                              --pr leaves the images out, --release requires them
#   pnpm security-lab:zap      OWASP ZAP against the running lab, passive
#                              (stage 3a); --active adds the active scanner and
#                              needs SECURITY_LAB_ZAP_ACTIVE=1 as well
#   pnpm security-lab:sandbox  #180 against the build's container broker, on
#                              the host and while the lab is down (stage 3b);
#                              --pr as in CI, --release requires the TeX images
#   pnpm security-lab:release  the release suite: static --release, sandbox
#                              --release, up, test, zap, down, and one report
#                              (stage 3b); --active as for zap
#   bash security-lab/scripts/lab.sh status
#
# Environment:
#   SECURITY_LAB_DOOR=1               publish the gateway on 127.0.0.1:39080
#   EXOCORTEX_LAB_MEMORY_MAX=3G       the budget the containers' limits must fit
#   SECURITY_LAB_ALLOW_LOW_MEMORY=1   start although the host has little free
#   SECURITY_LAB_IMAGES="a b"         the images `static` scans (default: below)
#   SECURITY_LAB_TRIVY_CACHE=<dir>    Trivy's database cache (~/.cache/…)
#   SECURITY_LAB_ZAP_ACTIVE=1         the confirmation `zap --active` asks for
#
# On the deployment host the lab never runs beside `scripts/build.sh` or
# `scripts/deploy.sh`: `up` refuses while either is running, unless it was
# started by build.sh itself (`--security-lab`), which runs it as its last step.

set -euo pipefail

LAB_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
ROOT_DIR=$(cd "$LAB_DIR/.." && pwd)
cd "$ROOT_DIR"

PROJECT=exocortex-lab
COMPOSE_FILE="$LAB_DIR/compose.yml"
ENV_FILE="$LAB_DIR/.env.lab"
STATE_DIR="$LAB_DIR/.lab"
PROBE_ENV="$STATE_DIR/probe.env"
REPORT_DIR="$LAB_DIR/reports"

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  GREEN='\033[32m'; RED='\033[31m'; YELLOW='\033[33m'; CYAN='\033[36m'; BOLD='\033[1m'; DIM='\033[2m'; NC='\033[0m'
else
  GREEN=''; RED=''; YELLOW=''; CYAN=''; BOLD=''; DIM=''; NC=''
fi
step() { printf '\n%b▸%b %b%s%b\n' "$CYAN" "$NC" "$BOLD" "$1" "$NC"; }
ok()   { printf '%b✓%b %s\n' "$GREEN" "$NC" "$1"; }
warn() { printf '%b⚠%b %s\n' "$YELLOW" "$NC" "$1" >&2; }
info() { printf '  %b%s%b\n' "$DIM" "$1" "$NC"; }
fail() {
  printf '%b✗%b %b%s%b\n' "$RED" "$NC" "$BOLD" "$1" "$NC" >&2
  [ -n "${2:-}" ] && printf '  %b→%b %s\n' "$YELLOW" "$NC" "$2" >&2
  exit 1
}

# Every compose call names the project, the file, the project directory and
# the env file explicitly: compose would otherwise look for a `.env` of its
# own, and the one file it must never pick up is the repository's.
compose() {
  local env_args=(--env-file "$ENV_FILE")
  [ -f "$PROBE_ENV" ] && env_args+=(--env-file "$PROBE_ENV")
  docker compose -p "$PROJECT" -f "$COMPOSE_FILE" --project-directory "$LAB_DIR" \
    "${env_args[@]}" "$@"
}

# A host-side Node step, inside the lab's memory budget (scripts/memory-scope.sh).
host_node() {
  bash "$ROOT_DIR/scripts/memory-scope.sh" lab "security lab: $1" -- node "${@:2}"
}

require_docker() {
  command -v docker >/dev/null 2>&1 || fail "Docker is required but was not found."
  docker info >/dev/null 2>&1 || fail "Docker is installed but not usable (daemon down, or no permission)."
}

# --- down -----------------------------------------------------------------------
# Converges from any state: a half-started lab, a killed run, nothing at all.
teardown() {
  if [ -f "$ENV_FILE" ]; then
    compose --profile tools --profile door --profile static --profile zap down -v --remove-orphans --timeout 10 >/dev/null 2>&1 || true
  else
    # Without the env file compose cannot interpolate the file; a placeholder
    # file with nothing in it is enough to let it remove what exists.
    mkdir -p "$STATE_DIR"
    : > "$STATE_DIR/empty.env"
    docker compose -p "$PROJECT" -f "$COMPOSE_FILE" --project-directory "$LAB_DIR" \
      --env-file "$STATE_DIR/empty.env" --profile tools --profile door --profile static --profile zap \
      down -v --remove-orphans --timeout 10 >/dev/null 2>&1 || true
  fi
  # Anything compose did not know about but carries the prefix: a container
  # left by `compose run` that was interrupted, say. Only our own names.
  local leftovers
  leftovers=$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")
  [ -n "$leftovers" ] && docker rm -f $leftovers >/dev/null 2>&1
  rm -f "$ENV_FILE"
  rm -rf "$STATE_DIR"
}

# What is left of the lab, one line per kind. Empty output means nothing.
remnants() {
  docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format 'container {{.Names}}'
  docker ps -a --filter "name=^${PROJECT}-" --format 'container {{.Names}}'
  docker network ls --filter "label=com.docker.compose.project=$PROJECT" --format 'network {{.Name}}'
  docker network ls --filter "name=^${PROJECT}_" --format 'network {{.Name}}'
  docker volume ls --filter "label=com.docker.compose.project=$PROJECT" --format 'volume {{.Name}}'
  docker volume ls --filter "name=^${PROJECT}_" --format 'volume {{.Name}}'
  [ -e "$ENV_FILE" ] && echo "file security-lab/.env.lab"
  [ -e "$STATE_DIR" ] && echo "directory security-lab/.lab"
  return 0
}

cmd_down() {
  require_docker
  step "Removing the security lab"
  teardown
  local left
  left=$(remnants | sort -u)
  if [ -n "$left" ]; then
    printf '%s\n' "$left" >&2
    fail "Something of the lab is still there (listed above)."
  fi
  ok "Nothing of the lab is left: no container, network, volume, .env.lab or temporary file."
  [ -d "$REPORT_DIR" ] && info "The reports stay in security-lab/reports/ until you delete them."
  return 0
}

# --- up -------------------------------------------------------------------------
preflight() {
  require_docker
  if [ "${EXOCORTEX_SECURITY_LAB_FROM_BUILD:-0}" != 1 ]; then
    # Read-only look at the process list: the lab and a build together are
    # what the host's memory cannot carry (issue #325).
    if pgrep -f 'scripts/(build|deploy)\.sh' >/dev/null 2>&1; then
      fail "scripts/build.sh or scripts/deploy.sh is running." \
           "The lab and a build together do not fit beside the live units. Wait for it to finish."
    fi
  fi

  local available_kb
  available_kb=$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo 2>/dev/null || echo 0)
  if [ "${SECURITY_LAB_ALLOW_LOW_MEMORY:-0}" != 1 ] && [ "${available_kb:-0}" -lt 3670016 ]; then
    fail "Only $((available_kb / 1024)) MB of memory available; the lab needs about 3 GB of headroom." \
         "Close something, or set SECURITY_LAB_ALLOW_LOW_MEMORY=1 if you know the host can take it."
  fi
}

# The addresses the isolation cases try to reach, and must not: the
# deployment's containers by their own addresses, and every address of the
# host on the deployment's ports. Addresses and ports only, nothing secret,
# and never printed by the suite (it names the label and the port). On a
# machine without a deployment (CI) the list is shorter, and the report says
# which kinds of target there were.
write_probe_targets() {
  local targets=() name port ip host_ip
  for entry in postgres:5432 redis:6379 minio:9000; do
    name="exocortex-${entry%%:*}"; port="${entry##*:}"
    if docker inspect "$name" >/dev/null 2>&1; then
      for ip in $(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$name"); do
        targets+=("production-${entry%%:*}@${ip}:${port}")
      done
    fi
  done
  # Every IPv4 address the host holds -- its public one and every bridge's,
  # docker0 included -- on the deployment's ports and SSH. Any of them that
  # answers is the host answering, whatever service sits behind it.
  local host_ports=(22 80 443 3210 3211 3212 5433 6380 9110)
  for host_ip in $(hostname -I 2>/dev/null); do
    [[ "$host_ip" == *:* ]] && continue
    for port in "${host_ports[@]}"; do targets+=("host@${host_ip}:${port}"); done
  done
  mkdir -p "$STATE_DIR"
  local joined
  joined=$(IFS=,; echo "${targets[*]}")
  {
    printf 'LAB_PROBE_TARGETS=%s\n' "$joined"
    printf 'LAB_RUNNER_USER=%s:%s\n' "$(id -u)" "$(id -g)"
  } > "$PROBE_ENV"
}

seed_database() {
  host_node "seed" "$LAB_DIR/seed/db-seed.mjs" "$ENV_FILE" \
    | docker exec -i exocortex-lab-postgres sh -c \
        'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null'
}

cmd_up() {
  preflight
  step "Step 1 — a clean slate"
  teardown
  ok "No ${PROJECT} containers, networks or files."

  step "Step 2 — synthetic configuration"
  mkdir -p "$STATE_DIR" "$REPORT_DIR"
  node "$LAB_DIR/scripts/generate-env.mjs" "$ENV_FILE"
  ok "security-lab/.env.lab written (every secret new, nothing from the repository's .env)."

  step "Step 3 — the memory budget"
  host_node "budget" "$LAB_DIR/scripts/compose-budget.mjs" "$COMPOSE_FILE"

  # Before any container exists, so the build and the lab never share the
  # memory. Skipped when the source has not moved since the last one.
  step "Step 3b — the web app, built for the lab's origin"
  node "$LAB_DIR/scripts/build-web.mjs" || fail "The lab's web build failed (output above)." \
    "It needs the packages' dist/ from a build: run bash scripts/build.sh first."

  step "Step 4 — infrastructure, schema, application"
  # The image the application and the suite run in is built here, never
  # pulled: Microsoft's Playwright image plus the fixes the image scan asks
  # for (deploy/playwright-image). Built once, then only when its recipe moves.
  LAB_NODE_IMAGE=$(bash "$ROOT_DIR/scripts/playwright-image.sh") \
    || fail "The lab's Playwright image could not be built." "Run: bash scripts/playwright-image.sh"
  export LAB_NODE_IMAGE
  local profiles=() services=(postgres redis minio target gateway api collaboration worker web)
  if [ "${SECURITY_LAB_DOOR:-0}" = 1 ]; then
    profiles=(--profile door)
    services+=(door)
  fi
  if ! compose ${profiles[@]+"${profiles[@]}"} up -d --wait --wait-timeout 300 "${services[@]}"; then
    compose logs --tail 40 >&2 || true
    teardown
    fail "The lab did not come up (container logs above). It has been removed again."
  fi
  ok "Postgres, Redis, MinIO, the target, gateway, API, collaboration, worker and web are running."

  step "Step 5 — the synthetic cast"
  write_probe_targets
  seed_database
  ok "Users, workspaces and memberships seeded (security-lab/src/lab-constants.mjs)."

  step "Ready"
  info "Run the suite with: pnpm security-lab:test"
  info "Remove everything with: pnpm security-lab:down"
  [ "${SECURITY_LAB_DOOR:-0}" = 1 ] && info "Door: http://127.0.0.1:39080 (forwarded to the gateway)."
  return 0
}

# --- test -----------------------------------------------------------------------
cmd_test() {
  require_docker
  [ -f "$ENV_FILE" ] || fail "The lab is not up." "Start it with: pnpm security-lab:up"
  docker inspect -f '{{.State.Health.Status}}' exocortex-lab-api 2>/dev/null | grep -q healthy \
    || fail "The lab's API is not healthy." "Restart the lab with: pnpm security-lab:reset"

  mkdir -p "$REPORT_DIR"
  rm -f "$REPORT_DIR"/*.xml "$REPORT_DIR"/*.json "$REPORT_DIR"/*.md

  step "Step 1 — the same starting point as every run"
  write_probe_targets
  seed_database
  ok "Accounts, roles and memberships restored."

  step "Step 2 — host checks (isolation of configuration, mounts and networks)"
  local host_status=0
  host_node "host checks" "$LAB_DIR/scripts/host-checks.mjs" \
    --env-lab "$ENV_FILE" --production-env "$ROOT_DIR/.env" --project "$PROJECT" \
    --budget "${EXOCORTEX_LAB_MEMORY_MAX:-3G}" --out "$REPORT_DIR" || host_status=$?

  step "Step 3 — the suite, from inside the lab network"
  local suite_status=0
  compose --profile tools run --rm --no-deps runner \
    node node_modules/@playwright/test/cli.js test "$@" || suite_status=$?

  step "Step 4 — the report"
  host_node "report" "$LAB_DIR/scripts/summarize.mjs" "$REPORT_DIR" || true
  info "security-lab/reports/summary.md, report.json and the JUnit files beside them."

  if [ "$host_status" -ne 0 ] || [ "$suite_status" -ne 0 ]; then
    fail "The security lab found failures." "Read security-lab/reports/summary.md."
  fi
  ok "Security lab green."
}

# --- static -----------------------------------------------------------------------
# Semgrep and Trivy (stage 2), as containers of the `static` profile. They need
# no lab: they read the repository, read-only and in parts, and the one network
# any of them gets is the download of Trivy's database before the scans.
STATIC_STATE="$STATE_DIR/static"
STATIC_REPORTS="$REPORT_DIR/static"
STATIC_ENV="$STATIC_STATE/static.env"
TRIVY_CACHE="${SECURITY_LAB_TRIVY_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/exocortex-security-lab/trivy}"
# The images this deployment builds or runs untouched: the stealth fetch
# service (#407), the LaTeX and Pandoc build images the settings name
# (projects.image, render.image), and the image the lab itself runs in.
DEFAULT_STATIC_IMAGES="exocortex-stealth-fetch:local exocortex-render:latest pandoc/extra:latest exocortex-playwright:v1.63.0-noble"

compose_static() {
  docker compose -p "$PROJECT" -f "$COMPOSE_FILE" --project-directory "$LAB_DIR" \
    --env-file "$STATIC_ENV" --profile static "$@"
}

# Compose interpolates the whole file, the application's services included,
# whose variables only `.env.lab` sets. Naming each of them, empty, keeps
# compose quiet without generating secrets nobody uses.
write_static_env() {
  {
    grep -oE '\$\{[A-Z_][A-Z0-9_]*' "$COMPOSE_FILE" | cut -c3- | sort -u \
      | grep -vxE 'LAB_RUNNER_USER|LAB_TRIVY_CACHE' | sed 's/$/=/'
    printf 'LAB_RUNNER_USER=%s:%s\n' "$(id -u)" "$(id -g)"
    printf 'LAB_TRIVY_CACHE=%s\n' "$TRIVY_CACHE"
  } > "$STATIC_ENV"
}

static_cleanup() {
  local service
  for service in semgrep trivy trivy-db; do
    docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" \
      --filter "label=com.docker.compose.service=$service" | xargs -r docker rm -f >/dev/null 2>&1 || true
  done
  docker network rm "${PROJECT}_fetch" >/dev/null 2>&1 || true
  rm -rf "$STATIC_STATE"
  rmdir "$STATE_DIR" 2>/dev/null || true
}

# One step, timed; its seconds go into run.json.
STATIC_DURATIONS=()
timed() {
  local label="$1"; shift
  local started=$SECONDS status=0
  "$@" || status=$?
  STATIC_DURATIONS+=("\"$label\": $((SECONDS - started))")
  return "$status"
}

cmd_static() {
  local mode=local
  case "${1:-}" in
    '') ;;
    --pr) mode=pr ;;
    --release) mode=release ;;
    *) fail "Unknown option for static: $1" "Allowed: --pr (no images), --release (every image required)." ;;
  esac
  require_docker
  if [ "${EXOCORTEX_SECURITY_LAB_FROM_BUILD:-0}" != 1 ] && pgrep -f 'scripts/(build|deploy)\.sh' >/dev/null 2>&1; then
    fail "scripts/build.sh or scripts/deploy.sh is running." "Static checks and a build together do not fit beside the live units."
  fi
  if [ -n "$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT")" ]; then
    fail "The lab is up." "The static checks run while it is down, so the two never share the memory: pnpm security-lab:down first."
  fi
  local available_kb
  available_kb=$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo 2>/dev/null || echo 0)
  if [ "${SECURITY_LAB_ALLOW_LOW_MEMORY:-0}" != 1 ] && [ "${available_kb:-0}" -lt 2621440 ]; then
    fail "Only $((available_kb / 1024)) MB of memory available; a static check may take 2 GB." \
         "Close something, or set SECURITY_LAB_ALLOW_LOW_MEMORY=1."
  fi

  trap static_cleanup EXIT
  static_cleanup
  mkdir -p "$STATIC_STATE" "$STATIC_REPORTS" "$TRIVY_CACHE/tmp"
  rm -f "$STATIC_REPORTS"/*
  write_static_env

  step "Static 1 — prepare (units as JSON, check fixtures)"
  host_node "static prepare" "$LAB_DIR/scripts/static-prepare.mjs" "$ROOT_DIR" "$STATIC_STATE"

  step "Static 2 — Semgrep: the project rules against their fixtures"
  local semgrep_tests=passed
  timed semgrep_fixtures compose_static run --rm --no-deps -T semgrep sh /lab/semgrep/test-rules.sh \
    || semgrep_tests=failed

  step "Static 3 — Semgrep: apps, packages, scripts, security-lab"
  local scan_status=0
  # Tests are left out as a whole: a fixture of a negative test is supposed
  # to look like the thing it tests against. So are the rules and the lists
  # of accepted findings, which quote what they match.
  timed semgrep compose_static run --rm --no-deps -T semgrep semgrep scan \
    --config /lab/semgrep/rules --config /lab/semgrep/public \
    --metrics=off --disable-version-check --quiet \
    --exclude node_modules --exclude dist --exclude .next --exclude '.next-*' \
    --exclude generated --exclude '*.test.ts' --exclude '*.test.tsx' --exclude '*.fixture' \
    --exclude reports --exclude '.lab' \
    --exclude 'security-lab/semgrep' --exclude 'security-lab/trivy' \
    --jobs "${SECURITY_LAB_SEMGREP_JOBS:-2}" --timeout 30 --max-memory 1500 \
    --json-output=/out/semgrep.json --sarif-output=/out/semgrep.sarif . || scan_status=$?
  [ "$scan_status" -eq 0 ] || warn "Semgrep ended with status $scan_status; the report says what it could not do."

  step "Static 4 — Trivy: the vulnerability database"
  if ! timed trivy_db compose_static run --rm --no-deps -T trivy-db; then
    [ -f "$TRIVY_CACHE/db/metadata.json" ] \
      || fail "The vulnerability database could not be downloaded, and there is none in the cache."
    warn "Download failed; scanning with the cached database (its date is in the report)."
  fi
  docker network rm "${PROJECT}_fetch" >/dev/null 2>&1 || true

  local trivy_offline=(--cache-dir /cache --cache-backend memory --skip-db-update
    --skip-java-db-update --offline-scan --quiet --format json)
  local trivy_checks=(--skip-check-update --config-check /checks --check-namespaces user
    --cache-dir /cache --quiet --format json)

  step "Static 5 — Trivy: the custom checks against their fixtures"
  timed trivy_fixtures compose_static run --rm --no-deps -T trivy config "${trivy_checks[@]}" \
    --misconfig-scanners yaml,json --output /out/trivy-fixtures.json /scan/fixtures || true

  step "Static 6 — Trivy: dependencies (pnpm lockfile, stealth fetch requirements)"
  timed trivy_deps compose_static run --rm --no-deps -T trivy fs "${trivy_offline[@]}" \
    --scanners vuln --output /out/trivy-deps.json /scan/deps || true

  step "Static 7 — Trivy: configuration (compose, Dockerfiles, systemd units)"
  timed trivy_config compose_static run --rm --no-deps -T trivy config "${trivy_checks[@]}" \
    --misconfig-scanners dockerfile,yaml,json --output /out/trivy-config.json /scan/config || true

  local scanned=() missing=() ref slug
  if [ "$mode" != pr ]; then
    step "Static 8 — Trivy: images"
    local started=$SECONDS
    for ref in ${SECURITY_LAB_IMAGES:-$DEFAULT_STATIC_IMAGES}; do
      if ! docker image inspect "$ref" >/dev/null 2>&1; then
        info "$ref is not on this machine"
        missing+=("\"$ref\"")
        continue
      fi
      slug=$(printf '%s' "$ref" | tr -c 'a-zA-Z0-9.\n-' '-')
      info "$ref"
      # One archive at a time: the largest image is several gigabytes.
      docker save -o "$STATIC_STATE/images/$slug.tar" "$ref"
      compose_static run --rm --no-deps -T trivy image "${trivy_offline[@]}" --scanners vuln \
        --input "/scan/images/$slug.tar" --output "/out/trivy-image-$slug.json" || true
      rm -f "$STATIC_STATE/images/$slug.tar"
      scanned+=("{\"ref\": \"$ref\", \"slug\": \"$slug\"}")
    done
    STATIC_DURATIONS+=("\"trivy_images\": $((SECONDS - started))")
  fi

  step "Static 9 — SARIF and the report"
  local json
  for json in "$STATIC_REPORTS"/trivy-*.json; do
    [ -f "$json" ] || continue
    compose_static run --rm --no-deps -T trivy convert --format sarif --quiet \
      --output "/out/$(basename "$json" .json).sarif" "/out/$(basename "$json")" || true
  done
  local database='null'
  [ -f "$TRIVY_CACHE/db/metadata.json" ] && database=$(cat "$TRIVY_CACHE/db/metadata.json")
  {
    printf '{\n  "mode": "%s",\n  "semgrepTests": "%s",\n' "$mode" "$semgrep_tests"
    printf '  "tools": {\n'
    printf '    "semgrep": "%s",\n' "$(grep -oE 'semgrep/semgrep:[^ ]+' "$COMPOSE_FILE" | head -n 1)"
    printf '    "trivy": "%s"\n  },\n' "$(grep -oE 'ghcr.io/aquasecurity/trivy:[^ ]+' "$COMPOSE_FILE" | head -n 1)"
    printf '  "database": %s,\n' "$database"
    printf '  "durations": {%s},\n' "$(IFS=,; echo "${STATIC_DURATIONS[*]}")"
    printf '  "images": {"scanned": [%s], "missing": [%s]}\n}\n' \
      "$(IFS=,; echo "${scanned[*]-}")" "$(IFS=,; echo "${missing[*]-}")"
  } > "$STATIC_REPORTS/run.json"

  local verdict=0
  host_node "static report" "$LAB_DIR/scripts/static-report.mjs" "$ROOT_DIR" "$STATIC_REPORTS" || verdict=$?
  info "security-lab/reports/static/static.md, static.json and the SARIF files beside them."
  [ "$verdict" -eq 0 ] || fail "The static checks are red." "Read security-lab/reports/static/static.md."
  ok "Static checks green."
}

# --- zap ----------------------------------------------------------------------------
# OWASP ZAP (stage 3a) against the running lab, from the gateway's network
# namespace: it reaches the lab's origin and nothing else. Passive unless asked
# twice: `--active` and SECURITY_LAB_ZAP_ACTIVE=1. Never in the PR suite; the
# release suite (`release`) calls this.
ZAP_STATE="$STATE_DIR/zap"
ZAP_REPORTS="$REPORT_DIR/zap"
ZAP_EXCEPTIONS="$LAB_DIR/zap/exceptions.json"

cmd_zap() {
  local mode=baseline
  case "${1:-}" in
    '') ;;
    --active)
      [ "${SECURITY_LAB_ZAP_ACTIVE:-0}" = 1 ] || fail "The active scan attacks the lab and needs a second yes." \
        "Run it as: SECURITY_LAB_ZAP_ACTIVE=1 pnpm security-lab:zap --active"
      mode=active ;;
    *) fail "Unknown option for zap: $1" "Allowed: --active (with SECURITY_LAB_ZAP_ACTIVE=1)." ;;
  esac
  require_docker
  [ -f "$ENV_FILE" ] || fail "The lab is not up." "Start it with: pnpm security-lab:up"
  docker inspect -f '{{.State.Health.Status}}' exocortex-lab-api 2>/dev/null | grep -q healthy \
    || fail "The lab's API is not healthy." "Restart the lab with: pnpm security-lab:reset"
  if [ -n "$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=runner")" ]; then
    fail "The suite is running." "ZAP and the suite share one memory budget and never run together."
  fi
  local image
  image=$(grep -oE 'ghcr.io/zaproxy/zaproxy:[^ ]+' "$COMPOSE_FILE" | head -n 1)

  rm -rf "$ZAP_STATE"
  mkdir -p "$ZAP_STATE/plan" "$ZAP_STATE/home" "$ZAP_REPORTS"
  rm -f "$ZAP_REPORTS"/*

  step "ZAP 1 — a session and something to read, made inside the lab"
  local prepared
  prepared=$(compose --profile tools run --rm --no-deps -T runner node scripts/zap-prepare.mjs) \
    || fail "Preparing the scan failed (output above)."
  printf '%s' "$prepared" | node "$LAB_DIR/scripts/zap-plan.mjs" "$ZAP_STATE/plan/plan.json" "$mode" "$ZAP_REPORTS"
  # The cookie stays in this shell and the container's environment; the plan
  # names the variable, not the value.
  LAB_ZAP_COOKIE=$(printf '%s' "$prepared" | node -e \
    'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).cookie)')
  export LAB_ZAP_COOKIE

  step "ZAP 2 — the $mode scan ($image)"
  docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image" >/dev/null \
    || fail "The ZAP image could not be pulled." "It is pinned by digest in security-lab/compose.yml."
  local started=$SECONDS zap_status=0
  # -silent: no update check, no telemetry, nothing ZAP would ask for on its
  # own (and it has no route for any of it). Its proxy on 8090, because 8080
  # in this namespace is the gateway. 352 MiB of the container's 768 for the
  # JVM heap; the rest is the JVM's own, bounded in compose.yml.
  compose --profile zap run --rm --no-deps -T zap zap.sh -cmd -silent -Xmx352m -port 8090 -dir /zap-home \
    -autorun /plan/plan.json || zap_status=$?
  unset LAB_ZAP_COOKIE
  printf '{"mode": "%s", "image": "%s", "exitStatus": %s, "durationSeconds": %s}\n' \
    "$mode" "$image" "$zap_status" "$((SECONDS - started))" > "$ZAP_REPORTS/run.json"
  rm -rf "$ZAP_STATE"

  step "ZAP 3 — the verdict"
  local verdict=0
  node "$LAB_DIR/scripts/zap-report.mjs" "$ZAP_REPORTS" "$ZAP_EXCEPTIONS" || verdict=$?
  info "security-lab/reports/zap/zap-summary.md, zap-summary.json and ZAP's own zap.json, zap.md."
  [ "$verdict" -eq 0 ] || fail "ZAP found something red." "Read security-lab/reports/zap/zap-summary.md."
  ok "ZAP green."
}

# --- sandbox ------------------------------------------------------------------------
# #180 against the real container broker (stage 3b): the build's broker on a
# socket of its own under .lab/, asked for probe containers, on the host and
# while the lab is down -- the broker's containers have the memory of their
# profile (2 and 3 GB limits), which never sits beside the lab's 3 GB. Why on
# the host and not in the lab: scripts/sandbox-check.mjs and ADR-133.
SANDBOX_REPORTS="$REPORT_DIR/sandbox"

cmd_sandbox() {
  local mode=local
  case "${1:-}" in
    '') ;;
    --pr) mode=pr ;;
    --release) mode=release ;;
    *) fail "Unknown option for sandbox: $1" "Allowed: --pr, --release (every TeX image required)." ;;
  esac
  require_docker
  if [ "${EXOCORTEX_SECURITY_LAB_FROM_BUILD:-0}" != 1 ] && pgrep -f 'scripts/(build|deploy)\.sh' >/dev/null 2>&1; then
    fail "scripts/build.sh or scripts/deploy.sh is running." "The sandbox check and a build together do not fit beside the live units."
  fi
  if [ -n "$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT")" ]; then
    fail "The lab is up." "The sandbox check runs while it is down, so the two never share the memory: pnpm security-lab:down first."
  fi
  [ -f "$ROOT_DIR/packages/sandbox/dist/main.js" ] || fail "The broker is not built." "Run bash scripts/build.sh first."

  step "Sandbox 1 — an image for the container probe when no TeX image is here"
  local fallback
  fallback=$(bash "$ROOT_DIR/scripts/playwright-image.sh") \
    || fail "The lab's Playwright image could not be built." "Run: bash scripts/playwright-image.sh"
  info "$fallback"

  step "Sandbox 2 — the build's broker on a socket of its own, asked for probes (mode $mode)"
  mkdir -p "$SANDBOX_REPORTS"
  rm -f "$SANDBOX_REPORTS"/*
  local verdict=0
  host_node "sandbox check" "$LAB_DIR/scripts/sandbox-check.mjs" --out "$SANDBOX_REPORTS" \
    --mode "$mode" --fallback-image "$fallback" || verdict=$?
  rmdir "$STATE_DIR" 2>/dev/null || true
  info "security-lab/reports/sandbox/sandbox.json and sandbox.junit.xml."
  [ "$verdict" -eq 0 ] || fail "The sandbox check is red." "Read security-lab/reports/sandbox/sandbox.json."
  ok "Sandbox check green."
}

# --- release ------------------------------------------------------------------------
# The release suite (stage 3b): every part, one after another, never two heavy
# ones at once, and one report for the commit. Unlike the PR suite it scans
# the images, requires the TeX images and runs ZAP:
#
#   static --release   Semgrep, Trivy for dependencies, configuration, images
#   sandbox --release  the container broker (#180), every TeX image required
#   up, test           the lab and the PR suite against it
#   zap                passive; active only with --active and
#                      SECURITY_LAB_ZAP_ACTIVE=1, as for `zap` itself
#   down               always, also after a red part or an interruption
#
# A red part does not stop the run: the report says what each part found.
# Written to security-lab/reports/release/ (release.json, release.md) with the
# commit, the time, the Trivy database's date and the numbers of each part.
RELEASE_REPORTS="$REPORT_DIR/release"

cmd_release() {
  local zap_args=()
  case "${1:-}" in
    '') ;;
    --active)
      [ "${SECURITY_LAB_ZAP_ACTIVE:-0}" = 1 ] || fail "The active scan attacks the lab and needs a second yes." \
        "Run it as: SECURITY_LAB_ZAP_ACTIVE=1 pnpm security-lab:release --active"
      zap_args=(--active) ;;
    *) fail "Unknown option for release: $1" "Allowed: --active (with SECURITY_LAB_ZAP_ACTIVE=1)." ;;
  esac
  require_docker
  if pgrep -f 'scripts/(build|deploy)\.sh' >/dev/null 2>&1; then
    fail "scripts/build.sh or scripts/deploy.sh is running." "The release suite and a build together do not fit beside the live units."
  fi
  if [ -n "$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT")" ]; then
    fail "The lab is up." "The release suite starts from nothing: pnpm security-lab:down first."
  fi

  local self="$LAB_DIR/scripts/lab.sh" started commit dirty artefacts
  started=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
  commit=$(git -C "$ROOT_DIR" rev-parse HEAD)
  dirty=0
  [ -n "$(git -C "$ROOT_DIR" status --porcelain)" ] && dirty=1
  artefacts=$(cat "$ROOT_DIR/.build-marker" 2>/dev/null || true)
  mkdir -p "$RELEASE_REPORTS"
  rm -f "$RELEASE_REPORTS"/*
  # Whatever happens from here on, the lab does not outlive the run.
  trap 'teardown >/dev/null 2>&1 || true' EXIT
  [ "$dirty" = 1 ] && warn "Uncommitted changes: the report will say this run cannot stand for the commit."
  [ "$artefacts" = "$commit" ] || warn "The build artefacts are not this commit's (.build-marker): run bash scripts/build.sh first, or the report says so."

  local s_static=0 s_sandbox=0 s_up=0 s_test=1 s_zap=1 s_down=0
  step "Release 1 of 5 — static checks with images (static --release)"
  bash "$self" static --release || s_static=$?
  step "Release 2 of 5 — the container broker (sandbox --release)"
  bash "$self" sandbox --release || s_sandbox=$?
  step "Release 3 of 5 — the lab and the PR suite (up, test)"
  bash "$self" up || s_up=$?
  if [ "$s_up" -eq 0 ]; then
    s_test=0
    bash "$self" test || s_test=$?
    step "Release 4 of 5 — OWASP ZAP (${zap_args[*]:-passive})"
    s_zap=0
    bash "$self" zap ${zap_args[@]+"${zap_args[@]}"} || s_zap=$?
  else
    warn "The lab did not come up; the suite and ZAP count as not run."
  fi
  step "Release 5 of 5 — taking the lab apart"
  bash "$self" down || s_down=$?
  trap - EXIT

  step "The release report"
  local verdict=0
  host_node "release report" "$LAB_DIR/scripts/release-report.mjs" "$REPORT_DIR" "$started" \
    "$commit" "$dirty" "$artefacts" \
    "static=$s_static,sandbox=$s_sandbox,up=$s_up,test=$s_test,zap=$s_zap,down=$s_down" || verdict=$?
  info "security-lab/reports/release/release.md and release.json."
  [ "$verdict" -eq 0 ] || fail "The release suite is red." "Read security-lab/reports/release/release.md."
  ok "Release suite green."
}

cmd_status() {
  require_docker
  local left
  left=$(remnants | sort -u)
  if [ -z "$left" ]; then
    echo "The lab is down: nothing of it exists."
  else
    printf '%s\n' "$left"
  fi
}

case "${1:-}" in
  up) cmd_up ;;
  test) shift; cmd_test "$@" ;;
  down) cmd_down ;;
  reset) cmd_down; cmd_up ;;
  static) cmd_static "${2:-}" ;;
  zap) cmd_zap "${2:-}" ;;
  sandbox) cmd_sandbox "${2:-}" ;;
  release) cmd_release "${2:-}" ;;
  status) cmd_status ;;
  -h|--help|'')
    sed -n '2,33p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    ;;
  *)
    echo "Unknown command: $1 (allowed: up, test, down, reset, static, zap, sandbox, release, status)" >&2
    exit 2
    ;;
esac
