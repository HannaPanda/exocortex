#!/usr/bin/env bash
# What a restore test needs, whichever snapshot it tests. Sourced after
# backup-lib.sh, never executed. `backup_verify_begin <folder>` opens the work
# directory `$work` under BACKUP_LOCAL_BASE/<folder> and makes sure that it and
# every scratch database are gone at the end, whatever happened.

declare -a scratch_dbs=()
cleanup() {
  rm -rf "$work"
  local entry container user db
  for entry in "${scratch_dbs[@]}"; do
    IFS='|' read -r container user db <<<"$entry"
    docker exec "$container" dropdb -U "$user" --if-exists "$db" >/dev/null 2>&1 || true
  done
}

# Not /tmp: the unit runs with PrivateTmp, and megacmd hands downloads off to a
# server process outside that namespace, which then cannot see the folder.
backup_verify_begin() {
  WORK_BASE="${BACKUP_LOCAL_BASE}/$1"
  mkdir -p "$WORK_BASE"
  work="$(mktemp -d "$WORK_BASE/verify.XXXXXX")"
  trap cleanup EXIT
}

# Downloads one file of the newest snapshot in $1 and checks it against the
# manifest that travelled with it.
fetch_verified() {
  local remote_root=$1 latest=$2 file=$3 out expected actual
  # megacmd's progress bar goes to stderr with null bytes in it, and is only
  # interesting when the transfer fails.
  out="$(mega-get "$remote_root/$latest/$file" "$work/" 2>&1 | tr -d '\0')" \
    || backup_die "Download von $file fehlgeschlagen: $out"
  expected="$(grep -F "$file" "$work/MANIFEST.txt" | awk '{print $1}')"
  actual="$(sha256sum "$work/$file" | awk '{print $1}')"
  [[ -n "$expected" && "$expected" == "$actual" ]] \
    || backup_die "Prüfsumme von $file weicht ab: Manifest ${expected:-fehlt}, geladen $actual."
  gpg --batch --yes --quiet --decrypt --pinentry-mode loopback \
    --passphrase-file "$BACKUP_PASSPHRASE_FILE" \
    --output "$work/${file%.gpg}" "$work/$file"
}

newest_snapshot() {
  mega-ls "$1" 2>/dev/null \
    | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{4}$' | sort -r | head -n 1
}

# Restores $4 into a fresh scratch database and returns the row counts of $6.
restore_into_scratch() {
  local container=$1 user=$2 scratch=$3 dump=$4
  scratch_dbs+=("$container|$user|$scratch")
  docker exec "$container" dropdb -U "$user" --if-exists "$scratch"
  docker exec "$container" createdb -U "$user" "$scratch"
  # pg_restore reports non-fatal noise (extension owners, missing roles) as
  # errors; --exit-on-error would fail the test on cosmetics, so the real check
  # is the row count each caller makes afterwards.
  docker exec -i "$container" pg_restore -U "$user" -d "$scratch" \
    --no-owner --no-privileges < "$dump" || true
}

count_in_scratch() {
  local container=$1 user=$2 scratch=$3 sql=$4
  docker exec "$container" psql -U "$user" -d "$scratch" -tAF' ' -c "$sql"
}
