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
  databaseUrl: "postgresql://u:p@localhost:5432/db?schema=public",
  redisUrl: "redis://localhost:6379",
  webhookToken: "test-token",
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

afterAll(async () => {
  await app.close();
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
