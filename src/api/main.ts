import { loadConfig, describeConfig } from "../config.js";
import { disconnectPrisma, getPrisma } from "../db/client.js";
import { PrismaIncidentStore } from "../db/incidentStore.js";
import { tailErrorLog } from "../intake/logTailer.js";
import { ingestErrorEvent } from "../intake/ingest.js";
import { createIncidentQueue, createRedisConnection, enqueueIncident } from "../worker/queue.js";
import { buildApp } from "./app.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const prisma = getPrisma();
  const store = new PrismaIncidentStore(prisma);
  const queue = createIncidentQueue(config.redisUrl);
  const abort = new AbortController();

  const app = buildApp({
    config,
    store,
    enqueue: (incident) =>
      enqueueIncident(queue, {
        incidentId: incident.id,
        fingerprint: incident.fingerprint,
      }),
  });

  app.log.info({ config: describeConfig(config) }, "deploy-doctor api starting");

  if (config.logTailPath) {
    app.log.info(`tailing ${config.logTailPath}`);
    void tailErrorLog({
      path: config.logTailPath,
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
          logger: {
            info: (message) => app.log.info(message),
            warn: (message) => app.log.warn(message),
          },
        });
        app.log.info(
          `log intake: ${event.errorName} -> ${result.incident.id} (${result.created ? "new" : "duplicate"})`,
        );
      },
      onParseError: (line, error) =>
        app.log.warn({ err: error }, `could not parse log line: ${line.slice(0, 120)}`),
    }).catch((error: unknown) => {
      app.log.error({ err: error }, "log tailer stopped");
    });
  }

  await app.listen({ port: config.apiPort, host: "0.0.0.0" });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info(`${signal} received, shutting down`);
    abort.abort();
    await app.close();
    await queue.close();
    const redis = createRedisConnection(config.redisUrl);
    redis.disconnect();
    await disconnectPrisma();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  console.error("api failed to start:", error);
  process.exit(1);
});
