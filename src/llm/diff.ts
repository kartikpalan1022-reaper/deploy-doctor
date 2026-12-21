/**
 * Unified diff parsing.
 *
 * The model is untrusted input. Before a diff is applied we need to know exactly
 * which files it touches, so this parser is strict: malformed input throws
 * instead of being silently skipped, and a diff that claims file paths we cannot
 * parse is rejected.
 */

export class DiffParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiffParseError";
  }
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

export interface DiffFile {
  oldPath: string | null;
  newPath: string | null;
  /** The path a patch is applied to. Deleted files keep their old path. */
  path: string;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  isNew: boolean;
  isDeleted: boolean;
}

const HUNK_HEADER =
  /^@@ -(?<oldStart>\d+)(?:,(?<oldLines>\d+))? \+(?<newStart>\d+)(?:,(?<newLines>\d+))? @@/;

/** Pull the diff out of a model response that may wrap it in prose or fences. */
export function extractDiffBlock(response: string): string {
  const fenced = /```(?:diff|patch)?\s*\n(?<body>[\s\S]*?)```/i.exec(response);
  const candidate = fenced?.groups?.body ?? response;

  const lines = candidate.split(/\r?\n/);
  const start = lines.findIndex(
    (line) =>
      line.startsWith("diff --git ") ||
      line.startsWith("--- ") ||
      line.startsWith("---\t"),
  );

  if (start === -1) {
    throw new DiffParseError("Response contains no unified diff");
  }

  const body = lines.slice(start);
  // Drop trailing blank lines, but keep a whitespace-only line that is the last
  // context line of the last hunk (it starts with a space in git format).
  while (body.at(-1) === "") {
    body.pop();
  }
  const fenceAt = body.findIndex((line) => line.startsWith("```"));
  if (fenceAt !== -1) {
    body.length = fenceAt;
  }

  return `${body.join("\n")}\n`;
}

interface FileBuilder {
  oldPath: string | null;
  newPath: string | null;
  path: string | null;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  isNew: boolean;
  isDeleted: boolean;
}

export function parseUnifiedDiff(input: string): DiffFile[] {
  const lines = input.replace(/\r\n/g, "\n").split("\n");
  const files: DiffFile[] = [];

  let current: FileBuilder | null = null;
  let currentHunk: DiffHunk | null = null;

  const flush = (): void => {
    if (!current) return;

    const path = current.path ?? current.newPath ?? current.oldPath;
    if (!path) {
      throw new DiffParseError("Diff file entry has no usable path");
    }
    if (current.hunks.length === 0) {
      throw new DiffParseError(`Diff for ${path} has no hunks`);
    }

    files.push({
      oldPath: current.oldPath,
      newPath: current.newPath,
      path: normalizeDiffPath(path),
      additions: current.additions,
      deletions: current.deletions,
      hunks: current.hunks,
      isNew: current.isNew,
      isDeleted: current.isDeleted,
    });

    current = null;
    currentHunk = null;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      flush();
      const { oldPath, newPath } = parseGitHeader(line);
      current = blankBuilder(oldPath, newPath);
      continue;
    }

    // "--- a/path" starts a file section unless it is a deletion line inside a
    // hunk; git only emits it at column 0 as a header.
    if (line.startsWith("--- ")) {
      if (current && current.hunks.length > 0) flush();
      current ??= blankBuilder(null, null);
      current.oldPath = parsePathHeader(line.slice(4));
      current.isNew = current.oldPath === null;
      current.path = pickPath(current);
      continue;
    }

    if (line.startsWith("+++ ") && current && current.hunks.length === 0) {
      current.newPath = parsePathHeader(line.slice(4));
      current.isDeleted = current.newPath === null;
      current.isNew = current.oldPath === null && current.newPath !== null;
      current.path = pickPath(current);
      continue;
    }

    const hunkMatch = HUNK_HEADER.exec(line);
    if (hunkMatch?.groups) {
      if (!current) {
        throw new DiffParseError("Hunk found outside of a file section");
      }
      currentHunk = {
        header: line,
        oldStart: Number(hunkMatch.groups.oldStart),
        oldLines: Number(hunkMatch.groups.oldLines ?? 1),
        newStart: Number(hunkMatch.groups.newStart),
        newLines: Number(hunkMatch.groups.newLines ?? 1),
        lines: [],
      };
      current.hunks.push(currentHunk);
      continue;
    }

    if (!currentHunk) {
      // Metadata lines (index, mode, similarity) are ignored.
      if (
        /^(index |new file mode|deleted file mode|old mode|new mode|similarity index|rename (from|to) |Binary files)/.test(
          line,
        )
      ) {
        if (line.startsWith("new file mode") && current) current.isNew = true;
        if (line.startsWith("deleted file mode") && current) {
          current.isDeleted = true;
        }
        continue;
      }
      if (line.startsWith("\\ No newline at end of file")) continue;
      if (line.trim() === "") continue;
      throw new DiffParseError(`Unexpected diff line: ${line.slice(0, 80)}`);
    }

    if (line.startsWith("\\ No newline at end of file")) continue;

    const prefix = line.slice(0, 1);
    if (prefix === "+") {
      currentHunk.lines.push(line);
      if (current) current.additions += 1;
    } else if (prefix === "-") {
      currentHunk.lines.push(line);
      if (current) current.deletions += 1;
    } else if (prefix === " " || line === "") {
      // Context line. A bare empty line is context: some editors strip the
      // trailing space before the newline.
      currentHunk.lines.push(line);
    } else {
      throw new DiffParseError(
        `Invalid hunk line in ${current?.path ?? "unknown file"}: ${line.slice(0, 80)}`,
      );
    }
  }

  flush();

  if (files.length === 0) {
    throw new DiffParseError("Diff contains no files");
  }

  return files;
}

