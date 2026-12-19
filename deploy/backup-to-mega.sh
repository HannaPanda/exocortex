#!/usr/bin/env bash
# Encrypted snapshot of the eXocortex deployment, pushed to MEGA.
#
# A snapshot is a folder named after a UTC timestamp holding five files:
#
#   database.dump.gpg   pg_dump -Fc of the whole database, including the
#                       canonical Yjs state, the memory workspace and every
#                       account and API token.
#   objects-index.tsv.gpg
#                       every object of the bucket S3_* names (key, size,
#                       etag) and the increment that holds it. The objects
#                       themselves are uploaded once, into increments under
#                       /Backups/exocortex-objects/<stamp>/ (issue #272, step
#                       2; deploy/backup-lib.sh describes the layout). Before
#                       2026-12-10 a snapshot carried the whole bucket as
#                       `objects.tar.gz.gpg`, before 2026-11-26 the raw MinIO
#                       volume as `uploads.tar.gz.gpg`.
#   config.tar.gz.gpg   .env, the systemd units, the nginx site, the agent
#                       memory config. Without these a restore is handwork.
#   deletion-register.tsv.gpg
#                       the hashes of every deleted account and when it went
#                       (issue #150 stage 3, ADR-132), so the accounts a
#                       restored older dump brings back can be deleted again.
#   MANIFEST.txt        sizes, checksums, versions, git commit. Plain text on
#                       purpose: it must be readable without the passphrase.
#
# The database is dumped whole on every run; the objects are not. A run
# uploads only what is new or changed since the previous one, so a large
# bucket costs its size once, and no full copy of it stays on this disk: each
# part is deleted as soon as it is on MEGA.
#
# Redis is deliberately absent: it only holds BullMQ queues, which rebuild
# themselves from the outbox and from the next materialization run.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=deploy/backup-lib.sh
source "$REPO_ROOT/deploy/backup-lib.sh"

POSTGRES_CONTAINER="${BACKUP_POSTGRES_CONTAINER:-exocortex-postgres}"

PG_USER="$(backup_env_value POSTGRES_USER "$REPO_ROOT/.env")"; PG_USER="${PG_USER:-exocortex}"
PG_DB="$(backup_env_value POSTGRES_DB "$REPO_ROOT/.env")"; PG_DB="${PG_DB:-exocortex}"

backup_begin exocortex "${BACKUP_REMOTE_ROOT:-/Backups/exocortex}"

backup_log "Dumpe Datenbank $PG_DB."
docker exec "$POSTGRES_CONTAINER" pg_dump -U "$PG_USER" -d "$PG_DB" -Fc \
  | backup_encrypt_to "$BACKUP_SNAPSHOT_DIR/database.dump.gpg"

# After the dump, so the register names at least every deletion the dump has.
backup_log "Sichere das Löschregister."
register_entries="$(backup_deletion_register "$POSTGRES_CONTAINER" "$PG_USER" "$PG_DB")"
backup_encrypt_to "$BACKUP_SNAPSHOT_DIR/deletion-register.tsv.gpg" \
  < "$BACKUP_LOCAL_ROOT/deletion-register.tsv"

backup_log "Sichere den Objektspeicher inkrementell."
# BACKUP_OBJECTS_ENV_FILE points the run at another bucket, for testing the
# script against a throwaway MinIO without touching the real one.
backup_object_store "${BACKUP_OBJECTS_ENV_FILE:-$REPO_ROOT/.env}"
# The index of the last published snapshot, and per snapshot the increments it
# needs. Beside the snapshot folders, not in them: backup_publish uploads
# everything in there, and backup_prune_local removes only stamped folders.
state_dir="$BACKUP_LOCAL_ROOT/objects-state"
mkdir -p "$state_dir/refs"
work="$(mktemp -d "$BACKUP_LOCAL_ROOT/objects.XXXXXX")"
remove_work() { local status=$?; rm -rf "$work"; return "$status"; }
trap 'remove_work; backup_discard_on_failure' EXIT

# Without a local state (first run, or a rebuilt host) the newest snapshot on
# MEGA says what is already there. Only when there is none either does the run
# upload the whole bucket, as the base increment.
if [[ -e "$state_dir/index.tsv" ]]; then
  cp "$state_dir/index.tsv" "$work/previous.tsv"
