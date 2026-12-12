import { loadConfig } from "../config.js";
import { getPrisma, disconnectPrisma } from "../db/client.js";
import { PrismaIncidentStore } from "../db/incidentStore.js";
import { createIncidentQueue, enqueueIncident } from "../worker/queue.js";
import { tailErrorLog } from "./logTailer.js";
import { ingestErrorEvent } from "./ingest.js";

/**
 * Standalone log intake: `pnpm tail:logs path/to/production.log`.
 * Useful when the app under test writes to a file instead of calling the webhook.
 */
async function main(): Promise<void> {
  const path = process.argv[2] ?? loadConfig().logTailPath;
  if (!path) {
    console.error("usage: pnpm tail:logs <path-to-log-file>");
    process.exit(1);
  }

  const config = loadConfig();
  const store = new PrismaIncidentStore(getPrisma());
  const queue = createIncidentQueue(config.redisUrl);
  const abort = new AbortController();

  process.on("SIGINT", () => abort.abort());

  await tailErrorLog({
    path,
    pollMs: config.logTailPollMs,
    signal: abort.signal,
    onEvent: async (event) => {
      const result = await ingestErrorEvent(event, event, {
        store,
        enqueue: (incident) =>
          enqueueIncident(queue, {
            incidentId: incident.id,
            fingerprint: incident.fingerprint,
          }),
      });
      console.info(
        `${event.errorName} -> ${result.incident.id} (${result.created ? "new" : "duplicate"})`,
      );
    },
    onParseError: (line, error) =>
      console.warn(`parse error for line: ${line.slice(0, 120)}`, error),
  });

  await queue.close();
  await disconnectPrisma();
}

main().catch((error: unknown) => {
  console.error("log tailer failed:", error);
  process.exit(1);
});
