import { describe, expect, it } from "vitest";
import {
  checkPatchScope,
  describeScopeViolations,
  isBlockedPath,
} from "../src/llm/allowlist.js";

const stackFiles = [
  "src/routes/reports.js",
  "src/services/reports.js",
];

describe("checkPatchScope", () => {
  it("accepts a patch that touches only files named in the trace", () => {
    const result = checkPatchScope(
      ["src/routes/reports.js", "src/services/reports.js"],
      stackFiles,
    );

    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.touched).toEqual(stackFiles);
  });

  it("rejects a patch that adds an unrelated file", () => {
    const result = checkPatchScope(
      ["src/routes/reports.js", "src/db/client.js"],
      stackFiles,
    );

    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      { path: "src/db/client.js", reason: "not-in-stack-trace" },
    ]);
    expect(describeScopeViolations(result)).toContain(
      "src/db/client.js (not-in-stack-trace)",
    );
  });

  it("rejects everything when the trace names no files", () => {
    const result = checkPatchScope(["src/routes/reports.js"], []);

    expect(result.ok).toBe(false);
    expect(result.violations[0]?.reason).toBe("not-in-stack-trace");
  });

  it("rejects an empty patch", () => {
    const result = checkPatchScope([], stackFiles);

    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([]);
  });

  it("rejects CI config even when a stack frame names it", () => {
    const result = checkPatchScope(
      [".github/workflows/deploy.yml"],
      [".github/workflows/deploy.yml"],
    );

    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      { path: ".github/workflows/deploy.yml", reason: "blocked-path" },
    ]);
  });

  it("rejects lockfiles, env files and Dockerfiles", () => {
    for (const path of [
      "pnpm-lock.yaml",
      "package-lock.json",
      ".env.production",
      "Dockerfile",
      "docker-compose.yml",
    ]) {
      expect(isBlockedPath(path)).toBe(true);
      expect(checkPatchScope([path], [path]).ok).toBe(false);
    }
  });

  it("rejects paths that escape the repository", () => {
    const result = checkPatchScope(
      ["../outside/secrets.ts", "src/routes/../../tmp/leak.ts"],
      stackFiles,
    );

    expect(result.ok).toBe(false);
    expect(result.violations.every((v) => v.reason === "path-outside-repo")).toBe(
      true,
    );
  });

  it("normalises ./ prefixes and drive letters before comparing", () => {
    const result = checkPatchScope(
      ["./src/routes/reports.js"],
      ["src/routes/reports.js"],
    );

    expect(result.ok).toBe(true);
    expect(result.touched).toEqual(["src/routes/reports.js"]);
  });

  it("does not let a similar path through", () => {
    const result = checkPatchScope(
      ["src/routes/reports-v2.js"],
      ["src/routes/reports.js"],
    );

    expect(result.ok).toBe(false);
  });
});
