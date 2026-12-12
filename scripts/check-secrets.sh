#!/usr/bin/env bash
#
# Gate: no credential enters the repository (issue #218).
#
# Two scans with Gitleaks, both against `.gitleaks.toml`:
#
#   * the tree: every file git tracks, plus every new file git does not ignore
#     yet. They are copied into a scratch directory first, so an ignored file
#     (the root `.env` with the deployment's real values, its backups,
#     `node_modules`) is never even read.
#   * the history: every commit after REVIEWED_THROUGH below. The history up to
#     that commit was scanned in full once and evaluated in private; what came
#     after it has to pass this gate. So a secret committed and removed again in
#     the next commit is still a finding, which a tree scan alone would miss.
#
# Findings are printed as rule, file, line, commit and fingerprint, read out of
# a JSON report written with `--redact` into the scratch directory and deleted
# with it. The secret itself is never printed, and neither is the line it stands
# on: a build log is the one place everybody can read.
#
# An exception is an `[[allowlists]]` entry in `.gitleaks.toml` with a path and
# a reason. The two quieter ways Gitleaks knows -- an inline allow comment and a
# `.gitleaksignore` file -- are refused here, because neither says why and the
# first can be written next to the secret by whoever commits it.
#
# The scanner is a pinned release binary, checked against its SHA-256 before
# every run and kept in a cache outside the repository
# (EXOCORTEX_TOOL_CACHE, default ~/.cache/exocortex/tools). When it is missing
# and cannot be downloaded, the gate fails: an unscanned tree is the situation
# it exists to catch.
#
#   bash scripts/check-secrets.sh                       the gate
#   bash scripts/check-secrets.sh --full-history FILE   one full scan of every
#        commit, redacted JSON report to FILE (outside the repository), prints
#        only the count. For the private audit, never for a log.
#
# Exit 0  => nothing found
# Non-zero => a finding, or the scan could not run

set -euo pipefail

ROOT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT_DIR"

GITLEAKS_VERSION=8.30.1
# From gitleaks_8.30.1_checksums.txt of the release. Gitleaks is MIT-licensed;
# the binary lives in the cache and never in this repository.
declare -A GITLEAKS_SHA256=(
  [linux_x64]=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
  [linux_arm64]=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080
  [darwin_x64]=dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709
  [darwin_arm64]=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5
)

# The last commit of the full historical scan (2026-12-12). Everything after it
# is scanned on every run. Never move this forward to hide a finding: a secret
# that reached the history is rotated, and the rotation is what makes it
# harmless (docs/security.md).
REVIEWED_THROUGH=9621c74b426b602e0a0463ad0d9c2e7ee12d1298

CONFIG="$ROOT_DIR/.gitleaks.toml"

if [ -n "${NO_COLOR:-}" ]; then
  RED=''; GREEN=''; CYAN=''; NC=''
else
  RED='\033[0;31m'; GREEN='\033[0;32m'; CYAN='\033[0;36m'; NC='\033[0m'
fi
say()  { echo -e "${CYAN}[secret-scan]${NC} $1"; }
fail() { echo -e "${RED}[secret-scan] ✗ $1${NC}" >&2; [ -n "${2:-}" ] && echo "  → $2" >&2; exit 1; }
ok()   { echo -e "${GREEN}[secret-scan] ✓ $1${NC}"; }

