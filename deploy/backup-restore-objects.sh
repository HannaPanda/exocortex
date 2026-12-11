#!/usr/bin/env bash
# Writes the objects of a snapshot back into a bucket.
#
#   deploy/backup-restore-objects.sh <snapshot-stamp> [env-file]
#   deploy/backup-restore-objects.sh <objects.tar.gz> [env-file]
#
# A stamp (e.g. 2026-12-10T1315) names a snapshot under /Backups/exocortex on
# MEGA written since 2026-12-10 (issue #272, step 2). Its objects-index.tsv.gpg
# lists every object the bucket held at that moment and the increment part
# under /Backups/exocortex-objects that holds it, with its size and ETag. This
# script streams each needed part from MEGA (deploy/backup-lib.sh,
# backup_stream), checks it against its increment's manifest and every object
# in it against the index (deploy/backup-objects.py), and writes out the
# objects the index assigns to it, one part at a time. The part itself never
# lands on this disk, only the objects of one part on their way to the bucket.
#
# BACKUP_RESTORE_ONLY=<file of keys> still streams and checks every part but
# writes only those objects: the weekly restore test's sample (step 2b).
#
# A file is the decrypted `objects.tar.gz.gpg` of a snapshot from 2026-11-26 to
# 2026-12-10, which carried the whole bucket in one archive.
#
# The target is the bucket the env file's S3_* variables name, the deployment's
# .env by default. The restore test (deploy/backup-restore-test.sh) runs this
# same script against a throwaway MinIO, so the path a real restore takes is
# proven every week: every object checked, a sample written.
#
# Nothing is overwritten and nothing is deleted: an object that already exists
# under the same key is left alone, so running this against a bucket that only
# lost part of its objects fills the gaps. The content type is set from the
# file extension; the database keeps the real one, and every download goes
# through the API, which sends it from there.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=deploy/backup-lib.sh
source "$REPO_ROOT/deploy/backup-lib.sh"
BACKUP_NAME=restore-objects

source_arg=${1:-}
env_file=${2:-$REPO_ROOT/.env}
[[ -n "$source_arg" ]] || backup_die "Aufruf: $0 <snapshot-stempel|objects.tar.gz> [env-datei]"
[[ -r "$env_file" ]] || backup_die "$env_file nicht lesbar."

# Not /tmp: megacmd hands downloads off to a server process that may not see a
# private /tmp (see backup-restore-test.sh).
work_base="${BACKUP_LOCAL_BASE}/exocortex"
mkdir -p "$work_base"
work="$(mktemp -d "$work_base/restore-objects.XXXXXX")"
# A run killed mid-stream would leave the part served on loopback.
streaming=""
trap 'rm -rf "$work"; [[ -z "$streaming" ]] || mega-ftp -d "$streaming" >/dev/null 2>&1 </dev/null || true' EXIT

if [[ -f "$source_arg" ]]; then
  tar xzf "$source_arg" -C "$work"
  count="$(find "$work" -type f | wc -l)"
  backup_log "Schreibe $count Objekte zurück."
  backup_object_store "$env_file"
  backup_mc "$work" ro mirror --quiet /objects "store/$BACKUP_OBJECT_BUCKET" >/dev/null
  backup_log "Fertig: $count Objekte im Bucket $BACKUP_OBJECT_BUCKET."
  exit 0
fi

stamp=$source_arg
[[ "$stamp" =~ $BACKUP_STAMP_PATTERN ]] \
  || backup_die "$stamp ist weder eine Datei noch ein Snapshot-Stempel (JJJJ-MM-TTTHHMM)."
snapshot_remote="${BACKUP_REMOTE_ROOT:-/Backups/exocortex}/$stamp"

mkdir -p "$work/snapshot"
backup_get "$snapshot_remote/MANIFEST.txt" "$work/snapshot"
backup_get "$snapshot_remote/objects-index.tsv.gpg" "$work/snapshot"
backup_check_sum "$work/snapshot/objects-index.tsv.gpg" "$work/snapshot/MANIFEST.txt"
backup_decrypt "$work/snapshot/objects-index.tsv.gpg" "$work/index.tsv"
expected="$(wc -l < "$work/index.tsv")"
backup_log "Snapshot $stamp: $expected Objekte in $(cut -f1 "$work/index.tsv" | sort -u | wc -l) Inkrementen."

backup_object_store "$env_file"
# BACKUP_RESTORE_ONLY names a file of keys: every part is still streamed and
# checked, but only those objects are written. The weekly restore test uses it
# to write back a sample instead of the whole bucket (issue #272, step 2b).
only="${BACKUP_RESTORE_ONLY:-}"
if [[ -n "$only" ]]; then
  [[ -r "$only" ]] || backup_die "$only nicht lesbar."
  to_write="$(sed '/^$/d' "$only" | wc -l)"
else
  to_write=$expected
fi
checked=0 by_md5=0 by_parts=0 by_size=0 restored=0 restored_bytes=0
while IFS=$'\t' read -r increment part; do
  increment_dir="$work/increments/$increment"
  if [[ ! -e "$increment_dir/MANIFEST.txt" ]]; then
    mkdir -p "$increment_dir"
    backup_get "$BACKUP_OBJECTS_REMOTE_ROOT/$increment/MANIFEST.txt" "$increment_dir"
  fi
  part_name="$(printf 'part-%04d.tar.gz.gpg' "$part")"

  # Streamed from MEGA, decrypted and unpacked on the way: the part itself
  # never lands on this disk, only the objects that are to be written. The
  # helper checks each object's size and ETag against the index; the part's
  # own checksum is compared once the stream has ended, before anything from
  # it reaches the bucket.
  mkdir -p "$work/stage"
  streaming="$BACKUP_OBJECTS_REMOTE_ROOT/$increment/$part_name"
  backup_stream "$streaming" \
    | python3 "$REPO_ROOT/deploy/backup-objects.py" sha256-tee "$work/part.sha256" \
    | backup_decrypt - - \
    | python3 "$REPO_ROOT/deploy/backup-objects.py" unpack \
        "$work/index.tsv" "$increment" "$part" "$work/stage" "$work/part.summary" ${only:+"$only"} \
    || backup_die "$increment/$part_name ließ sich nicht prüfen oder entpacken."
  streaming=""
  backup_check_sum_of "$part_name" "$(cat "$work/part.sha256")" "$increment_dir/MANIFEST.txt"
  read -r n md5 parts size_only written written_bytes < "$work/part.summary"

  if [[ -n "$(find "$work/stage" -type f -print -quit)" ]]; then
    backup_mc "$work/stage" ro mirror --quiet /objects "store/$BACKUP_OBJECT_BUCKET" >/dev/null </dev/null
  fi
  checked=$(( checked + n )); by_md5=$(( by_md5 + md5 )); by_parts=$(( by_parts + parts ))
  by_size=$(( by_size + size_only ))
  restored=$(( restored + written )); restored_bytes=$(( restored_bytes + written_bytes ))
  rm -rf "$work/stage" "$work/part.sha256" "$work/part.summary"
done < <(cut -f1,2 "$work/index.tsv" | sort -u)

(( checked == expected )) \
  || backup_die "Nur $checked von $expected Objekten im Snapshot geprüft."
backup_log "Geprüft: $checked Objekte, $by_md5 über ihre MD5, $by_parts über ihr mehrteiliges ETag, $by_size nur über die Größe."
(( restored == to_write )) \
  || backup_die "Nur $restored von $to_write Objekten zurückgeschrieben."
backup_log "Fertig: $restored Objekte ($restored_bytes Bytes) aus $stamp im Bucket $BACKUP_OBJECT_BUCKET."