/**
 * Model-authored diffs often get the line counts in a hunk header wrong, and
 * git apply rejects those with "corrupt patch". Recount the old and new lines
 * from each hunk body and rewrite the header. Start lines and trailing text are
 * kept, so a valid diff comes back unchanged.
 */
export function normalizeHunkHeaders(input: string): string {
  const normalized = input.replace(/\r\n/g, "\n");
  // The final newline ends the last line; it is not an extra context line.
  const endsWithNewline = normalized.endsWith("\n");
  const lines = (endsWithNewline ? normalized.slice(0, -1) : normalized).split("\n");
  const out: string[] = [];
  let hunk: {
    index: number;
    oldStart: number;
    newStart: number;
    tail: string;
    oldLines: number;
    newLines: number;
  } | null = null;

  const flush = (): void => {
    if (!hunk) return;
    const count = (n: number): string => (n === 0 ? "0" : `${n}`);
    out[hunk.index] =
      `@@ -${hunk.oldStart},${count(hunk.oldLines)} +${hunk.newStart},${count(hunk.newLines)} @@${hunk.tail}`;
    hunk = null;
  };

  for (const line of lines) {
    const match = HUNK_HEADER.exec(line);
    if (match?.groups) {
      flush();
      hunk = {
        index: out.length,
        oldStart: Number(match.groups.oldStart),
        newStart: Number(match.groups.newStart),
        tail: line.slice(match[0].length),
        oldLines: 0,
        newLines: 0,
      };
      out.push(line);
      continue;
    }

    if (line.startsWith("diff --git ")) flush();

    if (hunk) {
      if (line.startsWith("\\ No newline at end of file")) {
        out.push(line);
        continue;
      }
      const prefix = line.slice(0, 1);
      if (prefix === "+") {
        hunk.newLines += 1;
      } else if (prefix === "-") {
        hunk.oldLines += 1;
      } else if (prefix === " " || line === "") {
        hunk.oldLines += 1;
        hunk.newLines += 1;
      } else {
        // Not a hunk line (for example the next file's header): end the hunk.
        flush();
      }
    }

    out.push(line);
  }

  flush();
  return out.join("\n") + (endsWithNewline ? "\n" : "");
}

export function diffFilePaths(files: DiffFile[]): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const file of files) {
    if (seen.has(file.path)) continue;
    seen.add(file.path);
    paths.push(file.path);
  }
  return paths;
}

export function countDiffChanges(files: DiffFile[]): {
  additions: number;
  deletions: number;
} {
  return files.reduce(
    (total, file) => ({
      additions: total.additions + file.additions,
      deletions: total.deletions + file.deletions,
    }),
    { additions: 0, deletions: 0 },
  );
}

function blankBuilder(
  oldPath: string | null,
  newPath: string | null,
): FileBuilder {
  const isNew = oldPath === null && newPath !== null;
  const isDeleted = newPath === null && oldPath !== null;
  return {
    oldPath,
    newPath,
    path: pickPath({ oldPath, newPath }),
    additions: 0,
    deletions: 0,
    hunks: [],
    isNew,
    isDeleted,
  };
}

function pickPath(file: {
  oldPath: string | null;
  newPath: string | null;
}): string | null {
  return file.newPath ?? file.oldPath ?? null;
}

function parseGitHeader(line: string): {
  oldPath: string | null;
  newPath: string | null;
} {
  // diff --git a/src/a.ts b/src/a.ts
  const match = /^diff --git (?<a>\S+) (?<b>\S+)$/.exec(line.trimEnd());
  if (!match?.groups) {
    throw new DiffParseError(`Malformed diff header: ${line.slice(0, 80)}`);
  }
  return {
    oldPath: stripPrefix(unquotePath(match.groups.a ?? "")),
    newPath: stripPrefix(unquotePath(match.groups.b ?? "")),
  };
}

function parsePathHeader(value: string): string | null {
  const raw = value.split("\t")[0]?.trim() ?? "";
  if (!raw || raw === "/dev/null") return null;
  return stripPrefix(unquotePath(raw));
}

function unquotePath(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
  return trimmed;
}

function stripPrefix(value: string): string {
  return value.replace(/^[ab]\//, "");
}

/** Repo-relative path with no "./" prefix and forward slashes only. */
export function normalizeDiffPath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .trim();
}
