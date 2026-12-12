import { Octokit } from "@octokit/rest";

/**
 * Pull request step.
 *
 * Hard rules enforced here, not in configuration:
 *   1. The branch is always deploy-doctor/<incident-id>. Never the base branch.
 *   2. Only the files the patch touched are sent.
 *   3. This class has no code path that merges. Merging stays with the human.
 */
export const BRANCH_PREFIX = "deploy-doctor/";

export interface PullRequestFile {
  path: string;
  content: string;
}

export interface PullRequestRequest {
  incidentId: string;
  title: string;
  body: string;
  files: PullRequestFile[];
}

export interface PullRequestResult {
  branch: string;
  url: string;
  number: number;
}

export class GitHubSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitHubSafetyError";
  }
}

export interface GithubClientOptions {
  token: string;
  owner: string;
  repo: string;
  baseBranch: string;
}

export class GithubClient {
  private readonly octokit: Octokit;

  constructor(private readonly options: GithubClientOptions) {
    this.octokit = new Octokit({ auth: options.token });
  }

  static branchName(incidentId: string): string {
    const safeId = incidentId.replace(/[^A-Za-z0-9-_]/g, "").slice(0, 40);
    if (!safeId) throw new GitHubSafetyError("Incident id has no safe characters");
    return `${BRANCH_PREFIX}${safeId}`;
  }

  async openPullRequest(
    request: PullRequestRequest,
  ): Promise<PullRequestResult> {
    const branch = GithubClient.branchName(request.incidentId);
    this.assertSafeBranch(branch);

    if (request.files.length === 0) {
      throw new GitHubSafetyError("Refusing to open a PR with no file changes");
    }
    if (request.files.length > 10) {
      throw new GitHubSafetyError(
        `Refusing to open a PR touching ${request.files.length} files: the scope is too wide`,
      );
    }

    const { owner, repo, baseBranch } = this.options;

    const baseRef = await this.octokit.git.getRef({
      owner,
      repo,
      ref: `heads/${baseBranch}`,
    });
    const baseSha = baseRef.data.object.sha;

    const blobs = await Promise.all(
      request.files.map(async (file) => {
        const blob = await this.octokit.git.createBlob({
          owner,
          repo,
          content: Buffer.from(file.content, "utf8").toString("base64"),
          encoding: "base64",
        });
        return { path: file.path, sha: blob.data.sha };
      }),
    );

    const tree = await this.octokit.git.createTree({
      owner,
      repo,
      base_tree: baseSha,
      tree: blobs.map((blob) => ({
        path: blob.path,
        mode: "100644" as const,
        type: "blob" as const,
        sha: blob.sha,
      })),
    });

    const commit = await this.octokit.git.createCommit({
      owner,
      repo,
      message: `${request.title}\n\nOpened by Deploy Doctor. A human must review and merge.`,
      tree: tree.data.sha,
      parents: [baseSha],
    });

    await this.createBranchIfMissing(branch, commit.data.sha);

    const pr = await this.octokit.pulls.create({
      owner,
      repo,
      title: request.title,
      head: branch,
      base: baseBranch,
      body: request.body,
      draft: false,
    });

    return {
      branch,
      url: pr.data.html_url,
      number: pr.data.number,
    };
  }

  private async createBranchIfMissing(
    branch: string,
    sha: string,
  ): Promise<void> {
    try {
      await this.octokit.git.createRef({
        owner: this.options.owner,
        repo: this.options.repo,
        ref: `refs/heads/${branch}`,
        sha,
      });
    } catch (error) {
      if (isReferenceAlreadyExists(error)) {
        // A retry for the same incident: move the existing branch to the new
        // commit without force, so an open PR updates instead of breaking.
        await this.octokit.git.updateRef({
          owner: this.options.owner,
          repo: this.options.repo,
          ref: `heads/${branch}`,
          sha,
        });
        return;
      }
      throw error;
    }
  }

  private assertSafeBranch(branch: string): void {
    // The prefix check is the whole guard: a branch under deploy-doctor/ can
    // never equal main, master or the configured base branch.
    if (!branch.startsWith(BRANCH_PREFIX) || branch === this.options.baseBranch) {
      throw new GitHubSafetyError(
        `Refusing to push to "${branch}": only ${BRANCH_PREFIX}<incident-id> is allowed`,
      );
    }
  }
}

export function buildPullRequestBody(input: {
  reason: string;
  diff: string;
  fingerprint: string;
  errorName: string;
  errorMessage: string;
  endpoint?: string | null;
  dashboardUrl?: string;
}): string {
  const summary = [
    "## Deploy Doctor",
    "",
    "This PR was opened by an automated agent. **A human must review and merge it.**",
    "Deploy Doctor never merges and never pushes to the base branch.",
    "",
    "### Why",
    input.reason,
    "",
    "### Incident",
    `- Error: \`${input.errorName}: ${input.errorMessage}\``,
    input.endpoint ? `- Endpoint: \`${input.endpoint}\`` : "",
    `- Fingerprint: \`${input.fingerprint}\``,
    input.dashboardUrl ? `- Dashboard: ${input.dashboardUrl}` : "",
    "",
    "### Patch",
    "```diff",
    input.diff.trim(),
    "```",
    "",
  ].filter(Boolean);

  return summary.join("\n");
}

function isReferenceAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status?: number }).status === 422
  );
}