else
  : > "$work/previous.tsv"
  latest="$(mega-ls "$BACKUP_REMOTE_ROOT" 2>/dev/null | grep -E "$BACKUP_STAMP_PATTERN" | sort -r | head -n 1 || true)"
  if [[ -n "$latest" ]] && mega-ls "$BACKUP_REMOTE_ROOT/$latest" 2>/dev/null | grep -qxF objects-index.tsv.gpg; then
    mkdir -p "$work/latest"
    backup_get "$BACKUP_REMOTE_ROOT/$latest/MANIFEST.txt" "$work/latest"
    backup_get "$BACKUP_REMOTE_ROOT/$latest/objects-index.tsv.gpg" "$work/latest"
    backup_check_sum "$work/latest/objects-index.tsv.gpg" "$work/latest/MANIFEST.txt"
    backup_decrypt "$work/latest/objects-index.tsv.gpg" "$work/previous.tsv"
    backup_log "Kein lokaler Stand, Objektindex aus $latest geholt."
  else
    backup_log "Kein Objektindex vorhanden, dieser Lauf sichert den ganzen Bucket als Basis."
  fi
fi

backup_object_listing "$work" "$work/listing.json"

# Compares the bucket with the previous index: an object whose key, size and
# etag are unchanged stays in the increment that already holds it, everything
# else goes into this run's increment, cut into parts.
read -r object_count object_bytes new_count new_bytes < <(python3 - \
  "$work/listing.json" "$work/previous.tsv" "$BACKUP_STAMP" "$BACKUP_OBJECT_PART_BYTES" \
  "$work/index.tsv" "$work/todo.tsv" <<'PY'
import json, sys

listing, previous_path, stamp, part_bytes, index_path, todo_path = sys.argv[1:]
part_bytes = int(part_bytes)
current = {}
with open(listing, encoding="utf-8") as lines:
    for line in lines:
        if not line.strip():
            continue
        entry = json.loads(line)
        if entry.get("status") != "success":
            sys.exit("mc ls: " + json.dumps(entry.get("error", entry))[:300])
        if entry.get("type") != "file":
            continue
        key = entry["key"]
        # A personal data export (issue #150, ADR-128) is a derived copy that
        # expires within days; a backup would keep it for as long as the
        # increment lives, which is exactly what its expiry is there to stop.
        if key.startswith("account-exports/"):
            continue
        # A voice message's audio (issue #211, ADR-136) lives for the seconds
        # of its call and is never kept; a backup must not keep it either.
        if key.startswith("transcriptions/"):
            continue
        if any(c in key for c in "\t\n\r") or key.startswith("/") or ".." in key.split("/"):
            sys.exit("Objektschlüssel, den das Backup nicht ablegen kann: " + repr(key))
        current[key] = (int(entry["size"]), entry.get("etag", ""))

previous = {}
with open(previous_path, encoding="utf-8") as lines:
    for line in lines:
        inc, part, size, etag, key = line.rstrip("\n").split("\t", 4)
        previous[key] = (inc, part, int(size), etag)

index, todo = [], []
part, filled, new_bytes = 1, 0, 0
for key in sorted(current):
    size, etag = current[key]
    known = previous.get(key)
    if known and known[2] == size and known[3] == etag:
        index.append((known[0], known[1], size, etag, key))
        continue
    if filled > 0 and filled + size > part_bytes:
        part, filled = part + 1, 0
    filled += size
    new_bytes += size
    index.append((stamp, str(part), size, etag, key))
    todo.append((str(part), size, key))

with open(index_path, "w", encoding="utf-8") as out:
    out.writelines("\t".join(map(str, row)) + "\n" for row in index)
with open(todo_path, "w", encoding="utf-8") as out:
    out.writelines("\t".join(map(str, row)) + "\n" for row in todo)
print(len(index), sum(size for size, _ in current.values()), len(todo), new_bytes)
PY
)
[[ -n "$object_count" ]] || backup_die "Abgleich des Objektspeichers fehlgeschlagen."

