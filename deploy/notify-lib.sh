# shellcheck shell=bash
#
# A message to oneself through eXocortex, for the host's own scripts
# (issue #211, ADR-135 addendum). Sourced, not run:
#
#   . deploy/notify-lib.sh
#   printf '%s' "$text" | exocortex_notify "Titel" [url] [tag]
#   printf '%s' "$text" | EXOCORTEX_NOTIFY_WAIT=90 exocortex_notify "Titel" [url] [tag]
#
# Sends the text on stdin to `POST /api/me/notify` over loopback, with the
# `notify`-only token `EXOCORTEX_HOST_NOTIFY_TOKEN` from the repository's
# `.env` (managed in Infisical). The message reaches the token owner's own
# channels: the devices that hear agent messages and the linked Telegram chat.
#
# Without `EXOCORTEX_NOTIFY_WAIT` it trusts the answer: at least one delivery
# set off counts as done. With it, it asks `GET /api/me/notify/<id>` every
# `EXOCORTEX_NOTIFY_POLL` seconds (default 5) for up to that many seconds and
# counts the message as done only once a device or the chat reports `sent`.
# A message the API took but the worker never sent (stopped, Telegram
# refusing) then falls back like one the API refused.
#
# Returns
#   0  delivered: set off (without waiting) or reported `sent` (waiting)
#   1  not taken: no token, the API not answering, a refusal, nobody listening,
#      or every target reported failed or dropped
#   2  taken, but no target reported `sent` within the wait
# The caller falls back to whatever else it has (Hermes on this host) on
# anything but 0.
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

# One request to the API: token, method, URL, answer file and, for a POST,
# the body file. Prints the HTTP status, or 000 when nothing answered. The
# token goes to curl on stdin only.
_exocortex_request() {
  local token="$1" method="$2" url="$3" answer="$4" body="${5:-}"
  local -a data=()
  if [ -n "$body" ]; then
    data=(--header 'Content-Type: application/json' --data-binary "@$body")
  fi
  printf 'header = "Authorization: Bearer %s"\n' "$token" \
    | curl --silent --max-time 20 --config - --request "$method" "${data[@]}" \
        --output "$answer" --write-out '%{http_code}' "$url" 2>/dev/null
}

# A field of a JSON answer, or the empty string.
_exocortex_json_field() {
  python3 -I -c '
import json, sys
try:
    value = json.load(open(sys.argv[1])).get(sys.argv[2], "")
    print("" if value is None else value)
except Exception:
    print("")
' "$1" "$2"
}

exocortex_notify() {
  local title="$1" url="${2:-}" tag="${3:-}"
  local wait="${EXOCORTEX_NOTIFY_WAIT:-0}" poll="${EXOCORTEX_NOTIFY_POLL:-5}"
  local token port base body answer status
  [[ "$wait" =~ ^[0-9]+$ ]] || wait=0
  [[ "$poll" =~ ^[0-9]+(\.[0-9]+)?$ ]] || poll=5
  token="$(_exocortex_env_value EXOCORTEX_HOST_NOTIFY_TOKEN)"
  if [ -z "$token" ]; then
    echo "exocortex-notify: no EXOCORTEX_HOST_NOTIFY_TOKEN in .env" >&2
    return 1
  fi
  port="$(_exocortex_env_value API_PORT)"
  base="http://127.0.0.1:${port:-3211}/api/me/notify"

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

  status="$(_exocortex_request "$token" POST "$base" "$answer" "$body")"
  rm -f "$body"

  local total=0 id=""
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
    id="$(_exocortex_json_field "$answer" id)"
  else
    echo "exocortex-notify: the API answered ${status:-nothing}" >&2
  fi

  if [ "${total:-0}" -le 0 ]; then
    token=""
    rm -f "$answer"
    return 1
  fi
  if [ "$wait" -eq 0 ]; then
    token=""
    rm -f "$answer"
    return 0
  fi
  # An id that is not one would make the status URL something else.
  if ! [[ "$id" =~ ^[A-Za-z0-9_-]{1,64}$ ]]; then
    echo "exocortex-notify: the answer named no message id, cannot wait for it" >&2
    token=""
    rm -f "$answer"
    return 2
  fi

  # Until a target reports `sent`, every target gave up, or the time is out.
  # A status request that fails (the API restarting) is asked again.
  local deadline=$((SECONDS + wait)) state="pending" detail=""
  while :; do
    sleep "$poll"
    status="$(_exocortex_request "$token" GET "$base/$id" "$answer")"
    if [ "$status" = "200" ]; then
      state="$(_exocortex_json_field "$answer" status)"
      detail="$(_exocortex_json_field "$answer" error)"
      [ "$state" = "sent" ] || [ "$state" = "failed" ] && break
    fi
    [ "$SECONDS" -ge "$deadline" ] && break
  done
  token=""
  rm -f "$answer"

  case "$state" in
    sent)
      echo "exocortex-notify: message $id delivered" >&2
      return 0
      ;;
    failed)
      echo "exocortex-notify: message $id reached nobody (${detail:-undelivered})" >&2
      return 1
      ;;
    *)
      echo "exocortex-notify: message $id not reported delivered within ${wait}s" >&2
      return 2
      ;;
  esac
}
