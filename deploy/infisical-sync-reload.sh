#!/usr/bin/env bash
# Pulls the managed secrets out of Infisical and restarts what needs them.
#
# The sync script exits 10 exactly when it changed the .env, so a run that found
# nothing to do never touches a live unit. It also names the keys it changed
# (names only, never a value), and only the units that read one of them are
# restarted: bouncing the API or the collaboration server for a key they do
# not read would drop live editing sessions for nothing.
#
#   TELEGRAM_WEBHOOK_SECRET   the API (it recognises Telegram's webhook calls);
#                             afterwards Telegram is told the new secret
#   TELEGRAM_BOT_USERNAME     the API (only for the pairing link)
#   VAPID_PUBLIC_KEY          the API (browsers subscribe with it) and the worker
#   EXOCORTEX_HOST_NOTIFY_TOKEN  nothing: the host's alert scripts read it from
#                             .env each time they run (deploy/notify-lib.sh)
#   anything else             the worker (TELEGRAM_BOT_TOKEN, VAPID_PRIVATE_KEY,
#                             VAPID_SUBJECT, the deployment's calendar account)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
changed_file="$(mktemp -t infisical-changed-XXXXXX)"
trap 'rm -f "$changed_file"' EXIT

set +e
python3 "$REPO_ROOT/deploy/infisical-sync-env.py" --apply --changed-keys-file "$changed_file"
status=$?
set -e

case "$status" in
  0)
    echo "infisical-sync: keine Änderung."
    exit 0
    ;;
  10) ;;
  *)
    echo "infisical-sync: Fehler (exit $status), nichts neu gestartet." >&2
    exit "$status"
    ;;
esac

restart_api=0
restart_worker=0
webhook=0
while IFS= read -r key; do
  case "$key" in
    "") ;;
    TELEGRAM_WEBHOOK_SECRET) restart_api=1; webhook=1 ;;
    TELEGRAM_BOT_USERNAME) restart_api=1 ;;
    VAPID_PUBLIC_KEY) restart_api=1; restart_worker=1 ;;
    EXOCORTEX_HOST_NOTIFY_TOKEN) ;;
    *) restart_worker=1 ;;
  esac
done < "$changed_file"
# An older sync script that names nothing: the old behaviour.
[ -s "$changed_file" ] || restart_worker=1

if [ "$restart_worker" -eq 0 ] && [ "$restart_api" -eq 0 ]; then
  echo "infisical-sync: .env geändert, aber kein Dienst liest die geänderten Keys; nichts neu gestartet."
fi
if [ "$restart_worker" -eq 1 ]; then
  echo "infisical-sync: .env geändert, starte exocortex-worker neu."
  systemctl restart exocortex-worker
fi
if [ "$restart_api" -eq 1 ]; then
  echo "infisical-sync: .env geändert, starte exocortex-api neu."
  systemctl restart exocortex-api
fi
if [ "$webhook" -eq 1 ]; then
  # Telegram sends the old secret until it is told the new one, and the
  # restarted API refuses that. The script prints neither secret nor token.
  if node "$REPO_ROOT/scripts/telegram-webhook.mjs" set; then
    echo "infisical-sync: Telegram kennt das neue Webhook-Secret."
  else
    echo "infisical-sync: Telegram-Webhook konnte nicht neu gesetzt werden; von Hand: node scripts/telegram-webhook.mjs set" >&2
  fi
fi
