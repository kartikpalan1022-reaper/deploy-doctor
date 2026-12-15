import { describe, expect, it } from "vitest";
import { summarizePullRequest } from "../src/api/prStatus.js";

describe("summarizePullRequest", () => {
  it("links an open PR and says a human must merge it", () => {
    const summary = summarizePullRequest({
      status: "PR_OPENED",
      prUrl: "https://github.com/owner/repo/pull/12",
      prNumber: 12,
      branch: "deploy-doctor/incident-1",
      failureReason: null,
    });

    expect(summary.state).toBe("opened");
    expect(summary.label).toContain("PR #12");
    expect(summary.detail).toContain("never merges");
    expect(summary.url).toBe("https://github.com/owner/repo/pull/12");
    expect(summary.branch).toBe("deploy-doctor/incident-1");
  });

  it("shows the failure reason when the pipeline stopped", () => {
    const summary = summarizePullRequest({
      status: "FAILED",
      prUrl: null,
      prNumber: null,
      branch: null,
      failureReason: "Tests failed after the patch",
    });

    expect(summary.state).toBe("failed");
    expect(summary.detail).toBe("Tests failed after the patch");
    expect(summary.url).toBeNull();
  });

  it("marks a scope rejection as rejected", () => {
    const summary = summarizePullRequest({
      status: "REJECTED",
      prUrl: null,
      prNumber: null,
      branch: null,
      failureReason: "Patch rejected by scope check",
    });

    expect(summary.state).toBe("rejected");
    expect(summary.detail).toBe("Patch rejected by scope check");
  });

  it("reports a pending PR while the agent is still working", () => {
    const summary = summarizePullRequest({
      status: "PATCHING",
      prUrl: null,
      prNumber: null,
      branch: null,
      failureReason: null,
    });

    expect(summary.state).toBe("pending");
    expect(summary.label).toBe("No pull request yet");
    expect(summary.detail).toContain("patching");
  });
});
