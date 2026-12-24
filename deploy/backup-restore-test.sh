#!/usr/bin/env bash
# Proves that the newest snapshots on MEGA can actually be restored.
#
# A backup nobody ever restored is a guess. This pulls the
# latest snapshot back out of MEGA (not out of the local copy, so the upload
# path is tested too), checks it against the manifest checksum, loads it into a
# throwaway database next to the live one and fails unless the tables a restore
# would need come back populated. Every scratch database is dropped again at the
# end, whatever happened.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=deploy/backup-lib.sh
source "$REPO_ROOT/deploy/backup-lib.sh"
BACKUP_NAME=backup-verify

# shellcheck source=deploy/backup-verify-lib.sh
source "$REPO_ROOT/deploy/backup-verify-lib.sh"
backup_verify_begin exocortex

# --- eXocortex ---------------------------------------------------------------

exo_root="${BACKUP_REMOTE_ROOT:-/Backups/exocortex}"
# How much of the bucket the test writes back, at most (issue #272, step 2b).
BACKUP_VERIFY_SAMPLE_BYTES="${BACKUP_VERIFY_SAMPLE_BYTES:-2147483648}"
exo_latest="$(newest_snapshot "$exo_root")"
[[ -n "$exo_latest" ]] || backup_die "In $exo_root liegt kein Snapshot."
backup_log "Prüfe eXocortex-Snapshot $exo_latest."

mega-get "$exo_root/$exo_latest/MANIFEST.txt" "$work/" >/dev/null 2>&1 \
  || backup_die "MANIFEST.txt aus $exo_latest nicht ladbar."
fetch_verified "$exo_root" "$exo_latest" database.dump.gpg

