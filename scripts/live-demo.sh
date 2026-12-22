#!/usr/bin/env bash
# One-command live run for GitHub Codespaces (or any Linux machine with Docker).
#
#   bash scripts/live-demo.sh
#
# It starts Postgres and Redis in Docker, applies migrations, builds, starts the
# API and the worker, posts the demo error, and waits for the incident to finish.
# Secrets are read from .env, or from Codespaces secrets on the first run.
set -euo pipefail
cd "$(dirname "$0")/.."

log() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

# Use the pinned pnpm from package.json. A global pnpm may need a newer Node.
pnpm_run() { npx --yes pnpm@9.12.3 "$@"; }

# --- .env -------------------------------------------------------------------
if [ ! -f .env ]; then
  log "Creating .env from .env.example"
  cp .env.example .env
  node -e '
    const fs = require("fs");
    const crypto = require("crypto");
    let text = fs.readFileSync(".env", "utf8");
    const set = (key, value) => {
      const line = `${key}=${value}`;
      const re = new RegExp(`^${key}=.*$`, "m");
      text = re.test(text) ? text.replace(re, line) : `${text.trimEnd()}\n${line}\n`;
    };
    // GitHub blocks codespace secret names that start with GITHUB_, so the
    // token arrives as GH_TOKEN. A codespace also sets its own GITHUB_TOKEN,
    // but that built-in token cannot write to other repos. GH_TOKEN wins.
    const github = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
    if (process.env.GEMINI_API_KEY) set("GEMINI_API_KEY", process.env.GEMINI_API_KEY);
    if (github) set("GITHUB_TOKEN", github);
    set("WEBHOOK_TOKEN", crypto.randomBytes(24).toString("hex"));
    fs.writeFileSync(".env", text);
  '
fi

# Always refresh the GitHub token in an existing .env from the secret, because
# an old .env may still hold the read-only built-in codespace token.
if [ -n "${GH_TOKEN:-}" ]; then
  node -e '
    const fs = require("fs");
    let text = fs.readFileSync(".env", "utf8");
    const line = `GITHUB_TOKEN=${process.env.GH_TOKEN}`;
    const re = /^GITHUB_TOKEN=.*$/m;
    text = re.test(text) ? text.replace(re, line) : `${text.trimEnd()}\n${line}\n`;
    fs.writeFileSync(".env", text);
  '
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

[ -n "${GEMINI_API_KEY:-}" ] || fail "GEMINI_API_KEY is empty. Add it to Codespaces secrets, or edit .env."
[ -n "${GITHUB_TOKEN:-}" ] || fail "The GitHub token is empty. Add it to Codespaces secrets as GH_TOKEN, or edit GITHUB_TOKEN in .env."

# Fail now, not after the run, when the token cannot open a PR on the target repo.
TARGET_REPO="${GITHUB_TARGET_REPO:-kartikpalan1022-reaper/deploy-doctor-demo}"
log "Checking GitHub token access to ${TARGET_REPO}"
mkdir -p .tmp/live
# GitHub sometimes answers 5xx (for example "No server is currently available").
# That is a short GitHub problem, not a token problem, so retry it a few times.
REPO_HTTP=000
for attempt in 1 2 3 4; do
  REPO_HTTP=$(curl -sS -o .tmp/live/repo.json -w '%{http_code}' \
    -H "authorization: Bearer ${GITHUB_TOKEN}" -H 'user-agent: deploy-doctor' \
    "https://api.github.com/repos/${TARGET_REPO}" 2>/dev/null) || REPO_HTTP=000
  case "$REPO_HTTP" in
    5*) echo "  GitHub returned HTTP ${REPO_HTTP}. Retry ${attempt} of 4 in 3s..."; sleep 3 ;;
    *) break ;;
  esac
done
node -e '
  const fs = require("fs");
  const repoName = process.argv[1];
  const http = process.argv[2] || "000";
  let repo = {};
  try { repo = JSON.parse(fs.readFileSync(".tmp/live/repo.json", "utf8")); } catch {}
  const message = repo.message || "";
  if (http === "200" && repo.permissions && repo.permissions.push === true) process.exit(0);
  if (http === "000") {
    console.log("Could not reach GitHub to check the token. Check your network and run again.");
  } else if (http.startsWith("5")) {
    console.log("GitHub returned HTTP " + http + " while checking the token: " + message);
    console.log("This is a GitHub server problem, not a token problem. Wait a minute and run again.");
  } else if (http === "401") {
    console.log("GitHub rejected the token (HTTP 401): " + message);
    console.log("The token in GH_TOKEN is wrong or expired. Make a new token and save it as GH_TOKEN.");
  } else if (http === "404") {
    console.log("The token cannot see " + repoName + " (HTTP 404): " + message);
    console.log("Check the token repository access, and check GITHUB_TARGET_REPO.");
  } else {
    console.log("The GitHub token cannot write to " + repoName + " (HTTP " + http + "): " + (message || "no push permission"));
    console.log("Use a token with Contents: Read and write and Pull requests: Read and write");
    console.log("on " + repoName + ". In Codespaces, save it as the secret GH_TOKEN,");
    console.log("then stop and start the codespace so the secret reaches the terminal.");
  }
  process.exit(1);
