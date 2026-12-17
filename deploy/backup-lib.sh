#!/usr/bin/env bash
# Shared machinery for the snapshot scripts next to this file. Sourced, never
# executed. A caller runs three things in order:
#
#   backup_begin <name> <remote-root>   claim the lock, open a snapshot folder
#   ... produce files, each through backup_encrypt_to ...
#   backup_manifest <<< "extra: lines"  write the plain-text inventory
#   backup_publish                      upload, verify, prune, record success
#
# Everything a caller can get wrong lives here exactly once: the retention
# arithmetic in particular, because a bug in it deletes backups rather than
# failing loudly.

BACKUP_LOCAL_BASE="${BACKUP_LOCAL_BASE:-/var/backups}"
BACKUP_PASSPHRASE_FILE="${BACKUP_PASSPHRASE_FILE:-/etc/exocortex/backup-passphrase}"

# Retention. The buckets overlap on purpose: a snapshot survives if any one of
# them still wants it.
BACKUP_KEEP_LATEST="${BACKUP_KEEP_LATEST:-8}"
BACKUP_KEEP_DAILY="${BACKUP_KEEP_DAILY:-14}"
BACKUP_KEEP_WEEKLY="${BACKUP_KEEP_WEEKLY:-8}"
BACKUP_KEEP_MONTHLY="${BACKUP_KEEP_MONTHLY:-6}"
BACKUP_KEEP_LOCAL="${BACKUP_KEEP_LOCAL:-4}"

backup_log() { printf '%s %s: %s\n' "$(date -u +%H:%M:%S)" "${BACKUP_NAME:-backup}" "$*"; }
backup_die() { printf '%s: %s\n' "${BACKUP_NAME:-backup}" "$*" >&2; exit 1; }

# Reads the value of one key out of an env file without sourcing it: sourcing
# would let a secret containing a `$` expand into something else and would drag
# unrelated variables into this process.
backup_env_value() {
  local key=$1 file=$2
  sed -n "s/^$key=//p" "$file" | tail -n 1 | tr -d '"'"'"
}

# --- Object storage -----------------------------------------------------------
# The uploads live in whatever S3-compatible bucket the deployment's S3_*
# variables name: the local MinIO once, an external provider since issue #272.
# Both directions (backup and restore) go through `mc`, run from the image the
# compose file already pulls for MinIO, so nothing new is installed on the host
# and no image is pulled at backup time.

backup_mc_image() {
  local image
  image="$(sed -n 's/^ *image: *\(pgsty\/silo:[^ ]*\).*/\1/p' "$REPO_ROOT/docker-compose.yml" | head -n 1)"
  printf '%s\n' "${BACKUP_MC_IMAGE:-${image:-pgsty/silo:RELEASE.2026-11-12T00-00-00Z}}"
}

# Percent-encodes stdin for the userinfo part of a URL. Read from stdin, never
# from an argument, so a secret does not appear in the process list.
backup_urlencode() {
  python3 -c 'import sys, urllib.parse; sys.stdout.write(urllib.parse.quote(sys.stdin.read(), safe=""))'
}

# Points the `store` alias at the bucket an env file names (default: the
# deployment's .env) and sets BACKUP_OBJECT_BUCKET. The alias travels as
# MC_HOST_store in the environment, so the keys never reach a command line.
backup_object_store() {
  local env_file=${1:-$REPO_ROOT/.env} endpoint key secret
  endpoint="$(backup_env_value S3_ENDPOINT "$env_file")"
  key="$(backup_env_value S3_ACCESS_KEY_ID "$env_file" | tr -d '\n' | backup_urlencode)"
  secret="$(backup_env_value S3_SECRET_ACCESS_KEY "$env_file" | tr -d '\n' | backup_urlencode)"
  BACKUP_OBJECT_BUCKET="$(backup_env_value S3_BUCKET "$env_file")"
  [[ -n "$endpoint" && -n "$key" && -n "$secret" && -n "$BACKUP_OBJECT_BUCKET" ]] \
    || backup_die "S3_ENDPOINT, S3_BUCKET oder die Schlüssel fehlen in $env_file."
  MC_HOST_store="${endpoint%%://*}://${key}:${secret}@${endpoint#*://}"
  export MC_HOST_store
  # Only to blank it out of an error message, never exported.
  BACKUP_OBJECT_HOST="${endpoint#*://}"
  BACKUP_OBJECT_HOST="${BACKUP_OBJECT_HOST%%/*}"
}

