#!/usr/bin/env python3
"""Stream helpers for the incremental object backup (issue #272, steps 2 and 2b).

Called by deploy/backup-restore-objects.sh and deploy/backup-restore-test.sh,
never on its own. Standard library only, so it runs on the host as it is.

  sha256-tee <out>
      Copies stdin to stdout and writes the SHA-256 of what passed through to
      <out>. Lets a part be checked against its increment's manifest while it
      streams from MEGA, without a copy of it on disk.

  unpack <index> <increment> <part> <stage> <summary> [<only>]
      Reads a decrypted part (tar.gz) on stdin. Every object the snapshot's
      index assigns to this part must be in it, with the size and the ETag the
      index recorded: the MD5 for an object uploaded in one piece, the
      multipart form for one uploaded in parts. An object is written under
      <stage> only when <only> is not given or names it; everything else is
      read, checked and dropped. Writes one line to <summary>:
      `checked md5 multipart size_only written written_bytes`.

  sample <index> <budget-bytes> <out>
      Chooses the objects the weekly restore test writes back: the largest
      that fit into half the budget, then the newest (by increment), then a
      random rest, never more than the budget together. Writes the keys to
      <out> and prints `count bytes total_count total_bytes`.
"""

import hashlib
import os
import random
import sys
import tarfile

CHUNK = 1024 * 1024
MIB = 1024 * 1024


def die(message):
    sys.stderr.write(message + "\n")
    sys.exit(1)


def read_index(path):
    """Yields (increment, part, size, etag, key) per line of an object index."""
    with open(path, encoding="utf-8") as lines:
        for line in lines:
            increment, part, size, etag, key = line.rstrip("\n").split("\t", 4)
            yield increment, part, int(size), etag.strip('"').lower(), key


def sha256_tee(out_path):
    digest = hashlib.sha256()
    source, sink = sys.stdin.buffer, sys.stdout.buffer
    while True:
        block = source.read(CHUNK)
        if not block:
            break
        digest.update(block)
        sink.write(block)
    sink.flush()
    with open(out_path, "w", encoding="utf-8") as out:
        out.write(digest.hexdigest() + "\n")


