import { describe, expect, it } from "vitest";
import {
  normalizeFramePath,
  parseStackFrames,
  repoFilesFromStack,
} from "../src/intake/stack.js";

describe("parseStackFrames", () => {
  it("parses node frames with and without a function name", () => {
    const frames = parseStackFrames(
      [
        "TypeError: boom",
        "    at getSummary (/app/src/routes/reports.js:24:23)",
        "    at /app/src/server.js:41:5",
        "    at async boot (file:///usr/src/app/src/boot.js:8:3)",
      ].join("\n"),
    );

    expect(frames).toEqual([
      {
        file: "src/routes/reports.js",
        line: 24,
        column: 23,
        functionName: "getSummary",
        internal: false,
      },
      {
        file: "src/server.js",
        line: 41,
        column: 5,
        functionName: undefined,
        internal: false,
      },
      {
        file: "src/boot.js",
        line: 8,
        column: 3,
        functionName: "async boot",
        internal: false,
      },
    ]);
  });

  it("marks node internals and dependencies", () => {
    const frames = parseStackFrames(
      [
        "Error: nope",
        "    at Module._compile (node:internal/modules/cjs/loader:1364:14)",
        "    at Layer.handle (/app/node_modules/express/lib/layer.js:95:5)",
      ].join("\n"),
    );

    expect(frames.every((frame) => frame.internal)).toBe(true);
  });

  it("ignores lines that are not frames", () => {
    expect(parseStackFrames("Error: nope\n  something else\n")).toEqual([]);
  });
});

describe("normalizeFramePath", () => {
  it("strips container roots", () => {
    expect(normalizeFramePath("/app/src/routes/reports.js")).toBe(
      "src/routes/reports.js",
    );
    expect(normalizeFramePath("file:///usr/src/app/src/a.ts")).toBe("src/a.ts");
  });

  it("keeps the src tail for an unknown absolute root", () => {
    expect(normalizeFramePath("/builds/runner/project/src/lib/x.ts")).toBe(
      "src/lib/x.ts",
    );
  });

  it("returns null for non-file paths", () => {
    expect(normalizeFramePath("node:internal/process/task_queues")).toBeNull();
    expect(normalizeFramePath("<anonymous>")).toBeNull();
  });
});

describe("repoFilesFromStack", () => {
  it("returns unique repository files in first-seen order", () => {
    const stack = [
      "TypeError: boom",
      "    at a (/app/src/a.js:1:1)",
      "    at b (/app/src/b.js:2:2)",
      "    at a (/app/src/a.js:5:1)",
      "    at c (/app/node_modules/lib/c.js:3:3)",
    ].join("\n");

    expect(repoFilesFromStack(stack)).toEqual(["src/a.js", "src/b.js"]);
  });
});
