import type { Config } from "../config.js";
import { GithubClient } from "./pr.js";

export { GithubClient, BRANCH_PREFIX, buildPullRequestBody } from "./pr.js";
export type { PullRequestFile, PullRequestResult } from "./pr.js";

export function createGithubClient(config: Config): GithubClient {
  if (!config.githubToken) {
    throw new Error("GITHUB_TOKEN is not set: the PR step cannot run");
  }
  const [owner, repo] = config.githubTargetRepo.split("/");
  if (!owner || !repo) {
    throw new Error(`GITHUB_TARGET_REPO must be owner/repo, got "${config.githubTargetRepo}"`);
  }
  return new GithubClient({
    token: config.githubToken,
    owner,
    repo,
    baseBranch: config.githubBaseBranch,
  });
}
