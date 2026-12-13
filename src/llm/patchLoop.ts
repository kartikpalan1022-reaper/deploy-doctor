/**
 * Patch retry policy.
 *
 * The first patch is a clean attempt with only the error and the trace. If that
 * patch applies but the test suite fails, the model gets one more attempt with
 * the tail of the test output as new evidence. Nothing else earns a retry:
 * a scope violation or a patch that does not apply has no new information to
 * send back, and a model error is handled by the fallback model instead.
 */
export const MAX_PATCH_ATTEMPTS = 2;

/** Bound on the test output sent back to the model. */
export const MAX_FEEDBACK_CHARS = 4000;

export type PatchFailure = "scope" | "apply" | "tests" | "model";

export interface RetryInput {
  /** 1-based number of the attempt that just failed. */
  attempt: number;
  maxAttempts?: number;
  failure: PatchFailure;
  /** Test output from the failed run. Only read when failure is "tests". */
  testOutput?: string;
}

export interface RetryDecision {
  retry: boolean;
  /** Short explanation, written to the incident log either way. */
  reason: string;
  /** Prompt text for the next attempt. Set only when retry is true. */
  feedback?: string;
}

export function planPatchRetry(input: RetryInput): RetryDecision {
  const maxAttempts = input.maxAttempts ?? MAX_PATCH_ATTEMPTS;

  if (input.attempt >= maxAttempts) {
    return {
      retry: false,
      reason: `no attempts left (${input.attempt}/${maxAttempts})`,
    };
  }

  if (input.failure !== "tests") {
    return {
      retry: false,
      reason: `only a failing test run earns a retry, not a ${input.failure} failure`,
    };
  }

  const feedback = buildTestFeedback(input.testOutput ?? "");
  if (!feedback) {
    return {
      retry: false,
      reason: "the test run produced no output to send back",
    };
  }

  return { retry: true, reason: "tests failed after the patch", feedback };
}

/** Turn a test run's output into the feedback block of the next prompt. */
export function buildTestFeedback(output: string): string {
  const trimmed = output.trim();
  if (!trimmed) return "";

  const tail =
    trimmed.length > MAX_FEEDBACK_CHARS
      ? trimmed.slice(-MAX_FEEDBACK_CHARS)
      : trimmed;

  return [
    "Your previous patch applied, but the test suite failed.",
    "Tail of the test output:",
    "",
    tail,
    "",
    "The worktree is back at the original files. Fix the cause, keep the change minimal,",
    "and return a new unified diff against the files shown above.",
  ].join("\n");
}