# Lists the whole bucket as mc's JSON lines into <out-file>, trying three times
# with a pause in between: on 2026-12-15 two scheduled runs in a row failed
# here and the next one a few minutes later did not. `mc --json` writes its
# error to stdout, so without this the reason went into a file the run deletes
# and the journal said nothing. The message is logged without bucket and host.
# Usage: backup_object_listing <host-dir> <out-file>
backup_object_listing() {
  local dir=$1 out=$2 attempt reason
  for attempt in 1 2 3; do
    if backup_mc "$dir" ro ls --recursive --json "store/$BACKUP_OBJECT_BUCKET" > "$out" 2> "$out.err"; then
      rm -f "$out.err"
      return 0
    fi
    reason="$(python3 -I - "$out" "$out.err" "$BACKUP_OBJECT_BUCKET" "${BACKUP_OBJECT_HOST:-}" <<'PY'
import json, re, sys

out, err, bucket, host = sys.argv[1:]
parts = []
with open(out, encoding="utf-8", errors="replace") as lines:
    for line in lines:
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if entry.get("status") == "success":
            continue
        error = entry.get("error") or {}
        cause = error.get("cause") or {}
        parts += [str(error.get("message", "")), str(cause.get("message", ""))]
with open(err, encoding="utf-8", errors="replace") as text:
    parts.append(text.read())
reason = " ".join(" ".join(p.split()) for p in parts if p.strip())
for secret in (bucket, host):
    if secret:
        reason = reason.replace(secret, "<…>")
reason = re.sub(r"[a-z][a-z0-9+.-]*://\S+", "<…>", reason)
print(reason[:300] or "keine Meldung")
PY
)"
    rm -f "$out.err"
    backup_log "Objektliste, Versuch $attempt von 3 fehlgeschlagen: $reason"
    (( attempt < 3 )) && sleep $(( attempt * 30 ))
  done
  backup_die "Objektliste nach drei Versuchen nicht lesbar."
}

# Runs `mc` with the `store` alias and one host directory mounted at /objects.
# Usage: backup_mc <host-dir> <ro|rw> <mc arguments...>
# Host network, because the local MinIO only listens on 127.0.0.1; the caller's
# uid, so the files it writes belong to the caller and not to root.
backup_mc() {
  local dir=$1 mode=$2
  shift 2
  docker run --rm --network host --user "$(id -u):$(id -g)" \
    -e MC_HOST_store -e MC_CONFIG_DIR=/tmp/mc \
    -v "$dir:/objects:$mode" --entrypoint mc "$(backup_mc_image)" "$@"
}

# Runs a shell script inside the same image, with the `store` alias, the bucket
# as $BUCKET and one host directory mounted at /work. For loops over many keys:
# one container instead of one per object.
# Usage: backup_mc_sh <host-dir> <ro|rw> <script>
backup_mc_sh() {
  local dir=$1 mode=$2 script=$3
  BUCKET="$BACKUP_OBJECT_BUCKET" docker run --rm --network host --user "$(id -u):$(id -g)" \
    -e MC_HOST_store -e MC_CONFIG_DIR=/tmp/mc -e BUCKET \
    -v "$dir:/work:$mode" --entrypoint sh "$(backup_mc_image)" -c "$script"
}

# --- Incremental objects (issue #272, step 2) ---------------------------------
# The objects do not travel in every snapshot any more. Each run uploads only
# what is new or changed since the last one, as an increment of its own under
# BACKUP_OBJECTS_REMOTE_ROOT/<stamp>/ (part-NNNN.tar.gz.gpg plus MANIFEST.txt),
# and the snapshot carries objects-index.tsv.gpg: one line per object of the
# bucket at that moment, naming the increment and part that hold it.
#
#   <increment stamp> TAB <part> TAB <size> TAB <etag> TAB <key>
#
# A part is cut at BACKUP_OBJECT_PART_BYTES, so a run never holds more than
# about one part on this disk, however large the bucket is.

BACKUP_OBJECTS_REMOTE_ROOT="${BACKUP_OBJECTS_REMOTE_ROOT:-/Backups/exocortex-objects}"
BACKUP_OBJECT_PART_BYTES="${BACKUP_OBJECT_PART_BYTES:-1073741824}"
BACKUP_STAMP_PATTERN='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{4}$'

