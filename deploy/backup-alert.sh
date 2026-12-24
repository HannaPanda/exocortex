#!/usr/bin/env bash
# Tells the person who runs this server that a backup unit failed.
#
#   deploy/backup-alert.sh <unit>          what OnFailure= runs
#   deploy/backup-alert.sh --test [unit]   the same path with a message marked
#                                          as a test, for checking the alarm
#                                          without breaking a backup
#
# First through eXocortex (issue #211, ADR-135 addendum): a message to the
# owner of the `notify`-only token in .env, on their own channels (devices,
# linked Telegram chat). It counts as delivered only once eXocortex reports a
# device or the chat as `sent` (`GET /api/me/notify/<id>`, asked every five
# seconds for up to `BACKUP_ALERT_WAIT` seconds, 90 by default). Otherwise
# Hermes sends it, as it always did: when eXocortex does not answer, nobody
# listens, every target gave up, or nothing arrived in time (a stopped
# worker, Telegram refusing). Only in that last case can the alert arrive
# twice, if eXocortex delivers it after all; for a failed backup two messages
# are better than none. A failed backup can mean a failing database, and
# then the first path fails fast and the second carries it.
# `BACKUP_ALERT_VIA=hermes` skips the first step (the way back).
#
# Wired in as OnFailure= so it fires for a crashed run, a timeout and a
# non-zero exit alike. It must never fail itself: a broken alarm that takes the
# unit down with it would hide the very thing it reports.
set -uo pipefail

test_mode=0
if [ "${1:-}" = "--test" ]; then
  test_mode=1
  shift
fi
unit="${1:-exocortex-backup.service}"
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 0

subject="eXocortex-Backup fehlgeschlagen"
if [ "$test_mode" -eq 1 ]; then
  subject="TEST: eXocortex-Backup-Alarm (kein echter Fehler)"
  lines="(Testlauf von deploy/backup-alert.sh --test; kein Backup ist fehlgeschlagen.)"
else
  # The unit adds the systemd-journal group, so the system journal is readable
  # without sudo (which NoNewPrivileges would refuse anyway).
  lines="$(journalctl -u "$unit" -n 15 --no-pager -o cat 2>/dev/null \
    || echo '(kein Journal lesbar)')"
fi
body="Unit: $unit
Host: $(hostname)
Zeit: $(date -u '+%Y-%m-%d %H:%M UTC')

$lines"

if [ "${BACKUP_ALERT_VIA:-exocortex}" != "hermes" ]; then
  # shellcheck source=deploy/notify-lib.sh
  . deploy/notify-lib.sh
  printf '%s\n' "$body" \
    | EXOCORTEX_NOTIFY_WAIT="${BACKUP_ALERT_WAIT:-90}" exocortex_notify "$subject" "" "backup-$unit"
  case $? in
    0)
      echo "Alert for $unit delivered through eXocortex."
      exit 0
      ;;
    2) echo "eXocortex took the alert for $unit but reported no delivery; falling back to Hermes." >&2 ;;
    *) echo "eXocortex did not take the alert for $unit; falling back to Hermes." >&2 ;;
  esac
fi

out="$(mktemp -t backup-alert-XXXXXX)"
# --to is mandatory. Without it hermes prints its usage and sends nothing, and
# it still exits 0 while doing so, so the alarm fails without a trace.
# BACKUP_ALERT_HERMES is for the script's own test, which must not send.
"${BACKUP_ALERT_HERMES:-$HOME/.local/bin/hermes}" send \
  --to telegram \
  --subject "$subject" \
  "$body" > "$out" 2>&1 || true

# Sending must not take the alarm down, but its outcome belongs in the journal
# rather than in /dev/null: that is what hid the missing --to for months.
if grep -q '^Sent' "$out"; then
  echo "Alert for $unit delivered through Hermes: $(head -n 1 "$out")"
else
  echo "Alert for $unit NOT delivered. hermes said:" >&2
  cat "$out" >&2
fi
rm -f "$out"

exit 0
