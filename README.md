# Deploy Doctor

An agent that turns a production error into a pull request for review.

When the live app breaks, Deploy Doctor reads the error, reproduces it in a safe
sandbox, asks Gemini for a fix, runs the tests, and opens a pull request. A human
reviews the pull request. **The agent never merges.**

The first live run opened [pull request #1](https://github.com/kartikpalan1022-reaper/deploy-doctor-demo/pull/1)
on the demo app: the agent reproduced the bug, fixed one file, passed the tests, and
opened the pull request. The pull request is still open.

- Agent repo: [kartikpalan1022-reaper/deploy-doctor](https://github.com/kartikpalan1022-reaper/deploy-doctor)
- Demo app repo: [kartikpalan1022-reaper/deploy-doctor-demo](https://github.com/kartikpalan1022-reaper/deploy-doctor-demo)

## How it works

1. An error comes in from a Sentry webhook or from a log file.
2. The agent groups repeated errors into one incident.
3. It clones the app and starts it in a Docker sandbox (an isolated container).
4. It replays the failing request with Playwright and saves the stack trace.
5. It sends the error and up to five related files to Gemini and gets a patch back.
6. It checks that the patch only edits files named in the stack trace.
7. It applies the patch and runs the test suite.
8. It opens a pull request on a `deploy-doctor/<incident-id>` branch.

```
Sentry webhook ─┐
                ├─> intake ─> fingerprint ─> Postgres ─> BullMQ queue
log tailer ─────┘                                             │
                                                              v
                                        worker: reproduce ─> patch ─> test ─> pull request
                                                              │
                                                  dashboard (incidents, diff, test runs)
```

## Why it is safe

- **The model is not trusted.** Gemini gets the error and a few files. It gets no keys
  and no repo access.
- **The patch is checked.** It may only touch files named in the stack trace. A patch
  that does not apply or breaks the tests never reaches GitHub.
- **Secrets stay local.** Secret values are masked before any prompt is sent.
- **No merge path.** The GitHub code can open a pull request but has no merge call.
- **One incident per error.** Repeated errors are merged with a hash (fingerprint), so
  an error storm creates one job, not thousands.
- **Limited retries.** The model gets a second try only when the first patch applied
  but the tests failed. If Gemini is busy, the client tries the next fallback model.

## Run in GitHub Codespaces

Codespaces gives you a cloud Linux machine with Node, pnpm and Docker. Nothing runs
on your PC.

1. Add two Codespaces secrets to the repo under **Settings → Secrets and variables →
   Codespaces**: `GEMINI_API_KEY` and `GH_TOKEN`. GitHub blocks names that start with
   `GITHUB_`, so the token secret is called `GH_TOKEN`.
2. On the repo page, click **Code → Codespaces → Create codespace on main** and wait
   for setup to finish.
3. In the Codespaces terminal, run:

   ```bash
   bash scripts/live-demo.sh
   ```

   The script starts Postgres and Redis, applies the database migrations, builds the
   app, starts the API and the worker, posts the demo error, and waits for the
   incident to finish. It prints the status, the pull request link, and the dashboard
   link. The API and worker stay running so you can open the dashboard.

If you added the secrets after creating the codespace, add `GEMINI_API_KEY` and
`GITHUB_TOKEN` to `.env` yourself, or stop and restart the codespace.

## Run locally

Prereqs: Node 20, pnpm 9, Docker.

```bash
cp .env.example .env          # fill in GEMINI_API_KEY and GITHUB_TOKEN
pnpm install
pnpm db:generate
pnpm db:migrate               # needs Postgres running
pnpm test
pnpm dev:api                  # http://localhost:3000/dashboard
pnpm dev:worker               # separate terminal
```

Or run the whole stack in Docker:

```bash
docker compose up --build
```

The worker needs `/var/run/docker.sock`. The sandbox work folder must be mounted at
the same path on the host and in the worker.

## Send an error

```bash
curl -X POST http://localhost:3000/webhook/errors \
  -H 'content-type: application/json' \
  -H 'x-deploy-doctor-token: change-me' \
  -d '{
    "event_id": "evt_1",
    "message": "TypeError: Cannot read properties of undefined (reading '\''total'\'')",
    "project_slug": "demo-reports-api",
    "environment": "production",
    "request": { "url": "https://demo.example.com/api/reports/summary?month=2026-11", "method": "GET" },
    "exception": { "values": [ {
      "type": "TypeError",
      "value": "Cannot read properties of undefined (reading '\''total'\'')",
      "stacktrace": { "frames": [
        { "filename": "src/routes/reports.js", "abs_path": "/app/src/routes/reports.js", "lineno": 10, "colno": 26, "function": "getSummary", "in_app": true },
        { "filename": "src/server.js", "abs_path": "/app/src/server.js", "lineno": 13, "colno": 5, "function": "<anonymous>", "in_app": true }
      ] }
    } ] }
  }'
```

The first call returns `202` with `deduped: false`. Send it again: `200` with
`deduped: true` and the same `incidentId`.

## Tail a log instead

```bash
pnpm tail:logs ./logs/production.log
```

One error line becomes one event:

```
2026-05-01T10:00:00.000Z ERROR demo-reports-api TypeError: Cannot read properties of undefined (reading 'total') at getSummary (/app/src/routes/reports.js:10:26) at /app/src/server.js:13:5
```

## Dashboard and webhook tokens

- `/dashboard`, `/dashboard/incidents/<id>` and `/incidents` show incidents, the diff,
  the sandbox log (the last 400 lines), and each test run.
- The dashboard uses HTTP Basic auth when `DASHBOARD_PASSWORD` is set. The user name
  is `DASHBOARD_USER` (default `admin`). In production, a missing password is a
  configuration error.
- `/healthz` and `/webhook/errors` never ask for the dashboard login.
- `WEBHOOK_TOKENS` can give each service its own token:

  ```
  WEBHOOK_TOKENS=demo-reports-api=token-a,payments-api=token-b
  ```

  A service with its own token accepts only that token. Services without an entry
  use the shared `WEBHOOK_TOKEN`. Tokens are never logged or sent to the model.

## Tests

```bash
pnpm test        # vitest
pnpm typecheck
pnpm lint
```

The unit tests cover fingerprinting (dedupe), diff parsing, the file allowlist, secret
redaction, stack parsing, and the API pages.

## Project layout

```
src/
  api/        Fastify app: webhook, incidents JSON, dashboard pages, health
  worker/     BullMQ worker and the reproduce → patch → pull request pipeline
  github/     Octokit client: branch and pull request creation, no merge
  sandbox/    Sandbox interface and the Docker + Playwright implementation
  llm/        Gemini client, prompt, secret redaction, diff parser, scope check
  db/         Prisma incident store behind an interface
  intake/     Event contract, Sentry adapter, fingerprinting, stack parsing, log tailer
prisma/       Schema and migrations
fixtures/     demo-app: the demo target repository
tests/        Unit tests
```
