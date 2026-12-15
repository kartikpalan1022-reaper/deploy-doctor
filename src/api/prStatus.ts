import type { IncidentRecord } from "../db/incidentStore.js";

/**
 * One plain-language answer to "where is the pull request?" for the detail page.
 * The agent never merges, so an open PR always waits for a human.
 */
export type PullRequestState = "opened" | "failed" | "rejected" | "pending";

export interface PullRequestSummary {
  state: PullRequestState;
  label: string;
  detail: string;
  url: string | null;
  branch: string | null;
}

export function summarizePullRequest(
  incident: Pick<
    IncidentRecord,
    "status" | "prUrl" | "prNumber" | "branch" | "failureReason"
  >,
): PullRequestSummary {
  if (incident.status === "PR_OPENED" && incident.prUrl) {
    const number = incident.prNumber ? `PR #${incident.prNumber}` : "The pull request";
    return {
      state: "opened",
      label: `${number} is open and waits for review`,
      detail: "Deploy Doctor never merges. A human reviewer must approve and merge it.",
      url: incident.prUrl,
      branch: incident.branch,
    };
  }

  if (incident.status === "FAILED") {
    return {
      state: "failed",
      label: "No pull request was opened",
      detail:
        incident.failureReason ??
        "The pipeline failed before it reached the pull request step.",
      url: null,
      branch: incident.branch,
    };
  }

  if (incident.status === "REJECTED") {
    return {
      state: "rejected",
      label: "The patch was rejected",
      detail:
        incident.failureReason ??
        "The patch did not pass the scope check, so it was not sent to GitHub.",
      url: null,
      branch: incident.branch,
    };
  }

  return {
    state: "pending",
    label: "No pull request yet",
    detail: `The incident is ${incident.status.toLowerCase()}. The agent has not reached the pull request step.`,
    url: null,
    branch: incident.branch,
  };
}
