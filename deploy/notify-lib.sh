# shellcheck shell=bash
#
# A message to oneself through eXocortex, for the host's own scripts
# (issue #211, ADR-135 addendum). Sourced, not run:
#
#   . deploy/notify-lib.sh
#   printf '%s' "$text" | exocortex_notify "Titel" [url] [tag]
#
# Sends the text on stdin to `POST /api/me/notify` over loopback, with the
# `notify`-only token `EXOCORTEX_HOST_NOTIFY_TOKEN` from the repository's
# `.env` (managed in Infisical). The message reaches the token owner's own
# channels: the devices that hear agent messages and the linked Telegram chat.
#
# Returns 0 when at least one delivery was set off, 1 otherwise: no token, the
# API not answering, a refusal, or nobody listening. The caller then falls
# back to whatever else it has (Hermes on this host).
#
# The token never reaches a command line, an environment of another process
# or a log: it is read by `sed` into a variable of this shell and handed to
# curl on stdin as a config line (`--config -`), printed by `printf`, which is
# a builtin. Nothing here prints it.

EXOCORTEX_NOTIFY_ROOT="${EXOCORTEX_NOTIFY_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"

# The value of one key in the repository's .env, quotes stripped. Read inside
# this process only.
_exocortex_env_value() {
  sed -n "s/^$1=//p" "$EXOCORTEX_NOTIFY_ROOT/.env" 2>/dev/null | tail -n 1 | tr -d '"'"'"
}

exocortex_notify() {
  local title="$1" url="${2:-}" tag="${3:-}"
  local token port body answer status
  token="$(_exocortex_env_value EXOCORTEX_HOST_NOTIFY_TOKEN)"
  if [ -z "$token" ]; then
    echo "exocortex-notify: no EXOCORTEX_HOST_NOTIFY_TOKEN in .env" >&2
    return 1
  fi
  port="$(_exocortex_env_value API_PORT)"
  port="${port:-3211}"

  body="$(mktemp -t exocortex-notify-XXXXXX)" || return 1
  answer="$(mktemp -t exocortex-notify-XXXXXX)" || { rm -f "$body"; return 1; }
  # The words are built into JSON by Python from stdin and arguments, so no
  # character in a journal line or a commit title can break the request. The
  # text is cut to the route's limit from the end, where the reason usually is.
  if ! python3 -I -c '
import json, sys
title, url, tag = sys.argv[1:4]
text = sys.stdin.read().strip() or title
if len(text) > 2000:
    text = "…" + text[-1999:]
request = {"title": title[:120], "body": text}
if url:
    request["url"] = url
if tag:
    request["tag"] = tag[:120]
json.dump(request, sys.stdout)
' "$title" "$url" "$tag" > "$body"; then
    rm -f "$body" "$answer"
    return 1
  fi

  status="$(printf 'header = "Authorization: Bearer %s"\n' "$token" \
    | curl --silent --show-error --max-time 20 --config - \
        --header 'Content-Type: application/json' \
        --data-binary "@$body" \
        --output "$answer" --write-out '%{http_code}' \
        "http://127.0.0.1:$port/api/me/notify" 2>/dev/null)"
  token=""

  local total=0
  if [ "$status" = "201" ] || [ "$status" = "200" ]; then
    total="$(python3 -I -c '
import json, sys
try:
    answer = json.load(open(sys.argv[1]))
    print(int(answer.get("total", 0)))
    channels = answer.get("channels", {})
    print("exocortex-notify: push %s, telegram %s" % (channels.get("PUSH", 0), channels.get("TELEGRAM", 0)), file=sys.stderr)
except Exception:
    print(0)
' "$answer")"
  else
    echo "exocortex-notify: the API answered ${status:-nothing}" >&2
  fi
  rm -f "$body" "$answer"
  [ "${total:-0}" -gt 0 ]
}