# Uploads one file into a remote folder and reads the folder back.
backup_put() {
  local file=$1 remote_dir=$2 transfer_log
  mega-mkdir -p "$remote_dir" >/dev/null 2>&1 || true
  # megacmd paints a progress bar on stderr, with null bytes in it.
  if ! transfer_log="$(mega-put "$file" "$remote_dir/" 2>&1 </dev/null | tr -d '\0')"; then
    backup_die "Upload von $(basename "$file") fehlgeschlagen: $transfer_log"
  fi
  mega-ls "$remote_dir" 2>/dev/null | grep -qxF "$(basename "$file")" \
    || backup_die "$(basename "$file") fehlt nach dem Upload in $remote_dir."
}

# Downloads one remote file into a local folder.
backup_get() {
  local remote=$1 dir=$2 out
  out="$(mega-get "$remote" "$dir/" 2>&1 </dev/null | tr -d '\0')" \
    || backup_die "Download von $remote fehlgeschlagen: $out"
}

# Fails unless file $1 has the checksum manifest $2 names for it.
backup_check_sum() {
  backup_check_sum_of "$(basename "$1")" "$(sha256sum "$1" | awk '{print $1}')" "$2"
}

# Fails unless the SHA-256 $2 is the one manifest $3 names for file name $1.
backup_check_sum_of() {
  local name=$1 actual=$2 manifest=$3 expected
  expected="$(grep -F " ./$name" "$manifest" | awk '{print $1}')"
  [[ -n "$expected" && "$expected" == "$actual" ]] \
    || backup_die "Prüfsumme von $name weicht ab: Manifest ${expected:-fehlt}, geladen ${actual:-nichts}."
}

# Writes one remote file to stdout without a copy on this disk (issue #272,
# step 2b). Not `mega-cat`: megacmd 2.7 hands its chunks out of order there,
# so the bytes differ from the file. Not webdav either, which keeps what it
# served in a disk cache under ~/.megaCmd. Its FTP server streams from memory:
# the file is served on loopback for the length of one download and withdrawn
# again. Streaming skips megacmd's own whole-file check, so every caller checks
# the SHA-256 of what arrived against a manifest.
backup_stream() {
  local remote=$1 served url status=0
  served="$(mega-ftp "$remote" 2>&1 </dev/null | tr -d '\0')" || true
  url="$(grep -oE 'ftp://127\.0\.0\.1:[0-9]+/[^ ]+' <<<"$served" | head -n 1)"
  if [[ -z "$url" ]]; then
    printf 'mega-ftp bietet %s nicht an: %s\n' "$remote" "$served" >&2
    return 1
  fi
  curl -fsS --max-time 14400 "$url" </dev/null || status=$?
  mega-ftp -d "$remote" >/dev/null 2>&1 </dev/null || true
  return "$status"
}

# Decrypts $1 to $2 ("-" for stdout).
backup_decrypt() {
  gpg --batch --yes --quiet --decrypt --pinentry-mode loopback \
    --passphrase-file "$BACKUP_PASSPHRASE_FILE" --output "$2" "$1"
}

