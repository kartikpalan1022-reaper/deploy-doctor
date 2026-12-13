import { describe, expect, it } from "vitest";
import {
  buildTestFeedback,
  MAX_FEEDBACK_CHARS,
  MAX_PATCH_ATTEMPTS,
  planPatchRetry,
} from "../src/llm/patchLoop.js";

describe("planPatchRetry", () => {
  it("retries once when the tests failed after the patch", () => {
    const decision = planPatchRetry({
      attempt: 1,
      failure: "tests",
      testOutput: "FAIL src/summary.test.js\nExpected 200, got 500",
    });

    expect(decision.retry).toBe(true);
    expect(decision.feedback).toContain("Expected 200, got 500");
    expect(MAX_PATCH_ATTEMPTS).toBe(2);
  });

  it("stops when the attempts are used up", () => {
    const decision = planPatchRetry({
      attempt: 2,
      failure: "tests",
      testOutput: "still failing",
    });

    expect(decision.retry).toBe(false);
    expect(decision.reason).toMatch(/no attempts left/);
  });

  it("does not retry a scope violation or a patch that did not apply", () => {
    for (const failure of ["scope", "apply", "model"] as const) {
      const decision = planPatchRetry({
        attempt: 1,
        failure,
        testOutput: "irrelevant",
      });

      expect(decision.retry).toBe(false);
      expect(decision.reason).toContain(failure);
      expect(decision.feedback).toBeUndefined();
    }
  });

  it("does not retry when the test run printed nothing", () => {
    const decision = planPatchRetry({
      attempt: 1,
      failure: "tests",
      testOutput: "   \n",
    });

    expect(decision.retry).toBe(false);
    expect(decision.reason).toMatch(/no output/);
  });
});

describe("buildTestFeedback", () => {
  it("keeps the tail of a long failure output", () => {
    const output = `HEAD-MARKER\n${"x".repeat(MAX_FEEDBACK_CHARS)}LAST-LINE`;
    const feedback = buildTestFeedback(output);

    expect(feedback).toContain("LAST-LINE");
    expect(feedback).not.toContain("HEAD-MARKER");
    expect(feedback.length).toBeLessThan(MAX_FEEDBACK_CHARS + 500);
  });

  it("returns an empty string for empty output", () => {
    expect(buildTestFeedback("\n\n")).toBe("");
  });
});
