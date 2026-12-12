import { Worker } from "bullmq";
import { loadConfig, describeConfig } from "../config.js";
import { disconnectPrisma, getPrisma } from "../db/client.js";
import { PrismaIncidentStore } from "../db/incidentStore.js";
import { createGithubClient } from "../github/index.js";
import { createPatchModel } from "../llm/index.js";
import { createSandbox, demoTarget } from "../sandbox/index.js";
import { runIncidentPipeline } from "./pipeline.js";
import { createRedisConnection, INCIDENT_QUEUE_NAME, type IncidentJobData } from "./queue.js";

/**
 * Worker process. One job at a time by default: each job boots a container and
 * runs a browser, and running many would fight for CPU without improving latency.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const store = new PrismaIncidentStore(getPrisma());
  const sandbox = createSandbox(config);
  const model = createPatchModel(config);
  const github = createGithubClient(config);
  const target = demoTarget(config);

  console.info("deploy-doctor worker starting", {
    config: describeConfig(config),
    target: target.repoUrl,
  });

  const connection = createRedisConnection(config.redisUrl);

  const worker = new Worker<IncidentJobData>(
    INCIDENT_QUEUE_NAME,
    async (job) => {
      const outcome = await runIncidentPipeline(job.data.incidentId, {
        store,
        sandbox,
        model,
        github,
        target,
        timeoutMs: config.sandboxTimeoutMs,
        maxPromptFiles: 5,
        dashboardBaseUrl: config.dashboardBaseUrl,
        logger: {
          info: (message) => console.info(message),
          warn: (message) => console.warn(message),
          error: (message) => console.error(message),
        },
      });

      if (outcome.status === "FAILED") {
        // Do not retry a broken patch or an unreproducible bug automatically:
        // the incident already records why it stopped.
        console.warn(`incident ${job.data.incidentId}: ${outcome.reason}`);
      }
      return outcome;
    },
    { connection, concurrency: Number(process.env.WORKER_CONCURRENCY ?? 1) },
  );

  worker.on("failed", (job, error) => {
    console.error(`job ${job?.id ?? "?"} failed: ${error.message}`);
  });

  const shutdown = async (): Promise<void> => {
    console.info("worker shutting down");
    await worker.close();
    await disconnectPrisma();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await worker.waitUntilReady();
  console.info("worker ready");
}

main().catch((error: unknown) => {
  console.error("worker failed to start:", error);
  process.exit(1);
});
