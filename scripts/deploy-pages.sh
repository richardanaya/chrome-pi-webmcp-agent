#!/usr/bin/env bash
# Build the extension package and publish the static site to the `gh-pages` branch.
#
# Usage:
#   ./scripts/deploy-pages.sh
#
# Requires a generated extension/dist/pi-runtime.bundle.js (run the build first,
# or use `mise exec bun@latest -- bun run build`, then this script).
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ ! -f extension/dist/pi-runtime.bundle.js ]]; then
  echo "Missing extension/dist/pi-runtime.bundle.js — build the runtime first." >&2
  exit 1
fi

node scripts/package-extension.mjs

REMOTE_URL="$(git remote get-url origin)"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

cp -R site/. "$TMP_DIR/"
cd "$TMP_DIR"
git init -q -b gh-pages
git add -A
git -c user.name="${GIT_AUTHOR_NAME:-Pi WebMCP Deploy}" \
    -c user.email="${GIT_AUTHOR_EMAIL:-deploy@users.noreply.github.com}" \
    commit -q -m "Deploy site $(date -u +%Y-%m-%dT%H:%M:%SZ)"
git push --force "$REMOTE_URL" gh-pages

SLUG="$(printf '%s' "$REMOTE_URL" | sed -E 's#.*github\.com[:/]([^/]+)/([^/.]+)(\.git)?$#\1/\2#')"
OWNER="${SLUG%%/*}"
REPO="${SLUG##*/}"
echo "Published https://${OWNER}.github.io/${REPO}/ from the gh-pages branch."