live_attachments="$(docker exec "$POSTGRES_CONTAINER" psql -U "$PG_USER" -d "$PG_DB" -tAc \
  'select count(*) from attachment where "deletedAt" is null')"
# An empty bucket next to live attachments is a wrong bucket or wrong keys, not
# an empty deployment. Better no snapshot than one that looks complete.
(( object_count > 0 || live_attachments == 0 )) \
  || backup_die "Objektspeicher leer, aber $live_attachments Anhänge in der Datenbank."
backup_log "$object_count Objekte, $object_bytes Bytes; neu oder geändert: $new_count Objekte, $new_bytes Bytes."

# One part at a time: download, pack, encrypt, upload, delete. An object that
# vanished between the listing and the download (deleted in the meantime) is
# left out of the index; one that is there but cannot be read fails the run.
increment_remote="$BACKUP_OBJECTS_REMOTE_ROOT/$BACKUP_STAMP"
: > "$work/vanished"
: > "$work/increment-sums"
for part in $(cut -f1 "$work/todo.tsv" | sort -nu); do
  part_name="$(printf 'part-%04d.tar.gz.gpg' "$part")"
  mkdir -p "$work/part/objects"
  awk -F'\t' -v p="$part" '$1 == p { print $3 }' "$work/todo.tsv" > "$work/part/keys"
  backup_mc_sh "$work/part" rw '
    : > /work/vanished
    while IFS= read -r key; do
      mc cp --quiet "store/$BUCKET/$key" "/work/objects/$key" </dev/null >/dev/null 2>&1 && continue
      if mc stat "store/$BUCKET/$key" </dev/null >/dev/null 2>&1; then
        echo "Objekt nicht lesbar: $key" >&2
        exit 1
      fi
      echo "$key" >> /work/vanished
    done < /work/keys'
  cat "$work/part/vanished" >> "$work/vanished"
  while IFS=$'\t' read -r _ size key; do
    file="$work/part/objects/$key"
    [[ -e "$file" ]] || continue
    [[ "$(stat -c %s "$file")" == "$size" ]] \
      || backup_die "Objekt $key hat $(stat -c %s "$file") statt $size Bytes."
  done < <(awk -F'\t' -v p="$part" '$1 == p' "$work/todo.tsv")
  if [[ -n "$(find "$work/part/objects" -type f -print -quit)" ]]; then
    tar czf - -C "$work/part/objects" . | backup_encrypt_to "$work/$part_name"
    (cd "$work" && sha256sum "./$part_name") >> "$work/increment-sums"
    backup_put "$work/$part_name" "$increment_remote"
    rm -f "$work/$part_name"
  fi
  rm -rf "$work/part"
done

if [[ -s "$work/vanished" ]]; then
  backup_log "$(wc -l < "$work/vanished") Objekte sind während des Laufs verschwunden und fehlen im Index."
  awk -F'\t' 'NR == FNR { gone[$0] = 1; next } !($5 in gone)' \
    "$work/vanished" "$work/index.tsv" > "$work/index.kept"
  mv "$work/index.kept" "$work/index.tsv"
  object_count="$(wc -l < "$work/index.tsv")"
fi

# The increment's own manifest goes up last: an increment folder without one
# is the leftover of a run that died, and pruning removes it once no snapshot
# names it.
if [[ -s "$work/increment-sums" ]]; then
  {
    echo "exocortex objects increment $BACKUP_STAMP"
    echo "parts:      $(wc -l < "$work/increment-sums"), $new_count Objekte, $new_bytes Bytes"
    echo "cipher:     GPG symmetric AES256"
    echo
    cat "$work/increment-sums"
  } > "$work/MANIFEST.txt"
  backup_put "$work/MANIFEST.txt" "$increment_remote"
  increment_note="$increment_remote ($(wc -l < "$work/increment-sums") Teile)"
else
  increment_note="keins, nichts neu"
fi
backup_encrypt_to "$BACKUP_SNAPSHOT_DIR/objects-index.tsv.gpg" < "$work/index.tsv"
increments="$(cut -f1 "$work/index.tsv" | sort -u | tr '\n' ' ' | sed 's/ $//')"

