# Deploy Doctor

An agent that takes a production error from **incident** to **reviewable pull request**:
it dedupes the error, reproduces it in a sandbox, asks Gemini for a patch, checks the
patch against the stack trace, runs the tests, and opens a PR.

**It never merges.** The last step of the pipeline is a pull request that a human
has to read.

Day 1 is published at [kartikpalan1022-reaper/deploy-doctor](https://github.com/kartikpalan1022-reaper/deploy-doctor),
with the demo target at [kartikpalan1022-reaper/deploy-doctor-demo](https://github.com/kartikpalan1022-reaper/deploy-doctor-demo).

The first live run opened [pull request #1](https://github.com/kartikpalan1022-reaper/deploy-doctor-demo/pull/1):
the agent reproduced the demo error, patched `src/routes/reports.js`, ran the tests and opened
the PR for review. The PR is open and not merged; a human decides.

```
Sentry webhook ─┐
                ├─> intake ─> fingerprint ─> Postgres (dedupe) ─> BullMQ
log tailer ─────┘                                                    │
                                                                     v
                          ┌──────────────────────────── worker ─────┴───────┐
                          │ 1. clone target repo into a temp dir            │
                          │ 2. boot it in a Docker container                │
                          │ 3. hit the failing endpoint with Playwright     │
                          │ 4. capture the stack trace                      │
                          │ 5. Gemini -> unified diff                       │
                          │ 6. scope check: only files named in the trace   │
                          │ 7. git apply + run the test suite               │
                          │ 8. open PR on deploy-doctor/<incident-id>       │
                          └─────────────────────────────────────────────────┘
                                              │
                                    dashboard (server-rendered)
```

## Why the design looks like this

**One incident per fingerprint.** The fingerprint is a SHA-256 of the error type, the
message with volatile values masked (UUIDs, ids, timestamps, numbers), and the ordered
repository frames of the stack trace. A retry storm produces one incident with
`occurrences = n`, not a thousand jobs. Postgres enforces it with a unique index, and
BullMQ uses the incident id as `jobId`, so the queue is idempotent too.

**Two intake paths, one event shape.** `POST /webhook/errors` speaks Sentry (raw event
or internal-integration envelope). The log tailer parses error lines from a file. Both
produce the same `ErrorEvent`, so nothing downstream knows or cares where an error came
from.

**The sandbox is an interface.** `src/sandbox/types.ts` defines `Sandbox`; the Day 1
implementation (`DockerSandbox`) clones, boots and drives the app in a container. A
hosted runner can replace it without touching the pipeline. The demo target is
`fixtures/demo-app`, a small Express service with one real bug, published as
`kartikpalan1022-reaper/deploy-doctor-demo`.

**The model is untrusted.** Gemini gets the error, the reproduction trace and the
contents of at most five files named in the trace. It gets no credentials and no
repository access. Its diff is parsed by a strict parser and then checked against an
allowlist built from the stack trace. CI config, lockfiles, Dockerfiles and `.env` files
are blocked even if a frame names them. A patch that does not apply, or that breaks the
tests, never reaches GitHub.

**Secrets stay local.** Prompts are redacted twice: literal values from sensitive env
vars are replaced, and credential shapes (`ghp_…`, `AIza…`, `postgres://…`) are masked.
`assertPromptIsClean` refuses to call the model if a secret value is still present.
`.env` is git-ignored; only `.env.example` is committed.

### Patch retry

One incident gets at most two patch attempts (`src/llm/patchLoop.ts`). The second
attempt happens only when the first patch applied but the test suite failed, because
that is the only case where the model gets new evidence: the tail of the test output.
The sandbox worktree is reset first, so the new diff applies to the original files.
A scope violation, a diff that does not apply, or a model error stops at the first
attempt: there is nothing new to show the model.

If Gemini answers 429, 500, 502, 503 or 504, the client tries the next model in
`GEMINI_FALLBACK_MODELS` before it gives up. A 400 or 401 is not retried, because a
bad request or a bad key fails the same way on every model.

**No merge path.** `src/github/pr.ts` can create blobs, a tree, a commit, a branch under
`deploy-doctor/` and a PR. It contains no merge call, and it throws if asked to use a
protected branch.

### Incident detail page

`GET /dashboard/incidents/<id>` is a server-rendered page for one incident. It shows:

- the pull request status: an open PR link and branch, or the reason no PR was opened,
- the error message and stack trace,
- the patch reason and the diff, with added and removed lines marked,
- the files named in the trace and the sandbox log (the last 400 lines).

Every incident on the dashboard links to its page. Unknown ids return a 404 page.
All fields are HTML-escaped, because the error text and the model output are untrusted.

### Test-run history

Every sandbox test run is saved in Postgres (`TestRun`, one row per patch attempt) with
the attempt number, pass/fail, exit code, duration and the tail of the output. The
pipeline writes the row before it looks at the result, so a failed run is kept too.

The incident detail page shows the runs oldest first. When the same suite passed on
one run and failed on another, the page marks the suite as flaky ("Tests gave mixed
results") instead of showing only the final "tests failed". Each run has a collapsible
output block so you can see what the suite printed.

### Dashboard login and webhook tokens

`/dashboard`, `/dashboard/incidents/<id>` and `/incidents` are behind HTTP Basic
auth when `DASHBOARD_PASSWORD` is set. The user name comes from `DASHBOARD_USER`
(default `admin`). In production a missing password is a configuration error, so
the dashboard never starts open by accident. `/healthz` and `/webhook/errors`
never ask for the dashboard login.

Webhook tokens can be split per service. `WEBHOOK_TOKENS` takes `service=token`
pairs separated by commas:

```
WEBHOOK_TOKENS=demo-reports-api=token-a,payments-api=token-b
```

The service comes from the event (`project_slug` in Sentry). A service with its
own token accepts only that token, so one leaked token cannot post errors for
another service. Services without an entry fall back to the shared
`WEBHOOK_TOKEN`. Tokens are compared in constant time, and the values are never
logged or sent to the model.

## Layout

```
src/
  api/        Fastify app: webhook, incidents JSON, dashboard list and detail pages, health
  worker/     BullMQ worker + the reproduce→patch→PR pipeline, queue setup
  github/     Octokit client; branch + PR creation, merge-free by construction
  sandbox/    Sandbox interface, Docker + Playwright implementation
  llm/        Gemini client, prompt, secret redaction, diff parser, scope check
  db/         Prisma incident store behind an interface
  intake/     Event contract, Sentry adapter, fingerprinting, stack parsing, log tailer
prisma/       Schema and migrations
fixtures/     demo-app: the Day 1 target repository
tests/        Unit tests for fingerprinting, diff parsing, scope checks, redaction, API pages
```

## Run it in GitHub Codespaces (no local setup)

Codespaces gives you a cloud Linux machine with Node, pnpm and Docker inside.
Nothing runs on your PC.

1. Add two codespace secrets to this repo: **Settings → Secrets and variables → Codespaces → New repository secret**:
   `GEMINI_API_KEY` and `GH_TOKEN` (the GitHub token).
   GitHub blocks secret names that start with `GITHUB_`, so the secret name is `GH_TOKEN`.
   The live script copies it into `GITHUB_TOKEN` in `.env`.
2. On the repo page click **Code → Codespaces → Create codespace on main** and wait for setup to finish.
3. In the Codespaces terminal run:

   ```bash
   bash scripts/live-demo.sh
   ```

   The script starts Postgres and Redis, applies migrations, builds, starts the API and the worker,
   posts the demo error, and waits for the incident to end. It prints the incident status, the
   pull request link (when one is opened), and the dashboard link. The API and worker stay running
   so you can open the dashboard; the script prints the command to stop them.

If you created the codespace before adding the secrets, either put `GEMINI_API_KEY` and
`GITHUB_TOKEN` in `.env` yourself, or stop the codespace and start it again so the secrets reach it.
The run uses the free Codespaces quota (120 core-hours per month on the free plan).

## Run it locally

Prereqs: Node 20, pnpm 9, Docker.

```bash
cp .env.example .env          # then fill in GEMINI_API_KEY and GITHUB_TOKEN
pnpm install
pnpm db:generate
pnpm db:migrate                # needs Postgres running
pnpm test
pnpm dev:api                   # http://localhost:3000/dashboard
pnpm dev:worker                # separate terminal
```

With Docker for the whole stack:

```bash
docker compose up --build
```

The worker needs `/var/run/docker.sock`; the sandbox work root must be mounted at the
same absolute path on the host and in the worker, otherwise the host daemon cannot bind
the cloned repo into the app container.

### Send an error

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

### Tail a log instead

```bash
pnpm tail:logs ./logs/production.log
```

One error line becomes one event:

```
2026-05-01T10:00:00.000Z ERROR demo-reports-api TypeError: Cannot read properties of undefined (reading 'total') at getSummary (/app/src/routes/reports.js:10:26) at /app/src/server.js:13:5
```

## Tests

```bash
pnpm test        # vitest
pnpm typecheck
pnpm lint
```

The unit tests cover the three decisions that can silently ruin the pipeline:
fingerprint stability (dedupe), diff parsing (what the model returned), and the
file allowlist (what the agent is allowed to edit). Redaction and stack parsing have
tests too, because they feed the first two.

## Day 1 status

| Area | State |
| --- | --- |
| Repo setup, TypeScript, ESLint, folder structure | Done |
| Sentry-style webhook + log tailer | Done |
| Fingerprint dedupe + Prisma storage | Done |
| BullMQ queue + worker process | Done |
| Sandbox (clone, boot, Playwright, trace) | Done: ran in the live Codespaces run |
| Gemini patch step + diff parse + scope check | Done: ran in the live Codespaces run |
| PR step (Octokit, `deploy-doctor/<id>`) | Done: opened [PR #1](https://github.com/kartikpalan1022-reaper/deploy-doctor-demo/pull/1) in the live run |
| Dashboard v1 | Done: plain server-rendered page |
| Dashboard login and per-service webhook tokens | Done: see [Dashboard login and webhook tokens](#dashboard-login-and-webhook-tokens) |
| Incident detail page (sandbox log, diff, PR status) | Done: ran in the live Codespaces run ([PR #1](https://github.com/kartikpalan1022-reaper/deploy-doctor-demo/pull/1)) |
| Postgres-backed test-run history | Done: ran in the live Codespaces run with Postgres |
| Live reproduction of the demo bug | Done: reproduced and fixed in [PR #1](https://github.com/kartikpalan1022-reaper/deploy-doctor-demo/pull/1) |

## Day 2

All Day 2 items ran in the live Codespaces run that opened
[PR #1](https://github.com/kartikpalan1022-reaper/deploy-doctor-demo/pull/1).

- Publish the demo target and run one incident end to end, recording the trace.
  Done: [PR #1](https://github.com/kartikpalan1022-reaper/deploy-doctor-demo/pull/1) is the result of that run.
- Model fallback and patch retry (Gemini once, then a second prompt with the test output).
  Done: see [Patch retry](#patch-retry).
- Postgres-backed test-run history so a flaky suite is visible, not just "tests failed".
  Done: see [Test-run history](#test-run-history).
- Better dashboard: incident detail page with the sandbox log, the diff and the PR status.
  Done: see [Incident detail page](#incident-detail-page).
- Auth on the dashboard and per-service webhook tokens.
  Done: see [Dashboard login and webhook tokens](#dashboard-login-and-webhook-tokens).
