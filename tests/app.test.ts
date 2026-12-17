import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/app.js";
import type { Config } from "../src/config.js";
import type {
  IncidentRecord,
  IncidentStore,
  TestRunRecord,
} from "../src/db/incidentStore.js";

const config: Config = {
  nodeEnv: "test",
  logLevel: "silent",
  apiPort: 3000,
  dashboardBaseUrl: "http://localhost:3000",
  dashboardUser: "admin",
  databaseUrl: "postgresql://u:p@localhost:5432/db?schema=public",
  redisUrl: "redis://localhost:6379",
  webhookToken: "test-token",
  webhookTokens: {},
  logTailPollMs: 1000,
  sandboxImage: "node:20-bookworm",
  sandboxTimeoutMs: 240_000,
  sandboxMaxLogLines: 400,
  sandboxWorkRoot: "/tmp/deploy-doctor/sandboxes",
  demoTarget: {
    repoUrl: "https://github.com/kartikpalan1022-reaper/deploy-doctor-demo.git",
    branch: "main",
    port: 4000,
    healthPath: "/health",
    endpoint: "/api/reports/summary",
  },
  geminiModel: "gemini-2.5-flash",
  geminiFallbackModels: [],
  githubTargetRepo: "kartikpalan1022-reaper/deploy-doctor-demo",
  githubBaseBranch: "main",
};

function makeIncident(overrides: Partial<IncidentRecord> = {}): IncidentRecord {
  return {
    id: "inc_1",
    fingerprint: "b".repeat(64),
    status: "PR_OPENED",
    service: "demo-reports-api",
    environment: "production",
    release: null,
    errorName: "TypeError",
    errorMessage: "Cannot read properties of undefined (reading 'total')",
    stackTrace: "at getSummary (/app/src/routes/reports.js:10:26)",
    endpoint: "/api/reports/summary",
    httpMethod: "GET",
    occurrences: 2,
    reproTrace: null,
    reproFiles: ["src/routes/reports.js"],
    sandboxLog: "GET /api/reports/summary -> 500",
    patchDiff: "@@ -1 +1 @@\n-const total = data.total;\n+const total = data?.total ?? 0;",
    patchReason: "Guard the missing summary object",
    branch: "deploy-doctor/inc_1",
    prUrl: "https://github.com/owner/repo/pull/12",
    prNumber: 12,
    failureReason: null,
    firstSeenAt: new Date("2026-05-01T10:00:00.000Z"),
    lastSeenAt: new Date("2026-05-01T10:05:00.000Z"),
    ...overrides,
  };
}

function makeStore(
  incidents: IncidentRecord[],
  testRuns: TestRunRecord[] = [],
): IncidentStore {
  const byId = new Map(incidents.map((incident) => [incident.id, incident]));

  return {
    touch: () => Promise.reject(new Error("not used in this test")),
    get: (id) => Promise.resolve(byId.get(id) ?? null),
    setStatus: () => Promise.resolve(),
    saveRepro: () => Promise.resolve(),
    savePatch: () => Promise.resolve(),
    savePullRequest: () => Promise.resolve(),
    markFailed: () => Promise.resolve(),
    markRejected: () => Promise.resolve(),
    saveTestRun: () => Promise.resolve(),
    listTestRuns: (id) =>
      Promise.resolve(testRuns.filter((run) => run.incidentId === id)),
    list: () => Promise.resolve(incidents),
  };
}

const incidents = [makeIncident()];
const testRuns: TestRunRecord[] = [
  {
    id: "run_1",
    incidentId: "inc_1",
    attempt: 1,
    passed: false,
    exitCode: 1,
    durationMs: 1200,
    output: "FAIL src/summary.test.js",
    createdAt: new Date("2026-05-01T10:02:00.000Z"),
  },
  {
    id: "run_2",
    incidentId: "inc_1",
    attempt: 2,
    passed: true,
    exitCode: 0,
    durationMs: 900,
    output: "ok 2 tests",
    createdAt: new Date("2026-05-01T10:03:00.000Z"),
  },
];
const app = buildApp({
  config,
  store: makeStore(incidents, testRuns),
  enqueue: () => Promise.resolve(true),
});

const securedConfig: Config = {
  ...config,
  dashboardUser: "ops",
  dashboardPassword: "s3cret",
  webhookTokens: {
    "demo-reports-api": "svc-token",
    "payments-api": "pay-token",
  },
};

function makeIngestStore(): IncidentStore {
  return {
    ...makeStore(incidents, testRuns),
    touch: () =>
      Promise.resolve({
        incident: makeIncident({ id: "inc_new", status: "RECEIVED" }),
        created: true,
      }),
  };
}

