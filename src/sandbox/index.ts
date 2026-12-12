import type { Config } from "../config.js";
import { DockerSandbox } from "./dockerSandbox.js";
import type { ReproTarget, Sandbox } from "./types.js";

export type { Sandbox, ReproTarget, ReproResult } from "./types.js";
export { DockerSandbox, SandboxError } from "./dockerSandbox.js";

/** Factory so the pipeline never imports a concrete runner. */
export function createSandbox(config: Config): Sandbox {
  return new DockerSandbox({
    image: config.sandboxImage,
    workRoot: config.sandboxWorkRoot,
    maxLogLines: config.sandboxMaxLogLines,
  });
}

/**
 * Demo target for Day 1. The sandbox takes a target, not a hard-coded repo, so
 * Day 2 can resolve a target from the incident's service name instead.
 */
export function demoTarget(config: Config): ReproTarget {
  return {
    repoUrl: config.demoTarget.repoUrl,
    branch: config.demoTarget.branch,
    endpoint: config.demoTarget.endpoint,
    httpMethod: "GET",
    port: config.demoTarget.port,
    healthPath: config.demoTarget.healthPath,
    installCommand: "npm ci --no-audit --no-fund || npm install --no-audit --no-fund",
    startCommand: "npm start",
    testCommand: "npm test",
  };
}
