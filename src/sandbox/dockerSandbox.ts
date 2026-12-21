import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { repoFilesFromStack } from "../intake/stack.js";
import type {
  ApplyPatchResult,
  ReproRequest,
  ReproResult,
  Sandbox,
  TestRunResult,
} from "./types.js";

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 10 * 1024 * 1024;

export class SandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxError";
  }
}

export interface DockerSandboxOptions {
  image: string;
  workRoot: string;
  maxLogLines: number;
  logger?: Pick<Console, "warn">;
}

/**
 * Boots a target repo in a throwaway container, drives the failing endpoint with
 * Playwright, and returns the trace.
 *
 * Isolation properties:
 *  - fresh clone per incident, deleted on dispose (or on failure)
 *  - no credentials passed into the container: only PORT and NODE_ENV are set
 *  - container is started with --rm and only publishes a loopback port
 *  - every read is checked to stay inside the workspace (path traversal guard)
 */
export class DockerSandbox implements Sandbox {
  private readonly logger: Pick<Console, "warn">;

  constructor(private readonly options: DockerSandboxOptions) {
    this.logger = options.logger ?? console;
  }

  async reproduce(request: ReproRequest): Promise<ReproResult> {
    await mkdir(this.options.workRoot, { recursive: true });
    const workspaceDir = await mkdtemp(join(this.options.workRoot, "incident-"));
    const containerName = `dd-${basename(workspaceDir)}`;
    const log = createLog(this.options.maxLogLines);
    const { target } = request;
    let hostPort: number | undefined;

    try {
      log.add(`$ git clone ${target.repoUrl} (${target.branch})`);
      const clone = await execFileAsync(
        "git",
        ["clone", "--depth", "1", "--branch", target.branch, target.repoUrl, workspaceDir],
        { timeout: 120_000 },
      );
      log.add(tail(clone.stderr, 2000));

      hostPort = await findFreePort();
      log.add(`$ docker run ${containerName} (127.0.0.1:${hostPort} -> ${target.port})`);
      await docker([
        "run",
        "-d",
        "--rm",
        "--name",
        containerName,
        "-p",
        `127.0.0.1:${hostPort}:${target.port}`,
        "-v",
        `${workspaceDir}:/app`,
        "-w",
        "/app",
        "-e",
        "NODE_ENV=development",
        "-e",
        `PORT=${target.port}`,
        this.options.image,
        "sh",
        "-lc",
        `${target.installCommand} && exec ${target.startCommand}`,
      ]);

      const baseUrl = `http://127.0.0.1:${hostPort}`;
      await waitForHealthy(`${baseUrl}${target.healthPath}`, request.timeoutMs);

      const capture = await captureTrace(baseUrl, target);
      const trace =
        capture.trace ||
        (await containerLogs(containerName, log)) ||
        request.productionStackTrace;

      return {
        reproduced: (capture.statusCode ?? 0) >= 500 || capture.errorCount > 0,
        trace,
        files: repoFilesFromStack(trace).filter((path) =>
          /\.(?:[cm]?[jt]sx?|py|rb|go|java|php)$/.test(path),
        ),
        workspaceDir,
        log: log.text(),
        statusCode: capture.statusCode,
      };
    } catch (error) {
      log.add(`sandbox error: ${(error as Error).message}`);
      // No workspace is returned, so clean up here instead of leaking a clone.
      await rm(workspaceDir, { recursive: true, force: true });
      throw new SandboxError(
        `Could not reproduce in the sandbox: ${(error as Error).message}\n${log.text()}`,
      );
    } finally {
      await docker(["rm", "-f", containerName]).catch(() => undefined);
    }
  }

  async readFile(
    workspaceDir: string,
    path: string,
    maxBytes = 40_000,
  ): Promise<string> {
    const content = await readFile(this.safeJoin(workspaceDir, path), "utf8");
    return content.length > maxBytes ? content.slice(0, maxBytes) : content;
  }

  async applyPatch(
    workspaceDir: string,
    diff: string,
  ): Promise<ApplyPatchResult> {
    const patchPath = join(workspaceDir, "..", `${basename(workspaceDir)}.diff`);
    await writeFile(patchPath, diff, "utf8");

    try {
      // --check first: never leave a half-applied worktree behind.
      await execFileAsync(
        "git",
        ["apply", "--check", "--whitespace=nowarn", patchPath],
        { cwd: workspaceDir },
      );
      await execFileAsync("git", ["apply", "--whitespace=nowarn", patchPath], {
        cwd: workspaceDir,
      });
      return { applied: true, output: "patch applied" };
    } catch (error) {
      const failure = error as { stderr?: string; message?: string };
      return {
        applied: false,
        output: (failure.stderr ?? failure.message ?? "git apply failed").trim(),
      };
    } finally {
      await rm(patchPath, { force: true });
    }
  }

  async resetWorkspace(workspaceDir: string): Promise<void> {
    await execFileAsync("git", ["checkout", "--", "."], { cwd: workspaceDir });
    await execFileAsync("git", ["clean", "-fd"], { cwd: workspaceDir });
  }