FULL_HISTORY_REPORT=""
case "${1:-}" in
  "") ;;
  --full-history)
    FULL_HISTORY_REPORT="${2:-}"
    [ -n "$FULL_HISTORY_REPORT" ] || fail "--full-history needs a report path outside the repository."
    case "$(realpath -m "$FULL_HISTORY_REPORT")" in
      "$ROOT_DIR"/*) fail "The report must not be written into the repository." ;;
    esac
    ;;
  *) fail "Unknown argument: $1 (allowed: --full-history FILE)" ;;
esac

WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

# --- the scanner ---------------------------------------------------------------
case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) os=unknown ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=x64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) arch=unknown ;;
esac
platform="${os}_${arch}"
expected="${GITLEAKS_SHA256[$platform]:-}"
[ -n "$expected" ] || fail "No pinned Gitleaks build for $platform." \
  "Add the checksum for this platform from the release's checksums file to GITLEAKS_SHA256."

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

CACHE_DIR="${EXOCORTEX_TOOL_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/exocortex/tools}/gitleaks/$GITLEAKS_VERSION"
TARBALL="$CACHE_DIR/gitleaks_${GITLEAKS_VERSION}_${platform}.tar.gz"
if [ ! -f "$TARBALL" ] || [ "$(sha256 "$TARBALL")" != "$expected" ]; then
  mkdir -p "$CACHE_DIR"
  url="https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/$(basename "$TARBALL")"
  say "Downloading Gitleaks $GITLEAKS_VERSION ($platform) …"
  curl -fsSL --retry 2 --connect-timeout 15 -o "$TARBALL.part" "$url" \
    || { rm -f "$TARBALL.part"; fail "Gitleaks $GITLEAKS_VERSION is not cached and could not be downloaded from $url." \
      "Without the scanner nothing is scanned, so the gate is red. Restore the network, or place the release tarball at $TARBALL."; }
  actual="$(sha256 "$TARBALL.part")"
  if [ "$actual" != "$expected" ]; then
    rm -f "$TARBALL.part"
    fail "The downloaded Gitleaks tarball does not match its pinned SHA-256." \
      "Expected $expected, got $actual. Do not update the pin to whatever arrived; find out why it differs."
  fi
  mv "$TARBALL.part" "$TARBALL"
fi
# Unpacked per run from the verified tarball, so a binary changed in the cache
# is never what runs.
tar -xzf "$TARBALL" -C "$WORKDIR" gitleaks
GITLEAKS="$WORKDIR/gitleaks"

# Prints the findings of a redacted JSON report without their secret or line.
print_findings() {
  node -e '
    const findings = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    for (const f of findings) {
      const commit = f.Commit ? ` commit ${f.Commit.slice(0, 12)}` : "";
      console.error(`  ${f.RuleID}: ${f.File}:${f.StartLine}${commit}  [${f.Fingerprint}]`);
    }
  ' "$1"
}

# Runs one scan. Returns 0 when clean, 1 with findings, and exits 2 when
# Gitleaks itself could not run.
scan() {
  local label="$1" report="$2"; shift 2
  local status=0
  "$GITLEAKS" "$@" --config "$CONFIG" --redact --no-banner --no-color --log-level error \
    --exit-code 3 --report-format json --report-path "$report" >"$WORKDIR/gitleaks.log" 2>&1 || status=$?
  if [ "$status" -eq 0 ]; then
    return 0
  fi
  if [ "$status" -eq 3 ] && [ -s "$report" ]; then
    echo -e "${RED}[secret-scan] ✗ $label: $(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).length)' "$report") finding(s)${NC}" >&2
    return 1
  fi
  # Gitleaks' own error output names flags and paths, never a finding.
  sed 's/^/    /' "$WORKDIR/gitleaks.log" >&2
  echo -e "${RED}[secret-scan] ✗ Gitleaks could not complete the $label scan (exit $status).${NC}" >&2
  exit 2
}

# --- the one-off full history scan ---------------------------------------------
if [ -n "$FULL_HISTORY_REPORT" ]; then
  [ "$(git rev-parse --is-shallow-repository)" = "false" ] || fail "This clone is shallow; the full history is not here."
  status=0
  scan "full history" "$WORKDIR/history.json" git "$ROOT_DIR" || status=$?
  if [ -s "$WORKDIR/history.json" ]; then
    install -m 600 "$WORKDIR/history.json" "$FULL_HISTORY_REPORT"
  else
    echo '[]' > "$FULL_HISTORY_REPORT"
  fi
  say "$(git rev-list --count HEAD) commits scanned, report (redacted) in $FULL_HISTORY_REPORT."
  exit "$status"
fi

# --- the quiet exceptions are refused -------------------------------------------
INLINE_ALLOW="gitleaks:$(printf 'allow')"
if git ls-files --error-unmatch .gitleaksignore >/dev/null 2>&1 || [ -e .gitleaksignore ]; then
  fail ".gitleaksignore is not used here." \
    "Put the exception into .gitleaks.toml as an [[allowlists]] entry with a path and a reason."
fi
mapfile -t inline < <(git grep -l -I -F "$INLINE_ALLOW" -- . 2>/dev/null || true)
mapfile -t inline_new < <(git ls-files -z --others --exclude-standard | xargs -0 -r grep -l -I -F "$INLINE_ALLOW" 2>/dev/null || true)
if [ "${#inline[@]}" -gt 0 ] || [ "${#inline_new[@]}" -gt 0 ]; then
  printf '    %s\n' "${inline[@]}" "${inline_new[@]}" | grep -v '^    $' >&2
  fail "An inline Gitleaks allow comment is not an exception here." \
    "Put the exception into .gitleaks.toml as an [[allowlists]] entry with a path and a reason."
fi

# --- the tree -------------------------------------------------------------------
TREE="$WORKDIR/tree"
mkdir -p "$TREE"
# Tracked files that still exist, plus new files that are not ignored. A path
# deleted in the working tree is skipped rather than reported by tar.
git ls-files -z --cached --others --exclude-standard \
  | while IFS= read -r -d '' path; do
      if [ -e "$path" ] || [ -L "$path" ]; then printf '%s\0' "$path"; fi
    done \
  | tar --null -T - -cf - | tar -xf - -C "$TREE"

red=0
# Scanned from inside the copy, so a path in a finding or an allowlist entry
# reads as it does in the repository.
tree_status=0
(cd "$TREE" && scan "working tree" "$WORKDIR/tree.json" dir .) || tree_status=$?
[ "$tree_status" -ne 2 ] || exit 1
[ "$tree_status" -eq 0 ] || { print_findings "$WORKDIR/tree.json"; red=1; }

# --- the history since the full scan ----------------------------------------------
if [ "$(git rev-parse --is-shallow-repository)" != "false" ]; then
  fail "This clone is shallow, so the commits since the full history scan are not here." \
    "Clone with the full history (in GitHub Actions: actions/checkout with fetch-depth: 0)."
fi
git cat-file -e "${REVIEWED_THROUGH}^{commit}" 2>/dev/null \
  || fail "The commit the full history scan ended at ($REVIEWED_THROUGH) is not in this clone."
new_commits="$(git rev-list --count "$REVIEWED_THROUGH..HEAD")"
if [ "$new_commits" -gt 0 ]; then
  scan "history" "$WORKDIR/history.json" git "$ROOT_DIR" --log-opts="$REVIEWED_THROUGH..HEAD" \
    || { print_findings "$WORKDIR/history.json"; red=1; }
fi

if [ "$red" -ne 0 ]; then
  fail "Secrets found (values redacted)." \
    "A real credential: rotate it first, then remove it; removing it from the tree does not take it out of the history (docs/security.md, \"Secret scanning\"). A test value or documented dummy: an [[allowlists]] entry in .gitleaks.toml with its path and the reason."
fi
ok "No secrets in the tree or in the $new_commits commit(s) since the full history scan."
