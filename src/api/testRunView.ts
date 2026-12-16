import type { TestRunRecord } from "../db/incidentStore.js";
import { escapeHtml, formatDate } from "./html.js";
import { tailLog } from "./logView.js";

/**
 * Test-run history: every sandbox test run for one incident, oldest first.
 * When the same suite both passes and fails across runs, the page says so,
 * because "tests failed" alone hides a flaky suite.
 */
export type TestRunState = "none" | "passed" | "failed" | "flaky";

export interface TestRunSummary {
  state: TestRunState;
  total: number;
  passed: number;
  failed: number;
  label: string;
  detail: string;
}

export function summarizeTestRuns(runs: TestRunRecord[]): TestRunSummary {
  const passed = runs.filter((run) => run.passed).length;
  const failed = runs.length - passed;

  if (runs.length === 0) {
    return {
      state: "none",
      total: 0,
      passed: 0,
      failed: 0,
      label: "No test runs recorded",
      detail: "The pipeline has not run the test suite for this incident yet.",
    };
  }

  if (passed > 0 && failed > 0) {
    return {
      state: "flaky",
      total: runs.length,
      passed,
      failed,
      label: "Tests gave mixed results",
      detail: `The suite passed on ${passed} run${passed === 1 ? "" : "s"} and failed on ${failed}. A flaky suite can look like this. Check the history before you trust the patch.`,
    };
  }

  if (failed > 0) {
    return {
      state: "failed",
      total: runs.length,
      passed,
      failed,
      label: "Tests failed on every run",
      detail: `The suite failed on all ${failed} run${failed === 1 ? "" : "s"}.`,
    };
  }

  return {
    state: "passed",
    total: runs.length,
    passed,
    failed,
    label: "Tests passed on every run",
    detail: `The suite passed on all ${passed} run${passed === 1 ? "" : "s"}.`,
  };
}

export function renderTestRuns(runs: TestRunRecord[]): string {
  const summary = summarizeTestRuns(runs);
  const summaryHtml = `<div class="test-summary test-${summary.state}">
    <p class="test-label">${escapeHtml(summary.label)}</p>
    <p class="muted">${escapeHtml(summary.detail)}</p>
  </div>`;

  if (runs.length === 0) {
    return summaryHtml;
  }

  const rows = runs
    .map((run) => {
      const outcome = run.passed ? "PASS" : "FAIL";
      const outcomeClass = run.passed ? "test-pass" : "test-fail";
      const duration =
        run.durationMs === null ? "—" : formatDuration(run.durationMs);
      const output = tailLog(run.output, 80).text;
      const hasOutput = output.trim().length > 0;

      return `<tr>
  <td class="num">${run.attempt}</td>
  <td><span class="badge ${outcomeClass}">${outcome}</span></td>
  <td class="num">${run.exitCode}</td>
  <td class="num">${escapeHtml(duration)}</td>
  <td class="muted small">${escapeHtml(formatDate(run.createdAt))}</td>
  <td>${
    hasOutput
      ? `<details><summary>output</summary><pre class="log">${escapeHtml(output)}</pre></details>`
      : '<span class="muted small">no output</span>'
  }</td>
</tr>`;
    })
    .join("\n");

  return `${summaryHtml}
  <table>
    <thead>
      <tr><th>Attempt</th><th>Result</th><th>Exit</th><th>Duration</th><th>Ran at</th><th>Output</th></tr>
    </thead>
    <tbody>
${rows}
    </tbody>
  </table>`;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  return seconds < 60 ? `${seconds.toFixed(1)} s` : `${Math.round(seconds / 60)} min`;
}