backup_log "Packe Konfiguration."
config_files=(
  "$REPO_ROOT/.env"
  /etc/systemd/system/exocortex-*.service
  /etc/systemd/system/exocortex-*.timer
  /etc/nginx/sites-available/exocortex
  "$HOME/.claude/exocortex-memory.json"
)
existing_config=()
for path in "${config_files[@]}"; do
  [[ -r "$path" ]] && existing_config+=("$path")
done
tar czf - --absolute-names "${existing_config[@]}" \
  | backup_encrypt_to "$BACKUP_SNAPSHOT_DIR/config.tar.gz.gpg"

backup_manifest <<EOF
git:        $(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unbekannt)
postgres:   $(docker exec "$POSTGRES_CONTAINER" postgres --version 2>/dev/null || echo unbekannt)
objects:    $object_count Objekte, $object_bytes Bytes, $live_attachments Anhänge in der Datenbank
increment:  $new_count neu oder geändert, $new_bytes Bytes; $increment_note
increments: $increments
config:     ${existing_config[*]}
register:   $register_entries gelöschte Konten
EOF

backup_publish

# Only now is the new index the state the next run compares against: had the
# publish failed, the next run would compare against the last published one
# and upload this run's objects again, which costs space but loses nothing.
cp "$work/index.tsv" "$state_dir/index.tsv.new"
mv "$state_dir/index.tsv.new" "$state_dir/index.tsv"
printf '%s\n' $increments > "$state_dir/refs/$BACKUP_STAMP"
rm -rf "$work"

# An increment is kept while any snapshot on MEGA still names it, so every
# retained snapshot can be restored as it was, deleted files included. The
# list of retained snapshots comes from backup_prune_remote above. A snapshot
# whose needs cannot be read keeps every increment, rather than guessing.
prune_increments() {
  local -a snaps incs
  mapfile -t snaps < <(mega-ls "$BACKUP_REMOTE_ROOT" 2>/dev/null | grep -E "$BACKUP_STAMP_PATTERN" | sort)
  if ! printf '%s\n' "${snaps[@]}" | grep -qxF "$BACKUP_STAMP"; then
    backup_log "Eigener Snapshot fehlt in der Liste, Inkremente bleiben unangetastet."
    return 0
  fi
  local -A wanted=()
  local snap refs inc fetched
  for snap in "${snaps[@]}"; do
    refs="$state_dir/refs/$snap"
    if [[ ! -e "$refs" ]]; then
      fetched="$(mktemp -d "$BACKUP_LOCAL_ROOT/refs.XXXXXX")"
      # Snapshots before the incremental backup carry their objects inside and
      # need no increment; any other manifest without the line is unreadable.
      if mega-get "$BACKUP_REMOTE_ROOT/$snap/MANIFEST.txt" "$fetched/" >/dev/null 2>&1 \
        && grep -qE '^increments:|(objects|uploads)\.tar\.gz\.gpg' "$fetched/MANIFEST.txt"; then
        sed -n 's/^increments: *//p' "$fetched/MANIFEST.txt" | tr ' ' '\n' | sed '/^$/d' > "$refs"
        rm -rf "$fetched"
      else
        rm -rf "$fetched"
        backup_log "MANIFEST von $snap nicht lesbar, Inkremente bleiben unangetastet."
        return 0
      fi
    fi
    while IFS= read -r inc; do
      [[ -n "$inc" ]] && wanted["$inc"]=1
    done < "$refs"
  done
  for refs in "$state_dir/refs"/*; do
    [[ -e "$refs" ]] || continue
    printf '%s\n' "${snaps[@]}" | grep -qxF "$(basename "$refs")" || rm -f "$refs"
  done
  mapfile -t incs < <(mega-ls "$BACKUP_OBJECTS_REMOTE_ROOT" 2>/dev/null | grep -E "$BACKUP_STAMP_PATTERN")
  for inc in "${incs[@]}"; do
    [[ -n "${wanted[$inc]:-}" ]] && continue
    backup_log "Verwerfe Inkrement $inc, kein Snapshot braucht es mehr."
    mega-rm -r -f "$BACKUP_OBJECTS_REMOTE_ROOT/$inc" >/dev/null
  done
}
prune_increments