# --- The register of deleted accounts (issue #150 stage 3, ADR-132) ---------
# A restored older database brings back every account deleted since. So each
# snapshot carries the register of deleted accounts as a file of its own,
# deletion-register.tsv.gpg, and the newest one is at hand whichever database
# is restored: one line per account, the SHA-256 of its id TAB when it went,
# never an id, a name or an address. `pnpm account-deletions:reapply <file>`
# deletes them again after a restore (deploy/README.md, "Restoring").
#
# The plain copy beside the snapshots, $BACKUP_LOCAL_ROOT/deletion-register.tsv,
# is the union of every register this host has read, so a register that a
# restore shortened is whole again in the next snapshot. A database without the
# table (older than the register) adds nothing and fails nothing.
# Usage: backup_deletion_register <postgres-container> <user> <database>
# Writes the merged register to $BACKUP_LOCAL_ROOT/deletion-register.tsv and
# prints how many entries it holds.
backup_deletion_register() {
  local container=$1 user=$2 db=$3 register="$BACKUP_LOCAL_ROOT/deletion-register.tsv" fetched
  fetched="$(mktemp "$BACKUP_LOCAL_ROOT/register.XXXXXX")"
  if [[ "$(docker exec "$container" psql -U "$user" -d "$db" -Atqc \
    "select to_regclass('public.account_deletion_register') is not null")" == "t" ]]; then
    docker exec "$container" psql -U "$user" -d "$db" -v ON_ERROR_STOP=1 -Atqc \
      "copy (select \"accountHash\", to_char(\"deletedAt\", 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
             from account_deletion_register) to stdout" > "$fetched" \
      || { rm -f "$fetched"; backup_die "Löschregister nicht lesbar."; }
  fi
  [[ -e "$register" ]] && cat "$register" >> "$fetched"
  # One line per hash, its earliest time; anything that is not an entry stops
  # the run rather than travel on in every later snapshot.
  if grep -qvE '^[0-9a-f]{64}'$'\t''[0-9T:.Z-]+$' "$fetched"; then
    rm -f "$fetched"
    backup_die "Löschregister enthält eine Zeile, die kein Eintrag ist."
  fi
  LC_ALL=C sort -t $'\t' -k1,1 -k2,2 "$fetched" | awk -F'\t' '!seen[$1]++' > "$register.new"
  mv "$register.new" "$register"
  rm -f "$fetched"
  wc -l < "$register"
}

backup_begin() {
  BACKUP_NAME="$1"
  BACKUP_REMOTE_ROOT="$2"
  BACKUP_LOCAL_ROOT="$BACKUP_LOCAL_BASE/$BACKUP_NAME"

  [[ -r "$BACKUP_PASSPHRASE_FILE" ]] \
    || backup_die "Passphrase $BACKUP_PASSPHRASE_FILE nicht lesbar."
  mkdir -p "$BACKUP_LOCAL_ROOT"

  # Two runs must never overlap: the second would fight the first for the MEGA
  # session and could upload a half-written dump.
  exec 9>"$BACKUP_LOCAL_ROOT/.lock"
  flock -n 9 || backup_die "Ein anderer Lauf hält noch das Lock."

  # Nor may two runs share a stamp: the second would write into the first's
  # folders, and with the incremental objects that replaces parts the first
  # run's index still points at. A run that starts in the minute the previous
  # one started in waits for the next.
  local previous_stamp=""
  [[ -r "$BACKUP_LOCAL_ROOT/last-stamp" ]] && previous_stamp="$(<"$BACKUP_LOCAL_ROOT/last-stamp")"
  BACKUP_STAMP="$(date -u +%Y-%m-%dT%H%M)"
  while [[ "$BACKUP_STAMP" == "$previous_stamp" ]]; do
    sleep 5
    BACKUP_STAMP="$(date -u +%Y-%m-%dT%H%M)"
  done
  printf '%s\n' "$BACKUP_STAMP" > "$BACKUP_LOCAL_ROOT/last-stamp"
  BACKUP_SNAPSHOT_DIR="$BACKUP_LOCAL_ROOT/$BACKUP_STAMP"

  mkdir -p "$BACKUP_SNAPSHOT_DIR"
  trap backup_discard_on_failure EXIT
  backup_log "Snapshot $BACKUP_STAMP beginnt."
}

# A run that dies half way must not leave a torn snapshot that a later restore
# could mistake for a good one.
backup_discard_on_failure() {
  local status=$?
  if (( status != 0 )) && [[ -n "${BACKUP_SNAPSHOT_DIR:-}" && -d "$BACKUP_SNAPSHOT_DIR" ]]; then
    backup_log "Lauf fehlgeschlagen (exit $status), verwerfe $BACKUP_SNAPSHOT_DIR."
    rm -rf "$BACKUP_SNAPSHOT_DIR"
  fi
}

# Reads plaintext on stdin, writes ciphertext to $1. --compress-algo none: the
# inputs are compressed already, a second pass only costs CPU.
backup_encrypt_to() {
  gpg --batch --yes --quiet --symmetric --cipher-algo AES256 \
    --compress-algo none --pinentry-mode loopback \
    --passphrase-file "$BACKUP_PASSPHRASE_FILE" --output "$1"
}

