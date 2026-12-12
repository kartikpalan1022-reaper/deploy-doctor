import { z } from "zod";
import type { ErrorEvent } from "./event.js";
import { InvalidErrorEvent } from "./event.js";

/**
 * Sentry payload -> internal error event.
 *
 * Two shapes are accepted, because Sentry sends both:
 *   1. A raw event body (issue alert / "webhook" integration with raw payload).
 *   2. An internal-integration envelope: { action, data: { event: {...} } }.
 * Anything else is rejected loudly instead of producing a half-empty incident.
 */
const sentryFrame = z.object({
  filename: z.string().optional(),
  absPath: z.string().optional(),
  abs_path: z.string().optional(),
  lineno: z.number().int().optional(),
  colno: z.number().int().optional(),
  function: z.string().optional(),
  inApp: z.boolean().optional(),
  in_app: z.boolean().optional(),
});

const sentryException = z.object({
  type: z.string().optional(),
  value: z.string().optional(),
  stacktrace: z.object({ frames: z.array(sentryFrame).optional() }).optional(),
});

const sentryEvent = z
  .object({
    event_id: z.string().optional(),
    message: z.string().optional(),
    level: z.string().optional(),
    environment: z.string().optional(),
    release: z.union([z.string(), z.null()]).optional(),
    transaction: z.string().optional(),
    project_slug: z.string().optional(),
    logger: z.string().optional(),
    timestamp: z.union([z.number(), z.string()]).optional(),
    exception: z
      .object({ values: z.array(sentryException).optional() })
      .optional(),
    request: z
      .object({
        url: z.string().optional(),
        method: z.string().optional(),
      })
      .optional(),
    tags: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
  })
  .passthrough();

const envelope = z
  .object({
    action: z.string().optional(),
    data: z.object({ event: sentryEvent }).passthrough(),
  })
  .passthrough();

export function toErrorEvent(payload: unknown): ErrorEvent {
  const parsedEnvelope = envelope.safeParse(payload);
  const event = parsedEnvelope.success
    ? parsedEnvelope.data.data.event
    : (() => {
        const parsedEvent = sentryEvent.safeParse(payload);
        if (!parsedEvent.success) {
          throw new InvalidErrorEvent("Payload is not a Sentry event", [
            ...parsedEvent.error.issues.map(
              (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
            ),
          ]);
        }
        return parsedEvent.data;
      })();

  const exception = pickPrimaryException(event.exception?.values ?? []);
  const message =
    exception?.value?.trim() || event.message?.trim() || "Unknown error";
  const errorName =
    exception?.type?.trim() || inferErrorName(message) || "Error";

  const stackTrace = buildStackTrace(exception, event);

  const endpoint = normalizeEndpoint(event.request?.url, event.transaction);
  const service =
    event.project_slug ||
    (event.tags?.service ? String(event.tags.service) : "") ||
    "unknown-service";

  return {
    source: "sentry",
    service,
    environment: event.environment,
    release: event.release ?? undefined,
    errorName,
    errorMessage: message,
    stackTrace,
    endpoint,
    httpMethod: event.request?.method,
    occurredAt: toIsoDate(event.timestamp),
    externalId: event.event_id,
  };
}

function pickPrimaryException(values: z.infer<typeof sentryException>[]) {
  // Sentry orders chained exceptions outermost-first. The last one is the
  // original cause, which is what a fix has to address.
  const withStack = values.filter(
    (value) => (value.stacktrace?.frames?.length ?? 0) > 0,
  );
  return withStack[withStack.length - 1] ?? values[values.length - 1];
}

function inferErrorName(message: string): string | undefined {
  const match = /^([A-Za-z_$][\w$.]*Error)\b/.exec(message);
  return match?.[1];
}

function buildStackTrace(
  exception: z.infer<typeof sentryException> | undefined,
  event: z.infer<typeof sentryEvent>,
): string {
  const frames = exception?.stacktrace?.frames ?? [];
  const header = `${exception?.type ?? "Error"}: ${exception?.value ?? event.message ?? ""}`;

  if (frames.length === 0) {
    return `${header}\n    at unknown (unknown:0:0)`;
  }

  // Sentry sends frames oldest-first; Node prints newest-first.
  const rendered = [...frames].reverse().map((frame) => {
    const file = frame.abs_path || frame.absPath || frame.filename || "unknown";
    const location = `${file}:${frame.lineno ?? 0}:${frame.colno ?? 0}`;
    const fn = frame.function || "<anonymous>";
    return `    at ${fn} (${location})`;
  });

  return [header, ...rendered].join("\n");
}

function normalizeEndpoint(
  rawUrl: string | undefined,
  transaction: string | undefined,
): string | undefined {
  const candidate = rawUrl ?? transaction;
  if (!candidate) return undefined;

  try {
    const url = new URL(candidate, "http://placeholder.local");
    return `${url.pathname}${url.search}`;
  } catch {
    return candidate.startsWith("/") ? candidate : `/${candidate}`;
  }
}

function toIsoDate(value: number | string | undefined): string | undefined {
  if (value === undefined) return undefined;

  const date =
    typeof value === "number"
      ? new Date(value < 1_000_000_000_000 ? value * 1000 : value)
      : new Date(value);

  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
