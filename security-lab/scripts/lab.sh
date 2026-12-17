#!/usr/bin/env bash
#
# The security lab (issue #181, ADR-133): start it, test it, take it apart.
#
#   pnpm security-lab:up       generate .env.lab, start, migrate, seed
#   pnpm security-lab:test     re-seed, host checks, the suite, the report
#   pnpm security-lab:down     remove containers, networks, .env.lab, temp files
#   pnpm security-lab:reset    down, then up
#   bash security-lab/scripts/lab.sh status
#
# Environment:
#   SECURITY_LAB_DOOR=1               publish the gateway on 127.0.0.1:39080
#   EXOCORTEX_LAB_MEMORY_MAX=3G       the budget the containers' limits must fit
#   SECURITY_LAB_ALLOW_LOW_MEMORY=1   start although the host has little free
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
    compose --profile tools --profile door down -v --remove-orphans --timeout 10 >/dev/null 2>&1 || true
  else
    # Without the env file compose cannot interpolate the file; a placeholder
    # file with nothing in it is enough to let it remove what exists.
    mkdir -p "$STATE_DIR"
    : > "$STATE_DIR/empty.env"
    docker compose -p "$PROJECT" -f "$COMPOSE_FILE" --project-directory "$LAB_DIR" \
      --env-file "$STATE_DIR/empty.env" --profile tools --profile door \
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

  step "Step 4 — infrastructure, schema, application"
  local profiles=() services=(postgres redis minio gateway api collaboration worker web)
  if [ "${SECURITY_LAB_DOOR:-0}" = 1 ]; then
    profiles=(--profile door)
    services+=(door)
  fi
  if ! compose ${profiles[@]+"${profiles[@]}"} up -d --wait --wait-timeout 300 "${services[@]}"; then
    compose logs --tail 40 >&2 || true
    teardown
    fail "The lab did not come up (container logs above). It has been removed again."
  fi
  ok "Postgres, Redis, MinIO, gateway, API, collaboration, worker and web are running."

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
    node node_modules/@playwright/test/cli.js test || suite_status=$?

  step "Step 4 — the report"
  host_node "report" "$LAB_DIR/scripts/summarize.mjs" "$REPORT_DIR" || true
  info "security-lab/reports/summary.md, report.json and the JUnit files beside them."

  if [ "$host_status" -ne 0 ] || [ "$suite_status" -ne 0 ]; then
    fail "The security lab found failures." "Read security-lab/reports/summary.md."
  fi
  ok "Security lab green."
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
  test) cmd_test ;;
  down) cmd_down ;;
  reset) cmd_down; cmd_up ;;
  status) cmd_status ;;
  -h|--help|'')
    sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    ;;
  *)
    echo "Unknown command: $1 (allowed: up, test, down, reset, status)" >&2
    exit 2
    ;;
esac