def multipart_candidates(size, parts):
    """Part sizes that could have produced an ETag of `parts` parts.

    S3 does not record the part size, so the ETag of a multipart object can
    only be recomputed by guessing it. The candidates are the size eXocortex
    itself chooses (largeUploadPartSize in packages/contracts, ADR-113) and
    the usual sizes of S3 clients; only those that give exactly `parts` parts
    are tried.
    """
    def ceil_div(a, b):
        return -(-a // b)

    own = max(16 * MIB, ceil_div(ceil_div(size, 10_000), MIB) * MIB)
    sizes = {own, 5 * MIB, 8 * MIB, 15 * MIB, 16 * MIB, 32 * MIB, 64 * MIB, 128 * MIB}
    return sorted(p for p in sizes if ceil_div(size, p) == parts)


class EtagCheck:
    """Recomputes an object's ETag while its bytes pass through."""

    def __init__(self, size, etag):
        self.etag = etag
        self.md5 = None
        self.candidates = []
        if "-" in etag:
            digest, _, parts = etag.partition("-")
            if parts.isdigit():
                for part_size in multipart_candidates(size, int(parts)):
                    self.candidates.append([part_size, hashlib.md5(), 0, []])
            self.kind = "multipart" if self.candidates else "size_only"
            self.digest = digest
        else:
            self.kind = "md5"
            self.md5 = hashlib.md5()

    def update(self, block):
        if self.md5 is not None:
            self.md5.update(block)
        for candidate in self.candidates:
            part_size, current, filled, done = candidate
            view = memoryview(block)
            while len(view):
                take = min(part_size - filled, len(view))
                current.update(view[:take])
                filled += take
                view = view[take:]
                if filled == part_size:
                    done.append(current.digest())
                    current, filled = hashlib.md5(), 0
            candidate[1], candidate[2] = current, filled

    def matches(self):
        if self.kind == "md5":
            return self.md5.hexdigest() == self.etag
        if self.kind == "size_only":
            return True
        for _, current, filled, done in self.candidates:
            digests = done + ([current.digest()] if filled else [])
            if hashlib.md5(b"".join(digests)).hexdigest() == self.digest:
                return True
        return False


def safe_target(stage, key):
    target = os.path.realpath(os.path.join(stage, key))
    root = os.path.realpath(stage)
    if not target.startswith(root + os.sep):
        die("Objektschlüssel zeigt aus dem Arbeitsordner: " + repr(key))
    return target


def unpack(index_path, increment, part, stage, summary_path, only_path=None):
    expected = {
        key: (size, etag)
        for inc, prt, size, etag, key in read_index(index_path)
        if inc == increment and prt == part
    }
    only = None
    if only_path:
        with open(only_path, encoding="utf-8") as lines:
            only = {line.rstrip("\n") for line in lines if line.strip()}

    seen = set()
    counts = {"md5": 0, "multipart": 0, "size_only": 0}
    written = written_bytes = 0
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz") as archive:
        for member in archive:
            if not member.isfile():
                continue
            key = member.name[2:] if member.name.startswith("./") else member.name
            if key not in expected:
                # Deleted or replaced after this increment: not part of the
                # snapshot, and the stream reads past it.
                continue
            size, etag = expected[key]
            if member.size != size:
                die(f"{increment}/{part}: Objekt {key} hat {member.size} statt {size} Bytes.")
            check = EtagCheck(size, etag)
            keep = only is None or key in only
            out = None
            if keep:
                target = safe_target(stage, key)
                os.makedirs(os.path.dirname(target), exist_ok=True)
                out = open(target, "wb")
            source = archive.extractfile(member)
            try:
                while True:
                    block = source.read(CHUNK)
                    if not block:
                        break
                    check.update(block)
                    if out is not None:
                        out.write(block)
            finally:
                if out is not None:
                    out.close()
            if not check.matches():
                die(f"{increment}/{part}: Prüfsumme von {key} passt nicht zum ETag {etag}.")
            counts[check.kind] += 1
            seen.add(key)
            if keep:
                written += 1
                written_bytes += size

    missing = sorted(set(expected) - seen)
    if missing:
        die(f"{len(missing)} Objekte fehlen in {increment}/{part} (erstes: {missing[0]}).")
    with open(summary_path, "w", encoding="utf-8") as out:
        out.write(
            f"{len(seen)} {counts['md5']} {counts['multipart']} {counts['size_only']} "
            f"{written} {written_bytes}\n"
        )


def sample(index_path, budget, out_path):
    rows = [(size, increment, key) for increment, _, size, _, key in read_index(index_path)]
    chosen, used = set(), 0

    def take(ordered, limit):
        nonlocal used
        for size, _, key in ordered:
            if key not in chosen and used + size <= limit:
                chosen.add(key)
                used += size

    take(sorted(rows, key=lambda row: (-row[0], row[2])), budget // 2)
    take(sorted(rows, key=lambda row: (row[1], row[2]), reverse=True), budget * 3 // 4)
    rest = list(rows)
    random.SystemRandom().shuffle(rest)
    take(rest, budget)

    with open(out_path, "w", encoding="utf-8") as out:
        out.writelines(key + "\n" for key in sorted(chosen))
    print(len(chosen), used, len(rows), sum(row[0] for row in rows))


def main(argv):
    if len(argv) >= 2 and argv[0] == "sha256-tee":
        sha256_tee(argv[1])
    elif len(argv) in (6, 7) and argv[0] == "unpack":
        unpack(*argv[1:])
    elif len(argv) == 4 and argv[0] == "sample":
        sample(argv[1], int(argv[2]), argv[3])
    else:
        die("Aufruf: backup-objects.py sha256-tee|unpack|sample ... (siehe Kopf der Datei)")


if __name__ == "__main__":
    main(sys.argv[1:])
