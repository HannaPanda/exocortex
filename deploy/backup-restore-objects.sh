#!/usr/bin/env bash
# Writes the objects of a snapshot back into a bucket.
#
#   deploy/backup-restore-objects.sh <snapshot-stamp> [env-file]
#   deploy/backup-restore-objects.sh <objects.tar.gz> [env-file]
#
# A stamp (e.g. 2026-12-10T1315) names a snapshot under /Backups/exocortex on
# MEGA written since 2026-12-10 (issue #272, step 2). Its objects-index.tsv.gpg
# lists every object the bucket held at that moment and the increment part
# under /Backups/exocortex-objects that holds it; this script fetches each
# needed part, checks it against its increment's manifest, unpacks only the
# objects the index assigns to it and writes them out, one part at a time, so
# the disk never holds more than about one part.
#
# A file is the decrypted `objects.tar.gz.gpg` of a snapshot from 2026-11-26 to
# 2026-12-10, which carried the whole bucket in one archive.
#
# The target is the bucket the env file's S3_* variables name, the deployment's
# .env by default. The restore test (deploy/backup-restore-test.sh) runs this
# same script against a throwaway MinIO, so the path a real restore takes is
# proven every week.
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
trap 'rm -rf "$work"' EXIT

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
restored=0
while IFS=$'\t' read -r increment part; do
  increment_dir="$work/increments/$increment"
  if [[ ! -e "$increment_dir/MANIFEST.txt" ]]; then
    mkdir -p "$increment_dir"
    backup_get "$BACKUP_OBJECTS_REMOTE_ROOT/$increment/MANIFEST.txt" "$increment_dir"
  fi
  part_name="$(printf 'part-%04d.tar.gz.gpg' "$part")"
  backup_get "$BACKUP_OBJECTS_REMOTE_ROOT/$increment/$part_name" "$increment_dir"
  backup_check_sum "$increment_dir/$part_name" "$increment_dir/MANIFEST.txt"

  mkdir -p "$work/stage"
  backup_decrypt "$increment_dir/$part_name" - </dev/null | tar xzf - -C "$work/stage"
  rm -f "$increment_dir/$part_name"
  # A part can hold objects this snapshot no longer has (deleted or replaced
  # later); they stay out of the bucket.
  awk -F'\t' -v i="$increment" -v p="$part" '$1 == i && $2 == p { print $5 }' "$work/index.tsv" \
    | sort > "$work/wanted"
  (cd "$work/stage" && find . -type f -printf '%P\n') | sort > "$work/unpacked"
  missing="$(comm -13 "$work/unpacked" "$work/wanted" | wc -l)"
  (( missing == 0 )) \
    || backup_die "$missing Objekte fehlen in $increment/$part_name (erstes: $(comm -13 "$work/unpacked" "$work/wanted" | head -n 1))."
  while IFS= read -r key; do
    rm -f "$work/stage/$key"
  done < <(comm -23 "$work/unpacked" "$work/wanted")

  backup_mc "$work/stage" ro mirror --quiet /objects "store/$BACKUP_OBJECT_BUCKET" >/dev/null </dev/null
  restored=$(( restored + $(wc -l < "$work/wanted") ))
  rm -rf "$work/stage"
done < <(cut -f1,2 "$work/index.tsv" | sort -u)

(( restored == expected )) \
  || backup_die "Nur $restored von $expected Objekten zurückgeschrieben."
backup_log "Fertig: $restored Objekte aus $stamp im Bucket $BACKUP_OBJECT_BUCKET."
