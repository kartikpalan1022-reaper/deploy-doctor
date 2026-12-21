import type { IncidentRecord, IncidentStore } from "../db/incidentStore.js";
import { buildPullRequestBody, type PullRequestResult } from "../github/pr.js";
import { checkPatchScope, describeScopeViolations } from "../llm/allowlist.js";
import { diffFilePaths, type DiffFile } from "../llm/diff.js";
import type { PatchProposal, PatchRequest } from "../llm/gemini.js";
import { planPatchRetry } from "../llm/patchLoop.js";
import type { ReproTarget, Sandbox } from "../sandbox/types.js";

/**
 * The pipeline: reproduce -> patch -> prove -> open PR.
 *
 * Every stage writes to the incident table before it can fail, so a stuck
 * incident always shows where it stopped. Failures never fall through to the PR
 * step: a patch that cannot be reproduced, does not apply, or breaks the tests is
 * recorded and dropped.
 */
export interface PatchModel {
  proposePatch(request: PatchRequest): Promise<PatchProposal>;
}

export interface PullRequestOpener {
  openPullRequest(request: {
    incidentId: string;
    title: string;
    body: string;
    files: Array<{ path: string; content: string }>;
  }): Promise<PullRequestResult>;
}

export interface PipelineDeps {
  store: IncidentStore;
  sandbox: Sandbox;
  model: PatchModel;
  github: PullRequestOpener;
  target: ReproTarget;
  timeoutMs: number;
  maxPromptFiles: number;
  dashboardBaseUrl: string;
  logger?: {
    info: (message: string) => void;
    warn: (message: string) => void;
    error: (message: string) => void;
  };
}

export type PipelineOutcome =
  | { status: "PR_OPENED"; prUrl: string; branch: string }
  | { status: "REJECTED"; reason: string }
  | { status: "FAILED"; reason: string };

