import { escapeHtml } from "./html.js";

/**
 * Turns a unified diff into labelled rows for the incident page.
 * The model output is untrusted text, so every line is escaped before it is
 * placed in the page.
 */
export type DiffLineKind = "file" | "hunk" | "add" | "del" | "context" | "meta";

export interface DiffRow {
  kind: DiffLineKind;
  text: string;
}

export function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith("diff --git ")) return "file";
  if (line.startsWith("+++ ") || line.startsWith("--- ")) return "file";
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  if (line.startsWith(" ") || line === "") return "context";
  return "meta";
}

export function diffRows(diff: string): DiffRow[] {
  return diff
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => ({ kind: classifyDiffLine(line), text: line }));
}

export function renderDiff(diff: string | null): string {
  if (!diff || diff.trim().length === 0) {
    return '<p class="muted">No patch was proposed.</p>';
  }

  const rows = diffRows(diff.trimEnd())
    .map(
      (row) =>
        `<span class="diff-line diff-${row.kind}">${escapeHtml(row.text)}</span>`,
    )
    .join("\n");

  return `<pre class="diff">${rows}</pre>`;
}
