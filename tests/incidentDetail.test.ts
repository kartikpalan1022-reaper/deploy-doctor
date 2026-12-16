import { describe, expect, it } from "vitest";
import { renderIncidentDetail, renderNotFound } from "../src/api/incidentDetail.js";
import type { IncidentRecord, TestRunRecord } from "../src/db/incidentStore.js";

function makeIncident(overrides: Partial<IncidentRecord> = {}): IncidentRecord {
  return {
    id: "inc_1",
    fingerprint: "a".repeat(64),
    status: "PR_OPENED",
    service: "demo-reports-api",
    environment: "production",
    release: null,
    errorName: "TypeError",
    errorMessage: "Cannot read properties of undefined (reading 'total')",
    stackTrace: "at getSummary (/app/src/routes/reports.js:10:26)",
    endpoint: "/api/reports/summary",
    httpMethod: "GET",
    occurrences: 3,
    reproTrace: "at getSummary (/app/src/routes/reports.js:11:31)",
    reproFiles: ["src/routes/reports.js"],
    sandboxLog: "booting app\nGET /api/reports/summary -> 500",
    patchDiff:
      "diff --git a/src/routes/reports.js b/src/routes/reports.js\n--- a/src/routes/reports.js\n+++ b/src/routes/reports.js\n@@ -1 +1 @@\n-const total = data.total;\n+const total = data?.total ?? 0;",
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

function makeTestRun(overrides: Partial<TestRunRecord> = {}): TestRunRecord {
  return {
    id: "run_1",
    incidentId: "inc_1",
    attempt: 1,
    passed: false,
    exitCode: 1,
    durationMs: 2500,
    output: "FAIL src/routes/reports.test.js",
    createdAt: new Date("2026-05-01T10:02:00.000Z"),
    ...overrides,
  };
}

describe("renderIncidentDetail", () => {
  it("shows the PR status, the diff and the sandbox log", () => {
    const html = renderIncidentDetail(makeIncident());

    expect(html).toContain("PR #12 is open and waits for review");
    expect(html).toContain("https://github.com/owner/repo/pull/12");
    expect(html).toContain("deploy-doctor/inc_1");
    expect(html).toContain("Guard the missing summary object");
    expect(html).toContain("diff-add");
    expect(html).toContain("+const total = data?.total ?? 0;");
    expect(html).toContain("GET /api/reports/summary -&gt; 500");
    expect(html).toContain("src/routes/reports.js");
    expect(html).toContain("TypeError");
    expect(html).toContain("First seen 2026-05-01 10:00:00Z");
  });

  it("escapes untrusted fields and the patch diff", () => {
    const html = renderIncidentDetail(
      makeIncident({
        errorMessage: "<script>alert(1)</script>",
        patchDiff: "+const x = '<img src=x onerror=alert(1)>';",
        sandboxLog: "<b>boom</b>",
      }),
    );

    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>boom</b>");
  });

  it("shows the failure reason when no PR was opened", () => {
    const html = renderIncidentDetail(
      makeIncident({
        status: "FAILED",
        prUrl: null,
        prNumber: null,
        branch: null,
        patchDiff: null,
        failureReason: "Tests failed after the patch",
      }),
    );

    expect(html).toContain("No pull request was opened");
    expect(html).toContain("Tests failed after the patch");
    expect(html).toContain("No patch was proposed.");
  });

  it("shows the test-run history and the flaky signal", () => {
    const html = renderIncidentDetail(makeIncident(), [
      makeTestRun({ attempt: 1, passed: false, exitCode: 1 }),
      makeTestRun({ id: "run_2", attempt: 2, passed: true, exitCode: 0 }),
    ]);

    expect(html).toContain("Test runs");
    expect(html).toContain("Tests gave mixed results");
    expect(html).toContain("FAIL src/routes/reports.test.js");
  });

  it("shows the empty test-run state when no runs exist", () => {
    const html = renderIncidentDetail(makeIncident(), []);

    expect(html).toContain("No test runs recorded");
  });

  it("has a back link to the dashboard", () => {
    expect(renderIncidentDetail(makeIncident())).toContain('href="/dashboard"');
  });
});

describe("renderNotFound", () => {
  it("names the missing id and escapes it", () => {
    const html = renderNotFound("missing<script>");

    expect(html).toContain("Incident not found");
    expect(html).toContain("missing&lt;script&gt;");
    expect(html).not.toContain("missing<script>");
  });
});
