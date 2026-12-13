/**
 * The sandbox contract.
 *
 * The worker only knows this interface. Today the implementation boots the target
 * repo in a Docker container; a future implementation can use a hosted runner or
 * a microVM without touching the pipeline.
 */
export interface ReproTarget {
  repoUrl: string;
  branch: string;
  endpoint: string;
  httpMethod: string;
  /** Port the app listens on inside the container. */
  port: number;
  healthPath: string;
  /** Shell command that installs dependencies inside the container. */
  installCommand: string;
  /** Shell command that starts the app inside the container. */
  startCommand: string;
  /** Shell command that runs the test suite inside the container. */
  testCommand: string;
}

export interface ReproRequest {
  target: ReproTarget;
  /** Production trace, used as a fallback when the repro produces no stack. */
  productionStackTrace: string;
  timeoutMs: number;
}

export interface ReproResult {
  reproduced: boolean;
  /** Stack trace captured in the sandbox, normalised to repo paths. */
  trace: string;
  /** Repo files named by the captured trace (the patch allowlist). */
  files: string[];
  /** Absolute path of the cloned working copy. */
  workspaceDir: string;
  /** Bounded container + browser output for audit. */
  log: string;
  statusCode?: number;
}

export interface ApplyPatchResult {
  applied: boolean;
  output: string;
}

export interface TestRunResult {
  passed: boolean;
  exitCode: number;
  output: string;
}

export interface Sandbox {
  reproduce(request: ReproRequest): Promise<ReproResult>;
  readFile(workspaceDir: string, path: string, maxBytes?: number): Promise<string>;
  applyPatch(workspaceDir: string, diff: string): Promise<ApplyPatchResult>;
  /**
   * Put the clone back to the base commit: revert tracked edits and remove
   * untracked files. Used between patch attempts.
   */
  resetWorkspace(workspaceDir: string): Promise<void>;
  runTests(workspaceDir: string, target: ReproTarget): Promise<TestRunResult>;
  /** Stop containers and delete the working copy. Called in a `finally`. */
  dispose(workspaceDir: string): Promise<void>;
}
