#!/bin/sh
set -eu

cd "$(dirname "$0")/../../.."
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
pnpm exec esbuild tooling/runtime/src/entrypoint.ts --bundle --platform=node --format=esm --target=node22 --outfile="$scratch/runtime.mjs"
HARLY_MIGRATIONS_DIR="$PWD/packages/db/migrations" NODE_ENV=production node "$scratch/runtime.mjs" migrate
