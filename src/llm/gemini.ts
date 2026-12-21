import type { DiffFile } from "./diff.js";
import { extractDiffBlock, normalizeHunkHeaders, parseUnifiedDiff } from "./diff.js";
import {
  assertPromptIsClean,
  collectSecretValues,
  redactSecrets,
} from "./redact.js";

/**
 * Gemini client for the patch step.
 *
 * The model gets: the error, the reproduction trace, and the contents of the
 * files named in the trace. It gets nothing else - no .env values, no
 * credentials, no repository access. Its answer must be a unified diff plus a
 * one-paragraph reason; anything else is a failed step, not a partial success.
 *
 * A retry for a test failure adds the test output to the prompt. The prompt is
 * still redacted and still checked before it is sent.
 */
export interface PatchFileInput {
  path: string;
  content: string;
}

export interface PatchRequest {
  errorName: string;
  errorMessage: string;
  stackTrace: string;
  endpoint?: string;
  /** Trace captured in the sandbox. Preferred evidence when it exists. */
  reproducedTrace?: string;
  /**
   * Test output from a previous patch that applied but broke the suite.
   * Set by the retry step only.
   */
  failureFeedback?: string;
  files: PatchFileInput[];
  allowedFiles: string[];
}

export interface PatchProposal {
  diff: string;
  reason: string;
  files: DiffFile[];
  model: string;
}

export class GeminiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "GeminiError";
  }
}

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    reason: { type: "string" },
    patch: { type: "string" },
  },
  required: ["reason", "patch"],
} as const;

export interface GeminiClientOptions {
  apiKey: string;
  model: string;
  /** Tried in order when the primary model is rate limited or unavailable. */
  fallbackModels?: string[];
}

export class GeminiClient {
  constructor(private readonly options: GeminiClientOptions) {}

  /** Primary model first, then each fallback, without duplicates. */
  modelList(): string[] {
    return [...new Set([this.options.model, ...(this.options.fallbackModels ?? [])])]
      .map((model) => model.trim())
      .filter((model) => model.length > 0);
  }

  buildPrompt(request: PatchRequest): string {
    const fileBlocks = request.files
      .map((file) => `### FILE: ${file.path}\n\`\`\`\n${file.content}\n\`\`\``)
      .join("\n\n");

    const prompt = [
      "You are Deploy Doctor, a senior engineer fixing one production bug.",
      "Return ONLY JSON with two string fields:",
      '  "reason": two short sentences on the root cause and the fix.',
      '  "patch": a unified diff (git format) that applies to the files shown.',
      "Rules:",
      `- Edit only these files: ${request.allowedFiles.join(", ")}`,
      "- Keep the patch minimal. Do not refactor, rename, or reformat.",
      "- Do not touch tests, CI config, lockfiles, Dockerfiles or .env files.",
      "- The diff must start with 'diff --git a/<path> b/<path>' and include valid hunk headers.",
      "- Do not wrap the patch in markdown fences.",
      "",
      `Error: ${request.errorName}: ${request.errorMessage}`,
      request.endpoint ? `Endpoint: ${request.endpoint}` : "",
      "",
      "Production stack trace:",
      request.stackTrace,
      "",
      request.reproducedTrace
        ? `Reproduction trace (from the sandbox):\n${request.reproducedTrace}`
        : "",
      "",
      request.failureFeedback ? `Previous attempt:\n${request.failureFeedback}` : "",
      "",
      "Files under investigation:",
      fileBlocks,
    ]
      .filter((part) => part !== "")
      .join("\n");

    return redactSecrets(prompt);
  }

  async proposePatch(request: PatchRequest): Promise<PatchProposal> {
    const prompt = this.buildPrompt(request);

    // Never send a prompt that still contains a value from our own environment.
    assertPromptIsClean(prompt, collectSecretValues());

    const models = this.modelList();
    if (models.length === 0) {
      throw new GeminiError("No Gemini model is configured");
    }

    for (const model of models) {
      try {
        const text = await this.callModel(model, prompt);
        const { patch, reason } = parseModelAnswer(text);
        // Recount hunk lines so a wrong header from the model does not make
        // git apply reject the patch as corrupt.
        const diff = normalizeHunkHeaders(extractDiffBlock(patch));

        return {
          diff,
          reason: reason.trim() || `Patch for ${request.errorName}`,
          files: parseUnifiedDiff(diff),
          model,
        };
      } catch (error) {
        const moreModels = model !== models[models.length - 1];
        if (
          error instanceof GeminiError &&
          isRetryableModelStatus(error.status) &&
          moreModels
        ) {
          continue;
        }
        throw error;
      }
    }

    throw new GeminiError("Every configured Gemini model failed");
  }

  private async callModel(model: string, prompt: string): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent`;

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": this.options.apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
          responseSchema: RESPONSE_SCHEMA,
        },
      }),
      signal: AbortSignal.timeout(90_000),
    });

    if (!response.ok) {
      throw new GeminiError(
        `Gemini request failed (${response.status}): ${await safeText(response)}`,
        response.status,
      );
    }

    return extractText((await response.json()) as GeminiResponse);
  }
}

/**
 * A second model only helps for a temporary condition. A bad request or a bad
 * key fails the same way on every model, so that error is surfaced at once.
 */
export function isRetryableModelStatus(status?: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
}

function extractText(json: GeminiResponse): string {
  const text = json.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? "")
    .join("")
    .trim();

  if (!text) {
    const reason =
      json.promptFeedback?.blockReason ??
      json.candidates?.[0]?.finishReason ??
      "empty response";
    throw new GeminiError(`Gemini returned no text (${reason})`);
  }
  return text;
}

function parseModelAnswer(text: string): { patch: string; reason: string } {
  // The response is requested as JSON, but tolerate a bare diff as well.
  const stripped = text.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();

  if (stripped.startsWith("{")) {
    try {
      const parsed = JSON.parse(stripped) as {
        patch?: unknown;
        reason?: unknown;
      };
      if (typeof parsed.patch === "string" && parsed.patch.length > 0) {
        return {
          patch: parsed.patch,
          reason: typeof parsed.reason === "string" ? parsed.reason : "",
        };
      }
    } catch (error) {
      throw new GeminiError(
        `Gemini response was not valid JSON: ${(error as Error).message}`,
      );
    }
  }

  if (/^(diff --git|--- )/m.test(stripped)) {
    return { patch: stripped, reason: "" };
  }

  throw new GeminiError("Gemini response contained no patch");
}

async function safeText(response: Response): Promise<string> {
  const text = await response.text().catch(() => "<no body>");
  return text.length <= 500 ? text : `${text.slice(0, 500)}...`;
}
