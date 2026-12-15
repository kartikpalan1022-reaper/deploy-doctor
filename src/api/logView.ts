import { escapeHtml } from "./html.js";

/**
 * Sandbox logs can be long. The incident page shows the end of the log, where
 * the failure usually is, and says how many lines were left out.
 */
export const MAX_LOG_LINES = 400;

export interface LogTail {
  text: string;
  shownLines: number;
  totalLines: number;
  truncated: boolean;
}

export function tailLog(log: string | null, maxLines = MAX_LOG_LINES): LogTail {
  const normalized = (log ?? "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
  if (normalized.length === 0) {
    return { text: "", shownLines: 0, totalLines: 0, truncated: false };
  }

  const lines = normalized.split("\n");
  const limit = Math.max(1, maxLines);
  const kept = lines.length > limit ? lines.slice(-limit) : lines;

  return {
    text: kept.join("\n"),
    shownLines: kept.length,
    totalLines: lines.length,
    truncated: lines.length > limit,
  };
}

export function renderSandboxLog(
  log: string | null,
  maxLines = MAX_LOG_LINES,
): string {
  const tail = tailLog(log, maxLines);
  if (tail.shownLines === 0) {
    return '<p class="muted">No sandbox log was captured.</p>';
  }

  const note = tail.truncated
    ? `<p class="muted small">Showing the last ${tail.shownLines} of ${tail.totalLines} lines.</p>`
    : "";

  return `${note}<pre class="log">${escapeHtml(tail.text)}</pre>`;
}