# Writes MANIFEST.txt: the caller's extra lines on stdin, then the checksums.
# Plain text on purpose, so a stranger to the passphrase can still see what a
# snapshot holds and whether it arrived intact.
backup_manifest() {
  {
    echo "$BACKUP_NAME snapshot $BACKUP_STAMP"
    echo "host:       $(hostname)"
    cat
    echo "cipher:     GPG symmetric AES256"
    echo
    (cd "$BACKUP_SNAPSHOT_DIR" && sha256sum ./*.gpg)
  } > "$BACKUP_SNAPSHOT_DIR/MANIFEST.txt"
}

backup_publish() {
  backup_log "Lade nach $BACKUP_REMOTE_ROOT/$BACKUP_STAMP hoch."
  mega-mkdir -p "$BACKUP_REMOTE_ROOT/$BACKUP_STAMP" >/dev/null 2>&1 || true

  local file transfer_log
  for file in "$BACKUP_SNAPSHOT_DIR"/*; do
    # megacmd paints a progress bar on stderr, with null bytes in it. Swallow
    # both, but keep the text around to print if a transfer actually fails.
    if ! transfer_log="$(mega-put "$file" "$BACKUP_REMOTE_ROOT/$BACKUP_STAMP/" 2>&1 | tr -d '\0')"; then
      backup_die "Upload von $(basename "$file") fehlgeschlagen: $transfer_log"
    fi
  done

  # Trust nothing that was not read back. A silent upload failure is the one
  # failure mode that stays invisible until the day it matters.
  local listing name
  listing="$(mega-ls "$BACKUP_REMOTE_ROOT/$BACKUP_STAMP" 2>/dev/null || true)"
  for file in "$BACKUP_SNAPSHOT_DIR"/*; do
    name="$(basename "$file")"
    grep -qxF "$name" <<<"$listing" \
      || backup_die "$name fehlt nach dem Upload in $BACKUP_REMOTE_ROOT/$BACKUP_STAMP."
  done

  backup_prune_remote
  backup_prune_local

  trap - EXIT
  date -u +%s > "$BACKUP_LOCAL_ROOT/last-success"
  backup_log "Fertig: $(du -sh "$BACKUP_SNAPSHOT_DIR" | cut -f1) in $BACKUP_REMOTE_ROOT/$BACKUP_STAMP."
}

backup_prune_remote() {
  local -a snaps
  mapfile -t snaps < <(mega-ls "$BACKUP_REMOTE_ROOT" 2>/dev/null \
    | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{4}$' | sort -r)
  (( ${#snaps[@]} )) || return 0

  local -A keep=()
  local i=0 snap
  for snap in "${snaps[@]}"; do
    (( i++ < BACKUP_KEEP_LATEST )) && keep["$snap"]=1
  done

  keep_bucket() {
    # Snapshots are sorted newest first, so the first hit in a bucket is the
    # one worth keeping.
    local mode=$1 limit=$2 count=0 key
    local -A seen=()
    for snap in "${snaps[@]}"; do
      case "$mode" in
        day)   key="${snap:0:10}" ;;
        week)  key="$(date -u -d "${snap:0:10}" +%G-W%V)" ;;
        month) key="${snap:0:7}" ;;
      esac
      [[ -n "${seen[$key]:-}" ]] && continue
      seen["$key"]=1
      (( ++count > limit )) && break
      keep["$snap"]=1
    done
  }
  keep_bucket day "$BACKUP_KEEP_DAILY"
  keep_bucket week "$BACKUP_KEEP_WEEKLY"
  keep_bucket month "$BACKUP_KEEP_MONTHLY"

  for snap in "${snaps[@]}"; do
    [[ -n "${keep[$snap]:-}" ]] && continue
    backup_log "Verwerfe alten Snapshot $snap."
    mega-rm -r -f "$BACKUP_REMOTE_ROOT/$snap" >/dev/null
  done
}

# Local copies are a convenience, not the backup. Keep a handful.
backup_prune_local() {
  local -a local_snaps snap
  mapfile -t local_snaps < <(find "$BACKUP_LOCAL_ROOT" -mindepth 1 -maxdepth 1 -type d \
    -regextype posix-extended -regex '.*/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{4}$' \
    -printf '%f\n' | sort -r)
  for snap in "${local_snaps[@]:$BACKUP_KEEP_LOCAL}"; do
    rm -rf "${BACKUP_LOCAL_ROOT:?}/$snap"
  done
}
