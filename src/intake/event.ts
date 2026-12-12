/**
 * The single event shape shared by every producer (Sentry webhook, log tailer,
 * replay script) and every consumer (dedupe, queue, worker). Keeping one shape
 * is what makes the intake paths interchangeable.
 *
 * Validation happens in the adapters (`sentry.ts`, `logTailer.ts`), which have to
 * read untrusted input anyway. Downstream code receives a typed event.
 */
export interface ErrorEvent {
  source: "sentry" | "log";
  service: string;
  environment?: string;
  release?: string;
  errorName: string;
  errorMessage: string;
  stackTrace: string;
  endpoint?: string;
  httpMethod?: string;
  occurredAt?: string;
  externalId?: string;
}

export class InvalidErrorEvent extends Error {
  constructor(
    message: string,
    readonly issues: string[],
  ) {
    super(message);
    this.name = "InvalidErrorEvent";
  }
}