export async function runIncidentPipeline(
  incidentId: string,
  deps: PipelineDeps,
): Promise<PipelineOutcome> {
  const logger = deps.logger ?? console;
  const incident = await deps.store.get(incidentId);
  if (!incident) {
    return { status: "FAILED", reason: `Incident ${incidentId} not found` };
  }
  if (incident.status === "PR_OPENED") {
    return {
      status: "PR_OPENED",
      prUrl: incident.prUrl ?? "",
      branch: incident.branch ?? "",
    };
  }

  let workspaceDir: string | undefined;

  try {
    await deps.store.setStatus(incident.id, "REPRODUCING", "Cloning and booting target repo");

    const repro = await deps.sandbox.reproduce({
      target: {
        ...deps.target,
        // Reproduce the endpoint that failed in production, query string included
        // (for example /api/reports/summary?month=2026-11).
        endpoint: incident.endpoint ?? deps.target.endpoint,
        httpMethod: incident.httpMethod ?? deps.target.httpMethod,
      },
      productionStackTrace: incident.stackTrace,
      timeoutMs: deps.timeoutMs,
    });
    workspaceDir = repro.workspaceDir;

    await deps.store.saveRepro(incident.id, {
      trace: repro.trace,
      files: repro.files,
      log: repro.log,
    });

    if (!repro.reproduced) {
      return await fail(
        deps,
        incident,
        `Could not reproduce: target did not return a 5xx or throw (status ${repro.statusCode ?? "none"})`,
      );
    }

    const allowedFiles = repro.files;
    if (allowedFiles.length === 0) {
      return await fail(
        deps,
        incident,
        "Reproduced, but the captured trace names no repository files",
      );
    }

    const promptFiles = await readPromptFiles(
      deps.sandbox,
      workspaceDir,
      allowedFiles.slice(0, deps.maxPromptFiles),
      logger,
    );
    if (promptFiles.length === 0) {
      return await fail(deps, incident, "Could not read any file named in the trace");
    }

    const baseRequest: PatchRequest = {
      errorName: incident.errorName,
      errorMessage: incident.errorMessage,
      stackTrace: incident.stackTrace,
      endpoint: incident.endpoint ?? undefined,
      reproducedTrace: repro.trace,
      files: promptFiles,
      allowedFiles,
    };

    let proposal: PatchProposal | undefined;
    let feedback: string | undefined;

    for (let attempt = 1; ; attempt += 1) {
      await deps.store.setStatus(
        incident.id,
        "PATCHING",
        attempt === 1
          ? "Asking Gemini for a patch"
          : `Patch attempt ${attempt}: sending the failing test output`,
      );

      const candidate = await deps.model.proposePatch({
        ...baseRequest,
        failureFeedback: feedback,
      });

      const scope = checkPatchScope(diffFilePaths(candidate.files), allowedFiles);

      await deps.store.savePatch(incident.id, {
        diff: candidate.diff,
        reason: candidate.reason,
      });

      if (!scope.ok) {
        const reason = `Patch rejected by scope check: ${describeScopeViolations(scope)}`;
        await deps.store.markRejected(incident.id, reason);
        return { status: "REJECTED", reason };
      }

      const applied = await deps.sandbox.applyPatch(workspaceDir, candidate.diff);
      if (!applied.applied) {
        return await fail(deps, incident, `Patch does not apply: ${applied.output}`);
      }

      const testStartedAt = Date.now();
      const tests = await deps.sandbox.runTests(workspaceDir, deps.target);
      await deps.store.saveTestRun(incident.id, {
        attempt,
        passed: tests.passed,
        exitCode: tests.exitCode,
        durationMs: Date.now() - testStartedAt,
        output: tests.output,
      });
      if (tests.passed) {
        proposal = candidate;
        break;
      }

      const retry = planPatchRetry({
        attempt,
        failure: "tests",
        testOutput: tests.output,
      });

      if (!retry.retry) {
        return await fail(
          deps,
          incident,
          `Tests failed after the patch (exit ${tests.exitCode}, ${retry.reason}): ${tests.output.slice(-1500)}`,
        );
      }

      logger.warn(`incident ${incident.id}: ${retry.reason}; trying one more patch`);
      feedback = retry.feedback;
      // The next diff must apply to the original files, not on top of a patch
      // that broke the suite.
      await deps.sandbox.resetWorkspace(workspaceDir);
    }

    if (!proposal) {
      return await fail(deps, incident, "No patched proposal was accepted");
    }

    await deps.store.setStatus(incident.id, "OPENING_PR", "Opening pull request");

    const prFiles = await readChangedFiles(
      deps.sandbox,
      workspaceDir,
      proposal.files,
    );
    if (prFiles.length === 0) {
      return await fail(deps, incident, "Patched files could not be read back");
    }

    const pr = await deps.github.openPullRequest({
      incidentId: incident.id,
      title: `fix: ${incident.errorName} in ${incident.service}`,
      body: buildPullRequestBody({
        reason: proposal.reason || `Fix ${incident.errorName}`,
        diff: proposal.diff,
        fingerprint: incident.fingerprint,
        errorName: incident.errorName,
        errorMessage: incident.errorMessage,
        endpoint: incident.endpoint,
        dashboardUrl: `${deps.dashboardBaseUrl}/dashboard`,
      }),
      files: prFiles,
    });

    await deps.store.savePullRequest(incident.id, {
      branch: pr.branch,
      url: pr.url,
      number: pr.number,
    });

    logger.info(`incident ${incident.id}: PR ${pr.url}`);

    // Deliberately no merge call. Merging is a human decision.
    return { status: "PR_OPENED", prUrl: pr.url, branch: pr.branch };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`incident ${incidentId} failed: ${message}`);
    await deps.store.markFailed(incidentId, message);
    return { status: "FAILED", reason: message };
  } finally {
    if (workspaceDir) {
      await deps.sandbox.dispose(workspaceDir).catch((error: unknown) => {
        logger.warn(`could not clean up ${workspaceDir}: ${String(error)}`);
      });
    }
  }
}

async function fail(
  deps: PipelineDeps,
  incident: IncidentRecord,
  reason: string,
): Promise<PipelineOutcome> {
  await deps.store.markFailed(incident.id, reason);
  return { status: "FAILED", reason };
}

async function readPromptFiles(
  sandbox: Sandbox,
  workspaceDir: string,
  paths: string[],
  logger: NonNullable<PipelineDeps["logger"]>,
): Promise<Array<{ path: string; content: string }>> {
  const files: Array<{ path: string; content: string }> = [];

  for (const path of paths) {
    try {
      const content = await sandbox.readFile(workspaceDir, path, 20_000);
      if (content.trim().length === 0) continue;
      files.push({ path, content });
    } catch (error) {
      logger.warn(`skipping ${path}: ${(error as Error).message}`);
    }
  }

  return files;
}

async function readChangedFiles(
  sandbox: Sandbox,
  workspaceDir: string,
  diffFiles: DiffFile[],
): Promise<Array<{ path: string; content: string }>> {
  const files: Array<{ path: string; content: string }> = [];

  for (const file of diffFiles) {
    if (file.isDeleted) continue;
    const content = await sandbox.readFile(workspaceDir, file.path, 200_000);
    files.push({ path: file.path, content });
  }

  return files;
}
