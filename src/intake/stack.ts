/**
 * Stack trace parsing and path normalisation.
 *
 * Two places need this: fingerprinting (which frames identify an error) and the
 * patch allowlist (which files the agent is allowed to edit). Both must agree on
 * what "src/routes/reports.js" means, so the normalisation lives in one module.
 */

export interface StackFrame {
  /** Repo-relative path, or the raw value when it is not a repo file. */
  file: string;
  line?: number;
  column?: number;
  functionName?: string;
  /** True for node internals and third-party dependencies. */
  internal: boolean;
}

/** Absolute prefixes seen in containers, CI runners and local checkouts. */
const REPO_ROOT_PREFIXES = [
  "/app/",
  "/usr/src/app/",
  "/usr/local/app/",
  "/home/node/app/",
  "/srv/app/",
  "/workspace/",
  "/var/task/",
];

const NON_REPO_MARKERS = [
  "node_modules/",
  "/node_modules/",
  "internal/",
  "node:",
  "<anonymous>",
  "native",
  "webpack/bootstrap",
];

// Built from a char code so the escape byte stays readable and lint-clean.
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

/**
 * Turn an absolute or noisy frame path into a stable repo-relative path.
 * Returns null when the value points outside the repository.
 */
export function normalizeFramePath(rawPath: string): string | null {
  let value = stripAnsi(rawPath).trim();
  if (!value) return null;

  value = value.replace(/^file:\/\//, "");
  value = value.replace(/\\/g, "/");
  value = value.replace(/[?#].*$/, "");
  value = value.replace(/^\.\//, "");

  // Windows drive letters and any leading "./" segments.
  value = value.replace(/^[A-Za-z]:\//, "/");

  if (value === "<anonymous>" || value.startsWith("node:")) return null;

  const prefix = REPO_ROOT_PREFIXES.find((candidate) =>
    value.startsWith(candidate),
  );
  if (prefix) {
    value = value.slice(prefix.length);
  } else if (value.startsWith("/")) {
    // Unknown absolute root: keep the tail after the last "src/" segment, which
    // is the only part we can map back to the repository.
    const srcIndex = value.lastIndexOf("/src/");
    if (srcIndex === -1) {
      const parts = value.split("/").filter(Boolean);
      value = parts.length > 0 ? (parts[parts.length - 1] as string) : "";
    } else {
      value = value.slice(srcIndex + 1);
    }
  }

  value = value.replace(/^(\.\.\/)+/, "").replace(/^\/+/, "");
  if (!value) return null;

  return value;
}

/**
 * Parse V8 / Node stack frames. The error name and message line is skipped.
 * The regexes are deliberately tolerant: Sentry, Bun, Chrome and Node all emit
 * slightly different frame formats.
 */
export function parseStackFrames(stackTrace: string): StackFrame[] {
  const frames: StackFrame[] = [];

  for (const rawLine of stripAnsi(stackTrace).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("at ")) continue;

    const body = line.slice(3).trim();
    const parsed = parseFrameBody(body);
    if (!parsed) continue;

    const file = parsed.file === null ? null : normalizeFramePath(parsed.file);
    if (!file) continue;

    frames.push({
      file,
      line: parsed.line,
      column: parsed.column,
      functionName: parsed.functionName,
      internal:
        parsed.file === null ||
        isInternalPath(parsed.file) ||
        NON_REPO_MARKERS.some((marker) => file.includes(marker)),
    });
  }

  return frames;
}

function isInternalPath(rawPath: string): boolean {
  const value = rawPath.replace(/^file:\/\//, "");
  return (
    value.startsWith("node:") ||
    value.startsWith("internal/") ||
    value.includes("/node_modules/") ||
    value.startsWith("node_modules/")
  );
}

interface ParsedFrameBody {
  file: string | null;
  line?: number;
  column?: number;
  functionName?: string;
}

function parseFrameBody(body: string): ParsedFrameBody | null {
  // "getSummary (/app/src/routes/reports.js:24:23)"
  // "Object.<anonymous> (/app/server.js:10:1)"
  // "async handler (file:///app/src/api.js:8:5)"
  const withFunction = /^(?<fn>.+?)\s+\((?<loc>.+)\)$/.exec(body);
  if (withFunction?.groups) {
    const loc = parseLocation(withFunction.groups.loc ?? "");
    if (!loc) return null;
    return { ...loc, functionName: withFunction.groups.fn?.trim() };
  }

  // "at /app/src/routes/reports.js:24:23"
  const bare = /^(?<loc>(?:\/|file:|\.{0,2}\/|[A-Za-z]:).+)$/.exec(body);
  if (bare?.groups) {
    const loc = parseLocation(bare.groups.loc ?? "");
    if (!loc) return null;
    return loc;
  }

  return null;
}

function parseLocation(location: string): ParsedFrameBody | null {
  const clean = location.replace(/\)$/, "").trim();
  if (!clean) return null;

  if (/^(?:async\s+)?<\/?anonymous>$/.test(clean)) {
    return { file: null };
  }

  const match = /^(?<file>.+?):(?<line>\d+):(?<column>\d+)$/.exec(clean);
  if (match?.groups?.file) {
    return {
      file: match.groups.file,
      line: Number(match.groups.line),
      column: Number(match.groups.column),
    };
  }

  const withoutColumn = /^(?<file>.+?):(?<line>\d+)$/.exec(clean);
  if (withoutColumn?.groups?.file) {
    return {
      file: withoutColumn.groups.file,
      line: Number(withoutColumn.groups.line),
    };
  }

  // Sentry sometimes emits "<anonymous>" or a bare function name.
  if (clean.includes("://") || clean.startsWith("/") || clean.startsWith(".")) {
    return { file: clean };
  }

  return null;
}

/** Repository files named by an incident stack trace, in first-seen order. */
export function repoFilesFromStack(stackTrace: string): string[] {
  const seen = new Set<string>();
  const files: string[] = [];

  for (const frame of parseStackFrames(stackTrace)) {
    if (frame.internal) continue;
    if (seen.has(frame.file)) continue;
    seen.add(frame.file);
    files.push(frame.file);
  }

  return files;
}
