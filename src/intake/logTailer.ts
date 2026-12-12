import { open, stat } from "node:fs/promises";
import type { ErrorEvent } from "./event.js";

/**
 * Log intake.
 *
 * Production services often cannot send a webhook. This tailer reads a log file,
 * recognises one-line error records, and produces the exact same ErrorEvent the
 * Sentry route produces. Downstream code cannot tell the two sources apart.
 *
 * Supported line format (pino/bunyan/console styles all fit):
 *   2026-05-01T10:00:00.000Z ERROR demo-reports-api TypeError: Cannot read
 *   properties of undefined (reading 'total') at getSummary (/app/src/routes/reports.js:24:23)
 *
 * Stack frames printed on their own lines are attached to the record above them.
 */
const LINE_PATTERN =
  /^(?<timestamp>\d{4}-\d{2}-\d{2}T\S+)?\s*(?:\[[^\]]+\]\s*)?(?:ERROR|FATAL|error|fatal)\s+(?:\[(?<service>[^\]]+)\]\s+)?(?<rest>.+)$/;

const AT_FRAME_PATTERN = /^\s*at\s+/;

// Built from a char code so the escape byte stays readable and lint-clean.
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export function parseLogLine(line: string): ErrorEvent | null {
  const cleaned = line.replace(ANSI_PATTERN, "").trimEnd();
  const match = LINE_PATTERN.exec(cleaned);
  if (!match?.groups) return null;

  const rest = match.groups.rest?.trim() ?? "";
  if (!rest) return null;

  const { header, frames } = splitHeaderAndFrames(rest);
  const { errorName, errorMessage } = splitErrorName(header);

  return {
    source: "log",
    service: match.groups.service?.trim() || "unknown-service",
    errorName,
    errorMessage,
    stackTrace: [header, ...frames].join("\n"),
    occurredAt: toIsoDate(match.groups.timestamp),
  };
}

/** True when the line is a stack frame that belongs to the record above it. */
export function isStackFrameLine(line: string): boolean {
  return AT_FRAME_PATTERN.test(line);
}

/** Attach trailing indented frames to an already parsed record. */
function appendFrame(event: ErrorEvent, frameLine: string): ErrorEvent {
  return {
    ...event,
    stackTrace: `${event.stackTrace}\n${frameLine.replace(/^\s*/, "    at ")}`,
  };
}

function splitHeaderAndFrames(text: string): {
  header: string;
  frames: string[];
} {
  const parts = text.split(/\s+at\s+/);
  const header = parts[0]?.trim() ?? text;
  const frames = parts
    .slice(1)
    .map((frame) => `    at ${frame.trim()}`)
    .filter((frame) => frame.length > "    at ".length);

  return { header, frames };
}

function splitErrorName(header: string): {
  errorName: string;
  errorMessage: string;
} {
  const match =
    /^(?<name>[A-Za-z_$][\w$.]*(?:Error|Exception))\b:?\s*(?<message>[\s\S]*)$/.exec(
      header,
    );
  if (match?.groups?.name) {
    return {
      errorName: match.groups.name,
      errorMessage: match.groups.message?.trim() || match.groups.name,
    };
  }
  return { errorName: "Error", errorMessage: header };
}

function toIsoDate(timestamp: string | undefined): string | undefined {
  if (!timestamp) return undefined;
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export interface TailerOptions {
  path: string;
  pollMs?: number;
  signal?: AbortSignal;
  onEvent: (event: ErrorEvent) => Promise<void> | void;
  onParseError?: (line: string, error: unknown) => void;
}

/**
 * Follow a file like `tail -f`, but emit only parsed error events.
 * Reads are incremental: only new bytes are parsed on each poll.
 */
export async function tailErrorLog(options: TailerOptions): Promise<void> {
  const pollMs = options.pollMs ?? 1000;
  let offset = 0;
  let partial = "";
  let pending: ErrorEvent | null = null;

  const emitPending = async (): Promise<void> => {
    if (!pending) return;
    const event = pending;
    pending = null;
    await options.onEvent(event);
  };

  while (!options.signal?.aborted) {
    const current = await stat(options.path);

    if (current.size < offset) {
      // Log rotation: start from the beginning of the new file.
      offset = 0;
      partial = "";
    }

    if (current.size > offset) {
      const length = current.size - offset;
      const buffer = Buffer.alloc(length);
      const handle = await open(options.path, "r");
      try {
        await handle.read(buffer, 0, length, offset);
      } finally {
        await handle.close();
      }
      offset = current.size;

      const text = partial + buffer.toString("utf8");
      const lines = text.split(/\r?\n/);
      partial = lines.pop() ?? "";

      for (const line of lines) {
        try {
          if (pending && isStackFrameLine(line)) {
            pending = appendFrame(pending, line);
            continue;
          }

          await emitPending();

          const event = parseLogLine(line);
          if (event) pending = event;
        } catch (error) {
          options.onParseError?.(line, error);
        }
      }
    }

    await sleep(pollMs, options.signal);
  }

  await emitPending();
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