' "${TARGET_REPO}" "${REPO_HTTP}" || fail "GitHub token check failed. See the message above."

# --- Services ---------------------------------------------------------------
log "Starting Postgres and Redis in Docker"
docker compose up -d --wait postgres redis

log "Checking the sandbox image (${SANDBOX_IMAGE:-node:20-bookworm})"
docker image inspect "${SANDBOX_IMAGE:-node:20-bookworm}" >/dev/null 2>&1 \
  || docker pull "${SANDBOX_IMAGE:-node:20-bookworm}"

if [ ! -d node_modules/.prisma/client ]; then
  log "Installing dependencies"
  # No lockfile is committed yet, so a frozen install cannot work.
  pnpm_run install --no-frozen-lockfile
  pnpm_run db:generate
fi

if ! compgen -G "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}/chromium-*" >/dev/null; then
  log "Installing Chromium for the repro step"
  sudo env "PATH=$PATH" npx playwright install-deps chromium || true
  pnpm_run exec playwright install chromium
fi

log "Applying database migrations"
pnpm_run db:deploy

log "Building"
pnpm_run build

# --- API and worker ---------------------------------------------------------
mkdir -p .tmp/live

stop_pid_file() {
  local file=$1
  if [ -f "$file" ]; then
    local pid
    pid=$(cat "$file")
    kill "$pid" 2>/dev/null || true
  fi
}
# A previous run keeps both processes alive for the dashboard. Replace them.
stop_pid_file .tmp/live/worker.pid
stop_pid_file .tmp/live/api.pid
sleep 1

# Each run starts clean: the same error would otherwise dedupe to the old
# incident and would not be queued again.
log "Resetting demo incidents and queue"
docker compose exec -T postgres psql -U deploy_doctor -d deploy_doctor -q \
  -c 'TRUNCATE TABLE "Incident" CASCADE' >/dev/null
docker compose exec -T redis redis-cli FLUSHDB >/dev/null

: > .tmp/live/api.log
: > .tmp/live/worker.log

API_PID=""
WORKER_PID=""
KEEP_RUNNING=0
cleanup() {
  [ "$KEEP_RUNNING" = "1" ] && return
  [ -n "$WORKER_PID" ] && kill "$WORKER_PID" 2>/dev/null || true
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null || true
}
trap cleanup EXIT

log "Starting API and worker"
node dist/api/main.js > .tmp/live/api.log 2>&1 &
API_PID=$!
echo "$API_PID" > .tmp/live/api.pid
node dist/worker/main.js > .tmp/live/worker.log 2>&1 &
WORKER_PID=$!
echo "$WORKER_PID" > .tmp/live/worker.pid

for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null http://127.0.0.1:3000/healthz 2>/dev/null; then break; fi
  if ! kill -0 "$API_PID" 2>/dev/null; then
    tail -30 .tmp/live/api.log
    fail "API stopped at startup. Log above."
  fi
  sleep 1
done
curl -fsS -o /dev/null http://127.0.0.1:3000/healthz 2>/dev/null || {
  tail -30 .tmp/live/api.log
  fail "API did not start."
}

for _ in $(seq 1 30); do
  if grep -q "worker ready" .tmp/live/worker.log; then break; fi
  if ! kill -0 "$WORKER_PID" 2>/dev/null; then
    tail -30 .tmp/live/worker.log
    fail "Worker stopped at startup. Log above."
  fi
  sleep 1
done
grep -q "worker ready" .tmp/live/worker.log || {
  tail -30 .tmp/live/worker.log
  fail "Worker did not become ready."
}

# --- Send the demo error ----------------------------------------------------
TOKEN="${WEBHOOK_TOKEN:-}"
IFS=',' read -ra PAIRS <<< "${WEBHOOK_TOKENS:-}"
for pair in "${PAIRS[@]}"; do
  case "$pair" in
    demo-reports-api=*) TOKEN="${pair#demo-reports-api=}" ;;
  esac
