#!/usr/bin/env bash
# Runs once when the Codespace is created.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Enabling pnpm"
sudo corepack enable
corepack prepare pnpm@9.12.3 --activate

echo "==> Installing dependencies"
pnpm install --frozen-lockfile

echo "==> Generating Prisma client"
pnpm db:generate

echo "==> Installing Chromium for the repro step"
sudo env "PATH=$PATH" npx playwright install-deps chromium
pnpm exec playwright install chromium

echo "Setup done. Next: bash scripts/live-demo.sh"
