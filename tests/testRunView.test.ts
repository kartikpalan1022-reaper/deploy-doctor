import { describe, expect, it } from "vitest";
import { renderTestRuns, summarizeTestRuns } from "../src/api/testRunView.js";
import type { TestRunRecord } from "../src/db/incidentStore.js";

function makeRun(overrides: Partial<TestRunRecord> = {}): TestRunRecord {
  return {
    id: "run_1",
    incidentId: "inc_1",
    attempt: 1,
    passed: true,
    exitCode: 0,
    durationMs: 4200,
    output: "Tests: 3 passed, 3 total",
    createdAt: new Date("2026-05-01T10:02:00.000Z"),
    ...overrides,
  };
}

describe("summarizeTestRuns", () => {
  it("reports no runs yet", () => {
    const summary = summarizeTestRuns([]);

    expect(summary.state).toBe("none");
    expect(summary.total).toBe(0);
    expect(summary.label).toBe("No test runs recorded");
  });

  it("reports a suite that passed on every run", () => {
    const summary = summarizeTestRuns([
      makeRun({ id: "run_1" }),
      makeRun({ id: "run_2", attempt: 2 }),
    ]);

    expect(summary.state).toBe("passed");
    expect(summary.passed).toBe(2);
    expect(summary.failed).toBe(0);
  });

  it("reports a suite that failed on every run", () => {
    const summary = summarizeTestRuns([
      makeRun({ id: "run_1", passed: false, exitCode: 1 }),
      makeRun({ id: "run_2", attempt: 2, passed: false, exitCode: 1 }),
    ]);

    expect(summary.state).toBe("failed");
    expect(summary.failed).toBe(2);
    expect(summary.label).toBe("Tests failed on every run");
  });

  it("flags mixed results as flaky", () => {
    const summary = summarizeTestRuns([
      makeRun({ id: "run_1", passed: false, exitCode: 1 }),
      makeRun({ id: "run_2", attempt: 2, passed: true, exitCode: 0 }),
    ]);

    expect(summary.state).toBe("flaky");
    expect(summary.passed).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.label).toBe("Tests gave mixed results");
    expect(summary.detail).toContain("flaky");
  });
});

describe("renderTestRuns", () => {
  it("shows every attempt with its result and exit code", () => {
    const html = renderTestRuns([
      makeRun({ id: "run_1", attempt: 1, passed: false, exitCode: 1 }),
      makeRun({ id: "run_2", attempt: 2, passed: true, exitCode: 0 }),
    ]);

    expect(html).toContain("Tests gave mixed results");
    expect(html).toContain(">FAIL<");
    expect(html).toContain(">PASS<");
    expect(html).toContain("Attempt");
    expect(html).toContain("4.2 s");
    expect(html).toContain("2026-05-01 10:02:00Z");
  });

  it("keeps the failure output in a collapsible block", () => {
    const html = renderTestRuns([
      makeRun({ passed: false, exitCode: 1, output: "FAIL src/summary.test.js" }),
    ]);

    expect(html).toContain("<details>");
    expect(html).toContain("FAIL src/summary.test.js");
  });

  it("escapes the test output", () => {
    const html = renderTestRuns([
      makeRun({ passed: false, exitCode: 1, output: "<script>alert(1)</script>" }),
    ]);

    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("shows the empty state when there are no runs", () => {
    const html = renderTestRuns([]);

    expect(html).toContain("No test runs recorded");
    expect(html).not.toContain("<table>");
  });

  it("shows a missing duration and empty output without breaking", () => {
    const html = renderTestRuns([
      makeRun({ durationMs: null, output: "   " }),
    ]);

    expect(html).toContain("—");
    expect(html).toContain("no output");
  });
});
