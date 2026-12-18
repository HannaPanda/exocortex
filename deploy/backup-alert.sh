#!/usr/bin/env bash
# Tells Johanna that a backup unit failed.
#
#   deploy/backup-alert.sh <unit>          what OnFailure= runs
#   deploy/backup-alert.sh --test [unit]   the same path with a message marked
#                                          as a test, for checking the alarm
#                                          without breaking a backup
#
# First through eXocortex (issue #211, ADR-135 addendum): a message to the
# owner of the `notify`-only token in .env, on their own channels (devices,
# linked Telegram chat). When eXocortex does not answer or nobody listens,
# Hermes sends it, as it always did. A failed backup can mean a failing
# database, and then the first path fails fast and the second carries it.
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
  if printf '%s\n' "$body" | exocortex_notify "$subject" "" "backup-$unit"; then
    echo "Alert for $unit delivered through eXocortex."
    exit 0
  fi
  echo "eXocortex did not take the alert for $unit; falling back to Hermes." >&2
fi

out="$(mktemp -t backup-alert-XXXXXX)"
# --to is mandatory. Without it hermes prints its usage and sends nothing, and
# it still exits 0 while doing so, so the alarm fails without a trace.
/home/johanna/.local/bin/hermes send \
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
