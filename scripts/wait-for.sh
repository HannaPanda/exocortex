#!/usr/bin/env bash
#
# Wait for one thing, and never longer than a time limit (issue #419).
#
#   bash scripts/wait-for.sh [--timeout SECONDS] pid  <pid>
#   bash scripts/wait-for.sh [--timeout SECONDS] file <path>
#   bash scripts/wait-for.sh [--timeout SECONDS] log  <file> <text>
#   bash scripts/wait-for.sh [--timeout SECONDS] port <port> [host]
#
#   pid   the process has ended
#   file  the path exists
#   log   the file contains the text (a fixed string, anywhere in it)
#   port  something accepts TCP connections there (host 127.0.0.1)
#
# The limit is 600 seconds unless --timeout says otherwise. Exit status: 0 when
# the condition held, 124 when the time ran out (as timeout(1) has it), 2 for a
# call it does not understand.
#
# This is the way to wait that the Claude Code guard (deploy/claude-guard)
# points to: a `while`/`until` loop with `sleep` in a command line has no limit
# unless it runs under `timeout`, and `pgrep -f` as its condition finds the
# waiting shell itself. Waiting on a PID cannot do either.

set -uo pipefail

usage() {
  sed -n '4,7p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

LIMIT=600
if [ "${1:-}" = "--timeout" ]; then
  [[ "${2:-}" =~ ^[0-9]+$ ]] && [ "$2" -gt 0 ] || usage
  LIMIT="$2"
  shift 2
fi

KIND="${1:-}"
[ -n "$KIND" ] || usage
shift

case "$KIND" in
  pid)
    [ $# -eq 1 ] && [[ "$1" =~ ^[0-9]+$ ]] || usage
    timeout "$LIMIT" tail --pid="$1" -f /dev/null
    status=$?
    if [ "$status" -eq 124 ]; then
      echo "wait-for: process $1 still running after $LIMIT s" >&2
    fi
    exit "$status"
    ;;
  file)
    [ $# -eq 1 ] || usage
    check() { [ -e "$1" ]; }
    what="$1 to exist"
    ;;
  log)
    [ $# -eq 2 ] || usage
    check() { grep -qF -- "$2" "$1" 2>/dev/null; }
    what="\"$2\" in $1"
    ;;
  port)
    [ $# -ge 1 ] && [ $# -le 2 ] && [[ "$1" =~ ^[0-9]+$ ]] || usage
    host="${2:-127.0.0.1}"
    check() { (exec 3<>"/dev/tcp/${2:-127.0.0.1}/$1") 2>/dev/null; }
    what="port $1 on $host"
    ;;
  *)
    usage
    ;;
esac

deadline=$((SECONDS + LIMIT))
until check "$@"; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "wait-for: gave up waiting for $what after $LIMIT s" >&2
    exit 124
  fi
  sleep 1
done
exit 0
