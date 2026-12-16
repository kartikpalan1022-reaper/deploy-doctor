import { describe, expect, it } from "vitest";
import type {
  IncidentRecord,
  IncidentStore,
  SaveTestRunInput,
} from "../src/db/incidentStore.js";
import { parseUnifiedDiff } from "../src/llm/diff.js";
import type { PatchProposal } from "../src/llm/gemini.js";
import type { ReproTarget, Sandbox, TestRunResult } from "../src/sandbox/types.js";
import { runIncidentPipeline } from "../src/worker/pipeline.js";

const target: ReproTarget = {
  repoUrl: "https://github.com/owner/demo.git",
  branch: "main",
  endpoint: "/api/reports/summary",
  httpMethod: "GET",
  port: 4000,
  healthPath: "/health",
  installCommand: "npm install",
  startCommand: "npm start",
  testCommand: "npm test",
};

const incident: IncidentRecord = {
  id: "inc_1",
  fingerprint: "c".repeat(64),
  status: "QUEUED",
  service: "demo-reports-api",
  environment: "production",
  release: null,
  errorName: "TypeError",
  errorMessage: "Cannot read properties of undefined (reading 'total')",
  stackTrace: "at getSummary (/app/src/routes/reports.js:10:26)",
  endpoint: "/api/reports/summary",
  httpMethod: "GET",
  occurrences: 1,
  reproTrace: null,
  reproFiles: [],
  sandboxLog: null,
  patchDiff: null,
  patchReason: null,
  branch: null,
  prUrl: null,
  prNumber: null,
  failureReason: null,
  firstSeenAt: new Date("2026-05-01T10:00:00.000Z"),
  lastSeenAt: new Date("2026-05-01T10:00:00.000Z"),
};

function makeStore(savedRuns: SaveTestRunInput[]): IncidentStore {
  return {
    touch: () => Promise.reject(new Error("not used")),
    get: () => Promise.resolve(incident),
    setStatus: () => Promise.resolve(),
    saveRepro: () => Promise.resolve(),
    savePatch: () => Promise.resolve(),
    savePullRequest: () => Promise.resolve(),
    markFailed: () => Promise.resolve(),
    markRejected: () => Promise.resolve(),
    saveTestRun: (_id, input) => {
      savedRuns.push(input);
      return Promise.resolve();
    },
    listTestRuns: () => Promise.resolve([]),
    list: () => Promise.resolve([incident]),
  };
}

function makeSandbox(results: TestRunResult[]): Sandbox {
  let call = 0;
  return {
    reproduce: () =>
      Promise.resolve({
        reproduced: true,
        trace: "at getSummary (/app/src/routes/reports.js:10:26)",
        files: ["src/routes/reports.js"],
        workspaceDir: "/tmp/ws",
        log: "GET /api/reports/summary -> 500",
        statusCode: 500,
      }),
    readFile: () => Promise.resolve("const total = data.total;"),
    applyPatch: () => Promise.resolve({ applied: true, output: "patch applied" }),
    resetWorkspace: () => Promise.resolve(),
    runTests: () => {
      const result = results[Math.min(call, results.length - 1)];
      call += 1;
      if (!result) return Promise.reject(new Error("no test result queued"));
      return Promise.resolve(result);
    },
    dispose: () => Promise.resolve(),
  };
}

function makeModel(): { proposePatch: () => Promise<PatchProposal> } {
  let call = 0;
  return {
    proposePatch: () => {
      call += 1;
      const line = call === 1 ? "+const total = data.total;" : "+const total = data?.total ?? 0;";
      const diff = `--- a/src/routes/reports.js\n+++ b/src/routes/reports.js\n@@ -1 +1 @@\n-const total = data.total;\n${line}`;
      return Promise.resolve({
        diff,
        reason: "Guard the missing summary object",
        files: parseUnifiedDiff(diff),
        model: "test-model",
      });
    },
  };
}

function makeGithub() {
  return {
    openPullRequest: () =>
      Promise.resolve({
        branch: "deploy-doctor/inc_1",
        url: "https://github.com/owner/demo/pull/1",
        number: 1,
      }),
  };
}

const silentLogger = { info: () => undefined, warn: () => undefined, error: () => undefined };

describe("runIncidentPipeline test-run history", () => {
  it("records both attempts when the first test run fails and the second passes", async () => {
    const savedRuns: SaveTestRunInput[] = [];

    const outcome = await runIncidentPipeline("inc_1", {
      store: makeStore(savedRuns),
      sandbox: makeSandbox([
        { passed: false, exitCode: 1, output: "FAIL src/summary.test.js" },
        { passed: true, exitCode: 0, output: "ok 2 tests" },
      ]),
      model: makeModel(),
      github: makeGithub(),
      target,
      timeoutMs: 1000,
      maxPromptFiles: 5,
      dashboardBaseUrl: "http://localhost:3000",
      logger: silentLogger,
    });

    expect(outcome.status).toBe("PR_OPENED");
    expect(savedRuns).toHaveLength(2);
    expect(savedRuns[0]).toMatchObject({
      attempt: 1,
      passed: false,
      exitCode: 1,
      output: "FAIL src/summary.test.js",
    });
    expect(savedRuns[1]).toMatchObject({
      attempt: 2,
      passed: true,
      exitCode: 0,
      output: "ok 2 tests",
    });
    expect(savedRuns[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("records the failing run when the incident stops on a failed test", async () => {
    const savedRuns: SaveTestRunInput[] = [];

    const outcome = await runIncidentPipeline("inc_1", {
      store: makeStore(savedRuns),
      sandbox: makeSandbox([
        { passed: false, exitCode: 1, output: "FAIL first" },
        { passed: false, exitCode: 1, output: "FAIL second" },
      ]),
      model: makeModel(),
      github: makeGithub(),
      target,
      timeoutMs: 1000,
      maxPromptFiles: 5,
      dashboardBaseUrl: "http://localhost:3000",
      logger: silentLogger,
    });

    expect(outcome.status).toBe("FAILED");
    expect(savedRuns).toHaveLength(2);
    expect(savedRuns.every((run) => !run.passed && run.exitCode === 1)).toBe(true);
  });
});
