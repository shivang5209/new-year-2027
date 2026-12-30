#!/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET="${1:-$HOME/Downloads/new-year-party-ticketing}"
if [ ! -f "$TARGET/package.json" ] || [ ! -f "$TARGET/server.js" ]; then
  echo "Could not find the existing ticketing project at $TARGET"
  echo "Run this script with the existing project folder as its argument."
  exit 1
fi
node "$HERE/install.cjs" "$TARGET"