exo_user="$(backup_env_value POSTGRES_USER "$REPO_ROOT/.env")"; exo_user="${exo_user:-exocortex}"
restore_into_scratch exocortex-postgres "$exo_user" exocortex_restore_test "$work/database.dump"
read -r documents yjs workspaces users attachments < <(count_in_scratch \
  exocortex-postgres "$exo_user" exocortex_restore_test \
  'select
     (select count(*) from document),
     (select count(*) from document_content where "yjsState" is not null),
     (select count(*) from workspace),
     (select count(*) from "user"),
     (select count(*) from attachment)')

# The Yjs state is the canonical document content (ADR-004/005). A dump that
# restores rows but no binary state would look fine and be worthless.
(( documents > 0 && yjs > 0 && workspaces > 0 && users > 0 )) \
  || backup_die "eXocortex-Restore leer: $documents Dokumente, $yjs Yjs-States, $workspaces Workspaces, $users Nutzer."
backup_log "eXocortex OK: $documents Dokumente, $yjs Yjs-States, $workspaces Workspaces, $users Nutzer, $attachments Anhänge aus $exo_latest."

# --- eXocortex: the register of deleted accounts (issue #150 stage 3) ---------
# The snapshot's register has to name at least every deletion its own dump
# knows, or a restore from it could not delete them again (ADR-132).
if grep -qF deletion-register.tsv.gpg "$work/MANIFEST.txt"; then
  fetch_verified "$exo_root" "$exo_latest" deletion-register.tsv.gpg
  count_in_scratch exocortex-postgres "$exo_user" exocortex_restore_test \
    'select "accountHash" from account_deletion_register' | LC_ALL=C sort > "$work/register-db"
  cut -f1 "$work/deletion-register.tsv" | LC_ALL=C sort > "$work/register-file"
  register_missing="$(LC_ALL=C comm -23 "$work/register-db" "$work/register-file" | wc -l)"
  (( register_missing == 0 )) \
    || backup_die "Dem Löschregister in $exo_latest fehlen $register_missing Einträge seiner Datenbank."
  backup_log "Löschregister OK: $(wc -l < "$work/register-file") Einträge in $exo_latest."
else
  backup_log "Snapshot $exo_latest trägt noch kein Löschregister."
fi

# --- eXocortex: the uploads ----------------------------------------------------
# Three questions. Does the snapshot hold every object the restored database
# points at, with the size the database recorded? Is every object in the
# backup intact? And can a restore write them into a bucket again? The last two
# are answered by running the real restore script against a throwaway MinIO
# that has no published port beyond loopback and is removed with its data at
# exit. Since issue #272 step 2b it streams and checks every part and every
# object (SHA-256 of the part, size and ETag of each object), but writes back
# only a sample: the largest objects, the newest and a random rest, together at
# most BACKUP_VERIFY_SAMPLE_BYTES. So the test needs that much disk, not the
# bucket's size.

# Since 2026-12-10 a snapshot names its objects in objects-index.tsv.gpg and
# the restore script fetches them from the increments; between 2026-11-26 and
# then it carried them in objects.tar.gz.gpg.
restore_source=""
if grep -qF objects-index.tsv.gpg "$work/MANIFEST.txt"; then
  fetch_verified "$exo_root" "$exo_latest" objects-index.tsv.gpg
  cut -f5 "$work/objects-index.tsv" | sort > "$work/archive-keys"
  restore_source="$exo_latest"
elif grep -qF objects.tar.gz.gpg "$work/MANIFEST.txt"; then
  fetch_verified "$exo_root" "$exo_latest" objects.tar.gz.gpg
  tar tzf "$work/objects.tar.gz" | grep -v '/$' | sed 's#^\./##' | sort > "$work/archive-keys"
  restore_source="$work/objects.tar.gz"
fi

if [[ -n "$restore_source" ]]; then
  count_in_scratch exocortex-postgres "$exo_user" exocortex_restore_test \
    'select "storageKey" from attachment where "deletedAt" is null
     union all
     select "previewKey" from attachment where "deletedAt" is null and "previewKey" is not null' \
    | sort > "$work/database-keys"
  missing="$(comm -23 "$work/database-keys" "$work/archive-keys" | wc -l)"
  archived="$(wc -l < "$work/archive-keys")"
  (( missing == 0 )) \
    || backup_die "$missing Objekte, auf die die Datenbank zeigt, fehlen im Snapshot (erstes: $(comm -23 "$work/database-keys" "$work/archive-keys" | head -n 1))."
  restore_only=""
  if [[ "$restore_source" == "$exo_latest" ]]; then
    # Without a download: the size the database recorded for each file is the
    # size the index recorded for its object. Previews have no size of their own.
    count_in_scratch exocortex-postgres "$exo_user" exocortex_restore_test \
      'select "storageKey" || chr(9) || "byteSize"::bigint from attachment where "deletedAt" is null' \
      | sort > "$work/database-sizes"
    awk -F'\t' '{ print $5 "\t" $3 }' "$work/objects-index.tsv" | sort > "$work/archive-sizes"
    wrong_size="$(comm -23 "$work/database-sizes" "$work/archive-sizes" | wc -l)"
    (( wrong_size == 0 )) \
      || backup_die "$wrong_size Dateien haben im Snapshot eine andere Größe als in der Datenbank (erste: $(comm -23 "$work/database-sizes" "$work/archive-sizes" | head -n 1 | cut -f1))."
    read -r sample_count sample_bytes _ archived_bytes < <(python3 "$REPO_ROOT/deploy/backup-objects.py" \
      sample "$work/objects-index.tsv" "$BACKUP_VERIFY_SAMPLE_BYTES" "$work/sample-keys")
    backup_log "Stichprobe: $sample_count von $archived Objekten, $sample_bytes von $archived_bytes Bytes (Grenze $BACKUP_VERIFY_SAMPLE_BYTES)."
    restore_only="$work/sample-keys"
  else
    sample_count=$archived
  fi
  restore_password="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')"
  restore_minio="exocortex-restore-test-minio"
  docker rm -f "$restore_minio" >/dev/null 2>&1 || true
  cleanup_restore_minio() { docker rm -f "$restore_minio" >/dev/null 2>&1 || true; }
  trap 'cleanup_restore_minio; cleanup' EXIT
  # --rm drops the anonymous /data volume with the container.
  MINIO_ROOT_PASSWORD="$restore_password" docker run -d --rm --name "$restore_minio" \
    -p 127.0.0.1::9000 -e MINIO_ROOT_USER=restoretest -e MINIO_ROOT_PASSWORD \
    "$(backup_mc_image)" server /data >/dev/null
  restore_port="$(docker port "$restore_minio" 9000/tcp | head -n 1 | sed 's/.*://')"
  for _ in $(seq 1 30); do
    curl -fsS "http://127.0.0.1:$restore_port/minio/health/ready" >/dev/null 2>&1 && break
    sleep 1
  done
  umask 077
  printf 'S3_ENDPOINT=http://127.0.0.1:%s\nS3_BUCKET=restore-test\nS3_ACCESS_KEY_ID=restoretest\nS3_SECRET_ACCESS_KEY=%s\n' \
    "$restore_port" "$restore_password" > "$work/restore.env"
  backup_object_store "$work/restore.env"
  backup_mc "$work" ro mb --quiet store/restore-test >/dev/null
  BACKUP_REMOTE_ROOT="$exo_root" BACKUP_RESTORE_ONLY="$restore_only" \
    "$REPO_ROOT/deploy/backup-restore-objects.sh" "$restore_source" "$work/restore.env"
  restored="$(backup_mc "$work" ro ls --recursive store/restore-test | wc -l)"
  (( restored == sample_count )) \
    || backup_die "Rückschreiben unvollständig: $restored von $sample_count Objekten im Test-Bucket."
  if [[ -n "$restore_only" ]]; then
    # What arrived in the bucket is what the index promised, key by key.
    backup_mc "$work" ro ls --recursive --json store/restore-test \
      | python3 -c 'import json, sys
for line in sys.stdin:
    entry = json.loads(line)
    if entry.get("type") == "file":
        print(entry["key"] + "\t" + str(entry["size"]))' | sort > "$work/restored-sizes"
    awk -F'\t' 'NR == FNR { want[$0] = 1; next } ($5 in want) { print $5 "\t" $3 }' \
      "$work/sample-keys" "$work/objects-index.tsv" | sort > "$work/sample-sizes"
    cmp -s "$work/restored-sizes" "$work/sample-sizes" \
      || backup_die "Zurückgeschriebene Objekte weichen in Schlüssel oder Größe von der Stichprobe ab."
  fi
  cleanup_restore_minio
  backup_log "Uploads OK: $archived Objekte im Snapshot, alle $(wc -l < "$work/database-keys") Verweise der Datenbank enthalten, alle geprüft, $restored in einen Bucket zurückgeschrieben."
else
  backup_log "Snapshot $exo_latest trägt noch das alte MinIO-Volume (uploads.tar.gz.gpg), Uploads nicht geprüft."
fi
