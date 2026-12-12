import { createHash } from "node:crypto";
import { parseStackFrames, stripAnsi } from "./stack.js";

/**
 * Fingerprinting decides idempotency for the whole pipeline: one fingerprint =
 * one incident = one queue job. Miss it and the agent opens duplicate PRs; over
 * collapse it and a different bug is silently swallowed.
 *
 * The identity of an error is: error type + message with volatile values masked
 * + the ordered list of non-library frames (file, line, function). Column is
 * ignored because a formatter or a long import can shift it, and line numbers
 * inside node_modules are ignored entirely.
 */
const MAX_FRAMES = 10;

const UUID_PATTERN =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HEX_ID_PATTERN = /\b[0-9a-f]{12,}\b/gi;
const ISO_DATE_PATTERN = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g;
const NUMBER_PATTERN = /\b\d+(?:\.\d+)?\b/g;
const QUOTED_TEMP_PATH = /\/(?:tmp|var\/folders)\/[^\s"']+/g;

/** Remove values that change on every request but do not change the bug. */
export function maskDynamicValues(input: string): string {
  return stripAnsi(input)
    .replace(UUID_PATTERN, "<uuid>")
    .replace(ISO_DATE_PATTERN, "<timestamp>")
    .replace(HEX_ID_PATTERN, "<hex>")
    .replace(QUOTED_TEMP_PATH, "<tmp>")
    .replace(NUMBER_PATTERN, "N")
    .replace(/\s+/g, " ")
    .trim();
}

/** The parts of the stack trace that identify this error. */
export function fingerprintSource(input: {
  errorName: string;
  errorMessage: string;
  stackTrace: string;
}): string {
  const frames = parseStackFrames(input.stackTrace)
    .filter((frame) => !frame.internal)
    .slice(0, MAX_FRAMES)
    .map((frame) => {
      const location =
        frame.line === undefined
          ? frame.file
          : `${frame.file}:${frame.line}`;
      return frame.functionName
        ? `${frame.functionName}@${location}`
        : location;
    });

  return [
    input.errorName.trim(),
    maskDynamicValues(input.errorMessage),
    frames.join(" > "),
  ].join("\n");
}

export function fingerprint(input: {
  errorName: string;
  errorMessage: string;
  stackTrace: string;
}): string {
  return createHash("sha256")
    .update(fingerprintSource(input))
    .digest("hex");
}

/** Display form used on the dashboard and in branch/PR names. */
export function shortFingerprint(value: string, length = 12): string {
  return value.slice(0, length);
}
