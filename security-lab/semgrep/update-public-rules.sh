#!/usr/bin/env bash
# Compare the pinned public Semgrep rules with a commit of opengrep-rules and,
# only after the diff has been read, write the new pin (issue #181).
#
#   bash security-lab/semgrep/update-public-rules.sh                 diff against main
#   bash security-lab/semgrep/update-public-rules.sh <commit>        diff against a commit
#   bash security-lab/semgrep/update-public-rules.sh <commit> --write   adopt it
#
# The static checks never fetch rules while they run: a scan that pulls a
# moving rule set could answer the same commit differently tomorrow without
# anybody deciding anything. The rules live in public/ at a commit somebody
# chose, the way the web-design-guidelines skill pins its rules.
#
# Why opengrep-rules and not semgrep-rules: Semgrep's registry rules are under
# the Semgrep Rules License, which allows internal use only and forbids
# redistribution, so they cannot sit in a public repository. opengrep-rules is
# the same rule set from before that change, under LGPL-2.1 with the Commons
# Clause (public/LICENSE). It is data for a tool in a container and never
# enters apps/ or packages/ (CLAUDE.md, rule 14).
#
# What is taken: every rule under javascript/ and typescript/ whose metadata
# says `category: security`, which is what the registry's p/typescript,
# p/nodejs and p/owasp-top-ten draw on for this stack. Test files beside the
# rules are not taken.
set -euo pipefail

dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
pin_dir="$dir/public"
repo='opengrep/opengrep-rules'

commit="${1:-}"
write=0
[ "${2:-}" = '--write' ] && write=1
[ "${1:-}" = '--write' ] && { echo "Name the commit to adopt: $0 <commit> --write" >&2; exit 2; }
[ -n "$commit" ] || commit="$(gh api "repos/$repo/commits/main" --jq '.sha')"

# The archive is somebody else's data: it gets a directory of its own, and
# nothing in it is executed.
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/archive" "$work/selected"
gh api "repos/$repo/tarball/$commit" > "$work/rules.tgz"
tar -xzf "$work/rules.tgz" -C "$work/archive"
root="$(find "$work/archive" -mindepth 1 -maxdepth 1 -type d | head -n 1)"

count=0
while IFS= read -r -d '' file; do
  relative="${file#"$root"/}"
  grep -qE '^[[:space:]]+category:[[:space:]]+security[[:space:]]*$' "$file" || continue
  mkdir -p "$work/selected/$(dirname "$relative")"
  cp "$file" "$work/selected/$relative"
  count=$((count + 1))
done < <(find "$root/javascript" "$root/typescript" -name '*.yaml' -print0 | sort -z)
cp "$root/LICENSE" "$work/selected/LICENSE"

date="$(gh api "repos/$repo/commits/$commit" --jq '.commit.committer.date' | cut -c1-10)"
sha="$(gh api "repos/$repo/commits/$commit" --jq '.sha')"
cat > "$work/selected/PIN" <<EOF
repository: https://github.com/$repo
commit: $sha
committed: $date
rules: $count
selection: javascript/ and typescript/, metadata.category = security
licence: LGPL-2.1 with the Commons Clause (LICENSE)
EOF

if diff -r -q "$pin_dir" "$work/selected" >/dev/null 2>&1; then
  echo "Unchanged. The pin is $sha ($date), $count rules."
  exit 0
fi

echo "Candidate: $sha ($date), $count rules."
diff -r -u "$pin_dir" "$work/selected" || true

if [ "$write" -eq 0 ]; then
  echo
  echo "Nothing written. Read the diff, then: bash ${BASH_SOURCE[0]} $sha --write"
  exit 1
fi

rm -rf "$pin_dir"
cp -r "$work/selected" "$pin_dir"
echo
echo "Pin written: $sha, $count rules. Run pnpm security-lab:static, review new findings, commit."
