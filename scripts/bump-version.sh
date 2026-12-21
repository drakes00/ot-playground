#!/bin/sh
# Sets every component's own version (package.json/pyproject.toml, plus their
# lockfiles) to match an upcoming release tag, so cloning the repo at that tag
# never shows a stale version in any of the four apps or the client.
#
# Run this, review the diff, commit it, and only then create and push the
# matching "vX.Y.Z" tag (release.yaml builds and publishes images from that
# tag; it does not read or write these files itself — see its own header).
#
# Usage: scripts/bump-version.sh 1.0.0

set -eu

VERSION=${1:?"Usage: $0 <version, e.g. 1.0.0>"}
ROOT=$(cd "$(dirname "$0")/.." && pwd)

for pkg in plant/backend plant/frontend car/frontend; do
    ( cd "$ROOT/scenarios/$pkg" && npm version "$VERSION" --no-git-tag-version --allow-same-version >/dev/null )
done

for proj in car/backend plant/client; do
    sed -i "s/^version = \".*\"/version = \"$VERSION\"/" "$ROOT/scenarios/$proj/pyproject.toml"
    ( cd "$ROOT/scenarios/$proj" && uv lock --quiet )
done

echo "Bumped to $VERSION:"
grep -H '"version"' \
    "$ROOT/scenarios/plant/backend/package.json" \
    "$ROOT/scenarios/plant/frontend/package.json" \
    "$ROOT/scenarios/car/frontend/package.json"
grep -H '^version' \
    "$ROOT/scenarios/car/backend/pyproject.toml" \
    "$ROOT/scenarios/plant/client/pyproject.toml"