  async runTests(
    workspaceDir: string,
    target: ReproRequest["target"],
  ): Promise<TestRunResult> {
    try {
      const { stdout, stderr } = await docker(
        [
          "run",
          "--rm",
          "--network",
          "none",
          "-v",
          `${workspaceDir}:/app`,
          "-w",
          "/app",
          "-e",
          "CI=true",
          this.options.image,
          "sh",
          "-lc",
          target.testCommand,
        ],
        300_000,
      );
      return { passed: true, exitCode: 0, output: tail(`${stdout}${stderr}`, 20_000) };
    } catch (error) {
      const failure = error as {
        code?: number;
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      return {
        passed: false,
        exitCode: typeof failure.code === "number" ? failure.code : 1,
        output: tail(
          `${failure.stdout ?? ""}${failure.stderr ?? failure.message ?? ""}`,
          20_000,
        ),
      };
    }
  }

  async dispose(workspaceDir: string): Promise<void> {
    const resolved = resolve(workspaceDir);
    const root = resolve(this.options.workRoot);
    if (!resolved.startsWith(`${root}${sep}`)) {
      this.logger.warn(`refusing to delete ${resolved}: outside sandbox root`);
      return;
    }
    await rm(resolved, { recursive: true, force: true });
  }

  private safeJoin(root: string, path: string): string {
    const absolute = resolve(root, path);
    if (!absolute.startsWith(`${resolve(root)}${sep}`)) {
      throw new Error(`refusing to read ${path}: outside workspace`);
    }
    return absolute;
  }
}

interface Capture {
  trace: string;
  statusCode?: number;
  errorCount: number;
}

async function captureTrace(
  baseUrl: string,
  target: ReproRequest["target"],
): Promise<Capture> {
  const browser = await chromium.launch({ headless: true });

  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    let errorCount = 0;

    page.on("pageerror", (error) => {
      errorCount += 1;
      errors.push(error.stack ?? `${error.name}: ${error.message}`);
    });

    const url = `${baseUrl}${target.endpoint}`;
    let statusCode: number | undefined;

    try {
      const response =
        target.httpMethod === "GET"
          ? await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 })
          : await page.request.fetch(url, {
              method: target.httpMethod,
              timeout: 30_000,
            });

      statusCode = response?.status();
      if (statusCode && statusCode >= 400) {
        const body = await response?.text().catch(() => "");
        const stack = stackFromResponseBody(body ?? "");
        if (stack) errors.push(stack.slice(0, 4000));
      }
    } catch (error) {
      errors.push((error as Error).stack ?? (error as Error).message);
    }

    return { trace: errors.join("\n\n"), statusCode, errorCount };
  } finally {
    await browser.close();
  }
}

/**
 * A JSON error body carries its stack as an escaped string ("...\n    at ..."),
 * which the stack parser cannot read as lines. Decode it and keep the raw body
 * as the fallback.
 */
function stackFromResponseBody(body: string): string {
  if (!body.trim()) return "";

  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === "object" && "stack" in parsed) {
      const record = parsed as { stack?: unknown; error?: unknown; message?: unknown };
      if (typeof record.stack === "string" && record.stack.trim().length > 0) {
        const header =
          typeof record.error === "string"
            ? record.error
            : typeof record.message === "string"
              ? record.message
              : "";
        return header && !record.stack.startsWith(header)
          ? `${header}\n${record.stack}`
          : record.stack;
      }
    }
  } catch {
    // Not JSON: use the body as it is.
  }

  return body;
}

/**
 * Container logs are the last resort when the browser saw nothing: the app may
 * print the stack to stdout before the connection closes.
 */
async function containerLogs(
  containerName: string,
  log: BoundedLog,
): Promise<string> {
  try {
    const { stdout } = await docker(["logs", "--tail", "200", containerName]);
    log.add(tail(stdout, 4000));
    const match =
      /(?:TypeError|RangeError|ReferenceError|SyntaxError|Error)[\s\S]{0,4000}/.exec(
        stdout,
      );
    return match?.[0] ?? "";
  } catch {
    return "";
  }
}

async function waitForHealthy(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + Math.min(timeoutMs, 120_000);
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.status < 500) return;
    } catch {
      // Not up yet.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1500));
  }
  throw new SandboxError(`App did not become healthy at ${url}`);
}

async function docker(
  args: string[],
  timeout = 120_000,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync("docker", args, { timeout, maxBuffer: MAX_BUFFER });
}

interface BoundedLog {
  add: (line: string | undefined) => void;
  text: () => string;
}

function createLog(maxLines: number): BoundedLog {
  const lines: string[] = [];
  return {
    add(line) {
      if (!line?.trim()) return;
      lines.push(line.trim());
      while (lines.length > maxLines) lines.shift();
    },
    text() {
      return lines.join("\n");
    },
  };
}

function tail(value: string, max: number): string {
  return value.length <= max ? value : `...${value.slice(-max)}`;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new SandboxError("Could not allocate a local port"));
        return;
      }
      const { port } = address;
      server.close(() => resolvePort(port));
    });
  });
}
