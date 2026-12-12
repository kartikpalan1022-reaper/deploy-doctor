import type { IncidentStore, IncidentRecord } from "../db/incidentStore.js";
import type { ErrorEvent } from "./event.js";
import { fingerprint } from "./fingerprint.js";

/**
 * Intake use case shared by the webhook route and the log tailer.
 *
 * It is the only place that decides "new incident or duplicate". The store does
 * the atomic part; this function does the fingerprinting and queue hand-off.
 */
export interface IngestDeps {
  store: IncidentStore;
  enqueue: (incident: IncidentRecord) => Promise<boolean>;
  logger?: { info: (message: string) => void; warn: (message: string) => void };
}

export interface IngestResult {
  incident: IncidentRecord;
  created: boolean;
  queued: boolean;
}

export async function ingestErrorEvent(
  event: ErrorEvent,
  rawPayload: unknown,
  deps: IngestDeps,
): Promise<IngestResult> {
  const hash = fingerprint({
    errorName: event.errorName,
    errorMessage: event.errorMessage,
    stackTrace: event.stackTrace,
  });

  const { incident, created } = await deps.store.touch({
    fingerprint: hash,
    event,
    rawPayload,
  });

  if (!created) {
    deps.logger?.info(
      `duplicate incident ${incident.id} (${hash.slice(0, 12)}), occurrences=${incident.occurrences}`,
    );
    return { incident, created: false, queued: false };
  }

  const queued = await deps.enqueue(incident);
  if (!queued) {
    deps.logger?.warn(`incident ${incident.id} was already in the queue`);
  }

  await deps.store.setStatus(incident.id, queued ? "QUEUED" : "RECEIVED");
  return { incident: { ...incident, status: queued ? "QUEUED" : "RECEIVED" }, created: true, queued };
}
