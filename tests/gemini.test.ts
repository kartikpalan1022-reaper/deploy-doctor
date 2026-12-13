import { describe, expect, it, vi } from "vitest";
import { GeminiClient, isRetryableModelStatus } from "../src/llm/gemini.js";

const client = new GeminiClient({
  apiKey: "test-key",
  model: "primary-model",
  fallbackModels: ["fallback-model", "primary-model", " "],
});

const request = {
  errorName: "TypeError",
  errorMessage: "Cannot read properties of undefined (reading 'total')",
  stackTrace: "at getSummary (/app/src/routes/reports.js:10:26)",
  reproducedTrace: "at getSummary (/app/src/routes/reports.js:11:31)",
  files: [{ path: "src/routes/reports.js", content: "module.exports = {};" }],
  allowedFiles: ["src/routes/reports.js"],
};

const validDiff = `diff --git a/src/routes/reports.js b/src/routes/reports.js
--- a/src/routes/reports.js
+++ b/src/routes/reports.js
@@ -1 +1 @@
-module.exports = {};
+module.exports = { fixed: true };
`;

describe("GeminiClient.modelList", () => {
  it("puts the fallback after the primary model and drops duplicates", () => {
    expect(client.modelList()).toEqual(["primary-model", "fallback-model"]);
  });
});

describe("isRetryableModelStatus", () => {
  it("retries only for temporary failures", () => {
    expect(isRetryableModelStatus(503)).toBe(true);
    expect(isRetryableModelStatus(429)).toBe(true);
    expect(isRetryableModelStatus(400)).toBe(false);
    expect(isRetryableModelStatus(401)).toBe(false);
    expect(isRetryableModelStatus(undefined)).toBe(false);
  });
});

describe("GeminiClient.buildPrompt", () => {
  it("includes the failing test output on a retry", () => {
    const prompt = client.buildPrompt({
      ...request,
      failureFeedback: "Expected 200, got 500",
    });

    expect(prompt).toContain("Previous attempt:");
    expect(prompt).toContain("Expected 200, got 500");
  });

  it("has no previous-attempt section on the first try", () => {
    expect(client.buildPrompt(request)).not.toContain("Previous attempt:");
  });
});

describe("GeminiClient.proposePatch", () => {
  it("falls back to the next model when the first one is unavailable", async () => {
    const calls: string[] = [];
    const fetchStub = vi.fn((url: string): Promise<Response> => {
      const model = /models\/([^:]+):/.exec(String(url))?.[1] ?? "";
      calls.push(model);
      if (model === "primary-model") {
        return Promise.resolve(new Response("overloaded", { status: 503 }));
      }
      const body = JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({ reason: "guard the null", patch: validDiff }),
                },
              ],
            },
          },
        ],
      });

      return Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchStub);

    try {
      const proposal = await client.proposePatch(request);

      expect(calls).toEqual(["primary-model", "fallback-model"]);
      expect(proposal.model).toBe("fallback-model");
      expect(proposal.files.map((file) => file.path)).toEqual([
        "src/routes/reports.js",
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not try another model for a bad request", async () => {
    const fetchStub = vi.fn(() => Promise.resolve(new Response("bad key", { status: 401 })));
    vi.stubGlobal("fetch", fetchStub);

    try {
      await expect(client.proposePatch(request)).rejects.toThrow(/401/);
      expect(fetchStub).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
