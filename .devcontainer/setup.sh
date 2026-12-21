#!/usr/bin/env bash
# Runs once when the Codespace is created.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Installing pnpm 9.12.3"
# The image ships a newer global pnpm that needs Node 22. Pin the Node 20 one.
sudo npm install -g pnpm@9.12.3

echo "==> Installing dependencies"
# No lockfile is committed yet, so a frozen install cannot work.
pnpm install --no-frozen-lockfile

echo "==> Generating Prisma client"
pnpm db:generate

echo "==> Installing Chromium for the repro step"
sudo env "PATH=$PATH" npx playwright install-deps chromium
pnpm exec playwright install chromium

echo "Setup done. Next: bash scripts/live-demo.sh"