const securedApp = buildApp({
  config: securedConfig,
  store: makeIngestStore(),
  enqueue: () => Promise.resolve(true),
});

afterAll(async () => {
  await app.close();
  await securedApp.close();
});

describe("GET /dashboard", () => {
  it("links each incident to its detail page", async () => {
    const response = await app.inject({ method: "GET", url: "/dashboard" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain('href="/dashboard/incidents/inc_1"');
  });
});

describe("GET /dashboard/incidents/:id", () => {
  it("renders the PR status, the diff and the sandbox log", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/dashboard/incidents/inc_1",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("PR #12 is open and waits for review");
    expect(response.body).toContain("https://github.com/owner/repo/pull/12");
    expect(response.body).toContain("diff-add");
    expect(response.body).toContain("+const total = data?.total ?? 0;");
    expect(response.body).toContain("GET /api/reports/summary -&gt; 500");
  });

  it("shows the stored test-run history and the flaky signal", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/dashboard/incidents/inc_1",
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Tests gave mixed results");
    expect(response.body).toContain("FAIL src/summary.test.js");
    expect(response.body).toContain("ok 2 tests");
  });

  it("returns a 404 page for an unknown incident", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/dashboard/incidents/does-not-exist",
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("Incident not found");
  });
});

function basicAuth(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

function sentryPayload(service: string) {
  return {
    event_id: "evt_1",
    message: "TypeError: boom",
    project_slug: service,
    environment: "production",
  };
}

describe("dashboard auth", () => {
  it("asks for credentials when the dashboard password is set", async () => {
    const response = await securedApp.inject({ method: "GET", url: "/dashboard" });

    expect(response.statusCode).toBe(401);
    expect(response.headers["www-authenticate"]).toContain("Basic");
  });

  it("rejects a wrong password and accepts the configured login", async () => {
    const wrong = await securedApp.inject({
      method: "GET",
      url: "/dashboard",
      headers: { authorization: basicAuth("ops", "wrong") },
    });
    expect(wrong.statusCode).toBe(401);

    const ok = await securedApp.inject({
      method: "GET",
      url: "/dashboard",
      headers: { authorization: basicAuth("ops", "s3cret") },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain("Deploy Doctor");
  });

  it("guards the incident detail page and the incidents JSON", async () => {
    const detail = await securedApp.inject({
      method: "GET",
      url: "/dashboard/incidents/inc_1",
    });
    expect(detail.statusCode).toBe(401);

    const json = await securedApp.inject({ method: "GET", url: "/incidents" });
    expect(json.statusCode).toBe(401);

    const jsonOk = await securedApp.inject({
      method: "GET",
      url: "/incidents",
      headers: { authorization: basicAuth("ops", "s3cret") },
    });
    expect(jsonOk.statusCode).toBe(200);
    expect(jsonOk.json()).toMatchObject({ incidents: [{ id: "inc_1" }] });
  });

  it("leaves the health check open", async () => {
    const health = await securedApp.inject({ method: "GET", url: "/healthz" });
    expect(health.statusCode).toBe(200);
  });
});

describe("POST /webhook/errors auth", () => {
  it("accepts the token of the event's own service", async () => {
    const response = await securedApp.inject({
      method: "POST",
      url: "/webhook/errors",
      headers: { "x-deploy-doctor-token": "svc-token" },
      payload: sentryPayload("demo-reports-api"),
    });

    expect(response.statusCode).toBe(202);
  });

  it("rejects another service's token and the shared token for a service with its own", async () => {
    const otherService = await securedApp.inject({
      method: "POST",
      url: "/webhook/errors",
      headers: { "x-deploy-doctor-token": "pay-token" },
      payload: sentryPayload("demo-reports-api"),
    });
    expect(otherService.statusCode).toBe(401);

    const shared = await securedApp.inject({
      method: "POST",
      url: "/webhook/errors",
      headers: { "x-deploy-doctor-token": "test-token" },
      payload: sentryPayload("demo-reports-api"),
    });
    expect(shared.statusCode).toBe(401);
  });

  it("falls back to the shared token for a service without its own token", async () => {
    const response = await securedApp.inject({
      method: "POST",
      url: "/webhook/errors",
      headers: { "x-deploy-doctor-token": "test-token" },
      payload: sentryPayload("other-service"),
    });

    expect(response.statusCode).toBe(202);
  });

  it("rejects a request without a token", async () => {
    const response = await securedApp.inject({
      method: "POST",
      url: "/webhook/errors",
      payload: sentryPayload("demo-reports-api"),
    });

    expect(response.statusCode).toBe(401);
  });
});
