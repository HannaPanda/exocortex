#!/usr/bin/env bash
#
# The Playwright image the styleguide gate and the security lab run in
# (issue #181): builds it from deploy/playwright-image when the tag is missing
# or was built from another version of the Dockerfile, then prints the tag.
#
#   IMAGE=$(bash scripts/playwright-image.sh)
#
# The tag carries the Playwright version of the base, which must equal
# @playwright/test in e2e/package.json; the label carries the Dockerfile's
# hash, so a changed recipe is rebuilt and an unchanged one never is. Build
# output goes to stderr, the tag alone to stdout.

set -euo pipefail

ROOT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
RECIPE_DIR="$ROOT_DIR/deploy/playwright-image"

version=$(sed -n 's#^FROM mcr\.microsoft\.com/playwright:v\([0-9.]*\)-noble@.*#\1#p' "$RECIPE_DIR/Dockerfile")
[ -n "$version" ] || { echo "No pinned Playwright base in $RECIPE_DIR/Dockerfile." >&2; exit 1; }
pinned=$(node -p "require('$ROOT_DIR/e2e/package.json').devDependencies['@playwright/test']")
if [ "$pinned" != "$version" ]; then
  echo "e2e pins @playwright/test $pinned, deploy/playwright-image is $version. Move both together." >&2
  exit 1
fi

IMAGE="exocortex-playwright:v${version}-noble"
recipe=$(sha256sum "$RECIPE_DIR/Dockerfile" | cut -c1-16)
built=$(docker image inspect -f '{{ index .Config.Labels "org.exocortex.recipe" }}' "$IMAGE" 2>/dev/null || true)
if [ "$built" != "$recipe" ]; then
  echo "Building $IMAGE from deploy/playwright-image ($recipe)." >&2
  docker build --label "org.exocortex.recipe=$recipe" -t "$IMAGE" "$RECIPE_DIR" >&2
fi
echo "$IMAGE"
