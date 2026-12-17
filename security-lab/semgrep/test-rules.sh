#!/bin/sh
# Runs inside the Semgrep container (lab.sh static), never on the host: the
# project rules against their fixtures (issue #181).
#
# A fixture keeps a `.fixture` suffix in the repository so that tsc, the
# linters and Prettier leave its deliberately wrong code alone. Semgrep picks
# the parser by the name, so each one is copied to /tmp under its real
# extension first. `semgrep --test` checks every `ruleid:` and `ok:` line.
set -eu

rules=/lab/semgrep/rules/exocortex.yml
mkdir -p /tmp/fixtures
status=0
for fixture in /lab/semgrep/tests/*.fixture; do
  name=$(basename "$fixture" .fixture)
  cp "$fixture" "/tmp/fixtures/$name"
  if semgrep --test --metrics=off --disable-version-check --config "$rules" \
    "/tmp/fixtures/$name" > /tmp/fixtures/result.txt 2>&1; then
    echo "  fixtures $name: every rule as annotated"
  else
    status=1
    echo "  fixtures $name: a rule does not behave as annotated"
    grep -E '✖|missed lines|incorrect lines|error' /tmp/fixtures/result.txt | sed 's/^/    /'
  fi
done
exit "$status"