done
[ -n "$TOKEN" ] || fail "No webhook token. Set WEBHOOK_TOKEN in .env."

EVENT_ID="codespace-$(date +%s)"
cat > .tmp/live/payload.json <<JSON
{
  "event_id": "${EVENT_ID}",
  "message": "TypeError: Cannot read properties of undefined (reading 'total')",
  "project_slug": "demo-reports-api",
  "environment": "production",
  "request": { "url": "https://demo.example.com/api/reports/summary?month=2026-11", "method": "GET" },
  "exception": { "values": [ {
    "type": "TypeError",
    "value": "Cannot read properties of undefined (reading 'total')",
    "stacktrace": { "frames": [
      { "filename": "src/routes/reports.js", "abs_path": "/app/src/routes/reports.js", "lineno": 10, "colno": 26, "function": "getSummary", "in_app": true },
      { "filename": "src/server.js", "abs_path": "/app/src/server.js", "lineno": 13, "colno": 5, "function": "<anonymous>", "in_app": true }
    ] }
  } ] }
}
JSON

log "Posting the demo error to the webhook"
CODE=$(curl -sS -o .tmp/live/response.json -w '%{http_code}' \
  -X POST http://127.0.0.1:3000/webhook/errors \
  -H 'content-type: application/json' \
  -H "x-deploy-doctor-token: ${TOKEN}" \
  --data-binary @.tmp/live/payload.json) || fail "Could not reach the webhook."
case "$CODE" in
  200|202) ;;
  *) cat .tmp/live/response.json; fail "Webhook returned HTTP ${CODE}." ;;
esac
INCIDENT_ID=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(".tmp/live/response.json", "utf8")).incidentId)')

if [ -n "${CODESPACE_NAME:-}" ]; then
  DASHBOARD_URL="https://${CODESPACE_NAME}-3000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}/dashboard"
else
  DASHBOARD_URL="http://localhost:3000/dashboard"
fi
echo "Incident:  ${INCIDENT_ID}"
echo "Dashboard: ${DASHBOARD_URL}"
echo "Detail:    ${DASHBOARD_URL}/incidents/${INCIDENT_ID}"

# --- Wait for the result ----------------------------------------------------
AUTH_ARGS=()
if [ -n "${DASHBOARD_PASSWORD:-}" ]; then
  AUTH_ARGS=(-u "${DASHBOARD_USER:-admin}:${DASHBOARD_PASSWORD}")
fi

TIMEOUT="${LIVE_TIMEOUT_SECONDS:-360}"
DEADLINE=$(( $(date +%s) + TIMEOUT ))
LAST=""
while :; do
  curl -fsS "${AUTH_ARGS[@]}" http://127.0.0.1:3000/incidents -o .tmp/live/incidents.json 2>/dev/null || true
  STATUS=$(node -e '
    try {
      const all = JSON.parse(require("fs").readFileSync(".tmp/live/incidents.json", "utf8")).incidents;
      const row = all.find((item) => item.id === process.argv[1]);
      console.log(row ? row.status : "");
    } catch { console.log(""); }
  ' "$INCIDENT_ID")
  if [ -n "$STATUS" ] && [ "$STATUS" != "$LAST" ]; then
    echo "  [$(date +%H:%M:%S)] status: ${STATUS}"
    LAST="$STATUS"
  fi
  case "$STATUS" in
    PR_OPENED|REJECTED|FAILED) break ;;
  esac
  if [ "$(date +%s)" -ge "$DEADLINE" ]; then
    echo "Worker log tail:"
    tail -40 .tmp/live/worker.log
    fail "Incident did not finish in ${TIMEOUT}s."
  fi
  sleep 3
done

node -e '
  const fs = require("fs");
  const all = JSON.parse(fs.readFileSync(".tmp/live/incidents.json", "utf8")).incidents;
  const item = all.find((row) => row.id === process.argv[1]);
  console.log(`\nResult: ${item.status}`);
  if (item.prUrl) console.log(`Pull request: ${item.prUrl}`);
  if (item.failureReason) console.log(`Reason: ${item.failureReason}`);
' "$INCIDENT_ID"

if [ "$STATUS" = "PR_OPENED" ]; then
  echo "Done. The PR is open for review. It was not merged."
else
  echo "Stopped before opening a PR. Full worker log: .tmp/live/worker.log"
fi

KEEP_RUNNING=1
echo "API and worker are still running so you can open ${DASHBOARD_URL}"
echo "To stop them: kill \$(cat .tmp/live/api.pid) \$(cat .tmp/live/worker.pid)"
echo "Postgres and Redis stay in Docker. Stop them with: docker compose stop postgres redis"
