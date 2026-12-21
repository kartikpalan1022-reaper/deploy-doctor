import { Queue } from "bullmq";
import { Redis } from "ioredis";

/**
 * One queue, one job per incident. `jobId` is the incident id, so BullMQ itself
 * also refuses to enqueue the same incident twice while the first job is queued
 * or active - a second layer of dedupe behind the fingerprint.
 */
// BullMQ rejects a colon in queue names, so the separator is a hyphen.
export const INCIDENT_QUEUE_NAME = "deploy-doctor-incidents";

export interface IncidentJobData {
  incidentId: string;
  fingerprint: string;
}

export function createRedisConnection(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });
}

export function createIncidentQueue(redisUrl: string): Queue<IncidentJobData> {
  return new Queue(INCIDENT_QUEUE_NAME, {
    connection: createRedisConnection(redisUrl),
    defaultJobOptions: {
      attempts: 2,
      backoff: { type: "exponential", delay: 30_000 },
      removeOnComplete: { age: 7 * 24 * 3600, count: 500 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  });
}

export async function enqueueIncident(
  queue: Queue<IncidentJobData>,
  job: IncidentJobData,
): Promise<boolean> {
  const existing = await queue.getJob(job.incidentId);
  if (existing) {
    const state = await existing.getState();
    if (state === "waiting" || state === "active" || state === "delayed") {
      return false;
    }
    await existing.remove();
  }

  await queue.add("reproduce-and-patch", job, { jobId: job.incidentId });
  return true;
}
