import { normalizeDiffPath } from "./diff.js";

/**
 * Patch scope enforcement.
 *
 * The model only sees a few files and a stack trace. It has no business editing
 * CI config, lockfiles, or anything the trace does not point at. This module is
 * the hard gate between the model's diff and `git apply`: if a file is not named
 * in the incident's stack trace, or is on the deny list, the incident is rejected
 * and no PR is opened.
 */

/** Files that are never patchable, even if a stack frame names them. */
const BLOCKED_PATTERNS: RegExp[] = [
  /^\.github\/workflows\//,
  /^\.github\/actions\//,
  /^\.gitlab-ci\.yml$/,
  /^\.circleci\//,
  /^jenkinsfile$/i,
  /(^|\/)package-lock\.json$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)yarn\.lock$/,
  /(^|\/)gemfile\.lock$/,
  /(^|\/)poetry\.lock$/,
  /^\.env(\.|$)/,
  /(^|\/)\.npmrc$/,
  /(^|\/)\.dockerignore$/,
  /^dockerfile$/i,
  /(^|\/)docker-compose\.ya?ml$/,
];

export interface ScopeViolation {
  path: string;
  reason: "not-in-stack-trace" | "blocked-path" | "path-outside-repo";
}

export interface ScopeCheck {
  ok: boolean;
  /** Files the diff touches, normalised. */
  touched: string[];
  /** Files named by the stack trace, normalised. */
  allowed: string[];
  violations: ScopeViolation[];
}

export function isBlockedPath(path: string): boolean {
  const normalized = normalizeDiffPath(path);
  return BLOCKED_PATTERNS.some((pattern) => pattern.test(normalized));
}

function isOutsideRepo(path: string): boolean {
  const normalized = normalizeDiffPath(path);
  return (
    normalized === "" ||
    normalized.startsWith("../") ||
    normalized.includes("/../") ||
    /^[A-Za-z]:\//.test(normalized)
  );
}

export function checkPatchScope(
  patchFiles: string[],
  stackTraceFiles: string[],
): ScopeCheck {
  const touched = dedupe(patchFiles.map(normalizeDiffPath));
  const allowed = dedupe(
    stackTraceFiles.map(normalizeDiffPath).filter((path) => path.length > 0),
  );
  const allowedSet = new Set(allowed);
  const violations: ScopeViolation[] = [];

  if (touched.length === 0) {
    return {
      ok: false,
      touched,
      allowed,
      violations: [],
    };
  }

  for (const path of touched) {
    if (isOutsideRepo(path)) {
      violations.push({ path, reason: "path-outside-repo" });
      continue;
    }
    if (isBlockedPath(path)) {
      violations.push({ path, reason: "blocked-path" });
      continue;
    }
    if (!allowedSet.has(path)) {
      violations.push({ path, reason: "not-in-stack-trace" });
    }
  }

  return { ok: violations.length === 0, touched, allowed, violations };
}

export function describeScopeViolations(check: ScopeCheck): string {
  return check.violations
    .map((violation) => `${violation.path} (${violation.reason})`)
    .join(", ");
}

function dedupe(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}
