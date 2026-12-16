import type { Prisma, PrismaClient } from "@prisma/client";
import type { ErrorEvent } from "../intake/event.js";

/**
 * Storage boundary for incidents.
 *
 * The pipeline depends on this interface, not on Prisma. That keeps the worker
 * testable with an in-memory store and makes "swap Postgres for X" a one-file
 * change rather than a rewrite.
 */
export type IncidentStatus =
  | "RECEIVED"
  | "QUEUED"
  | "REPRODUCING"
  | "PATCHING"
  | "OPENING_PR"
  | "PR_OPENED"
  | "REJECTED"
  | "FAILED";

export interface IncidentRecord {
  id: string;
  fingerprint: string;
  status: IncidentStatus;
  service: string;
  environment: string | null;
  release: string | null;
  errorName: string;
  errorMessage: string;
  stackTrace: string;
  endpoint: string | null;
  httpMethod: string | null;
  occurrences: number;
  reproTrace: string | null;
  reproFiles: string[];
  sandboxLog: string | null;
  patchDiff: string | null;
  patchReason: string | null;
  branch: string | null;
  prUrl: string | null;
  prNumber: number | null;
  failureReason: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

export interface TestRunRecord {
  id: string;
  incidentId: string;
  attempt: number;
  passed: boolean;
  exitCode: number;
  durationMs: number | null;
  output: string;
  createdAt: Date;
}

export interface SaveTestRunInput {
  attempt: number;
  passed: boolean;
  exitCode: number;
  durationMs?: number;
  output: string;
}

export interface TouchIncidentResult {
  incident: IncidentRecord;
  /** False when the fingerprint already existed (deduped). */
  created: boolean;
}

export interface IncidentStore {
  /** Insert, or bump occurrences when the fingerprint already exists. */
  touch(input: {
    fingerprint: string;
    event: ErrorEvent;
    rawPayload: unknown;
  }): Promise<TouchIncidentResult>;
  get(id: string): Promise<IncidentRecord | null>;
  setStatus(
    id: string,
    status: IncidentStatus,
    message?: string,
  ): Promise<void>;
  saveRepro(
    id: string,
    input: { trace: string; files: string[]; log: string },
  ): Promise<void>;
  savePatch(id: string, input: { diff: string; reason: string }): Promise<void>;
  savePullRequest(
    id: string,
    input: { branch: string; url: string; number: number },
  ): Promise<void>;
  markFailed(id: string, reason: string): Promise<void>;
  markRejected(id: string, reason: string): Promise<void>;
  /** Append a sandbox test run. Every attempt is kept for flaky-suite history. */
  saveTestRun(incidentId: string, input: SaveTestRunInput): Promise<void>;
  /** Test runs for one incident, oldest attempt first. */
  listTestRuns(incidentId: string): Promise<TestRunRecord[]>;
  list(limit?: number): Promise<IncidentRecord[]>;
}

export class PrismaIncidentStore implements IncidentStore {
  constructor(private readonly prisma: PrismaClient) {}

  async touch(input: {
    fingerprint: string;
    event: ErrorEvent;
    rawPayload: unknown;
  }): Promise<TouchIncidentResult> {
    const existing = await this.prisma.incident.findUnique({
      where: { fingerprint: input.fingerprint },
    });

    if (existing) {
      const updated = await this.prisma.incident.update({
        where: { id: existing.id },
        data: {
          occurrences: { increment: 1 },
          lastSeenAt: new Date(),
          events: {
            create: {
              stage: "intake",
              message: `Duplicate error (occurrence ${existing.occurrences + 1})`,
            },
          },
        },
      });
      return { incident: toRecord(updated), created: false };
    }

    try {
      const created = await this.prisma.incident.create({
        data: {
          fingerprint: input.fingerprint,
          status: "RECEIVED",
          source: input.event.source,
          service: input.event.service,
          environment: input.event.environment ?? null,
          release: input.event.release ?? null,
          errorName: input.event.errorName,
          errorMessage: input.event.errorMessage,
          stackTrace: input.event.stackTrace,
          endpoint: input.event.endpoint ?? null,
          httpMethod: input.event.httpMethod ?? null,
          rawPayload: toJson(input.rawPayload),
          events: {
            create: {
              stage: "intake",
              message: `Received from ${input.event.source}`,
            },
          },
        },
      });
      return { incident: toRecord(created), created: true };
    } catch (error) {
      // Unique-constraint race: two webhooks arrived at the same time.
      if (isUniqueViolation(error)) {
        const raced = await this.prisma.incident.update({
          where: { fingerprint: input.fingerprint },
          data: { occurrences: { increment: 1 }, lastSeenAt: new Date() },
        });
        return { incident: toRecord(raced), created: false };
      }
      throw error;
    }
  }

  async get(id: string): Promise<IncidentRecord | null> {
    const incident = await this.prisma.incident.findUnique({ where: { id } });
    return incident ? toRecord(incident) : null;
  }

  async setStatus(
    id: string,
    status: IncidentStatus,
    message?: string,
  ): Promise<void> {
    await this.prisma.incident.update({
      where: { id },
      data: {
        status,
        events: { create: { stage: status.toLowerCase(), message: message ?? null } },
      },
    });
  }

  async saveRepro(
    id: string,
    input: { trace: string; files: string[]; log: string },
  ): Promise<void> {
    await this.prisma.incident.update({
      where: { id },
      data: {
        reproTrace: input.trace.slice(0, 50_000),
        reproFiles: input.files,
        sandboxLog: input.log.slice(0, 50_000),
        events: {
          create: {
            stage: "reproduced",
            message: `Trace captured; ${input.files.length} file(s) in scope`,
          },
        },
      },
    });
  }

  async savePatch(
    id: string,
    input: { diff: string; reason: string },
  ): Promise<void> {
    await this.prisma.incident.update({
      where: { id },
      data: {
        patchDiff: input.diff,
        patchReason: input.reason,
        events: { create: { stage: "patched", message: input.reason } },
      },
    });
  }

  async savePullRequest(
    id: string,
    input: { branch: string; url: string; number: number },
  ): Promise<void> {
    await this.prisma.incident.update({
      where: { id },
      data: {
        status: "PR_OPENED",
        branch: input.branch,
        prUrl: input.url,
        prNumber: input.number,
        events: {
          create: {
            stage: "pr_opened",
            message: `PR #${input.number} opened on ${input.branch}`,
          },
        },
      },
    });
  }

  async markFailed(id: string, reason: string): Promise<void> {
    await this.prisma.incident.update({
      where: { id },
      data: {
        status: "FAILED",
        failureReason: reason.slice(0, 4000),
        events: { create: { stage: "failed", message: reason.slice(0, 4000) } },
      },
    });
  }

  async markRejected(id: string, reason: string): Promise<void> {
    await this.prisma.incident.update({
      where: { id },
      data: {
        status: "REJECTED",
        failureReason: reason.slice(0, 4000),
        events: { create: { stage: "rejected", message: reason.slice(0, 4000) } },
      },
    });
  }

  async saveTestRun(
    incidentId: string,
    input: SaveTestRunInput,
  ): Promise<void> {
    await this.prisma.incident.update({
      where: { id: incidentId },
      data: {
        testRuns: {
          create: {
            attempt: input.attempt,
            passed: input.passed,
            exitCode: input.exitCode,
            durationMs: input.durationMs ?? null,
            output: input.output.slice(0, 20_000),
          },
        },
        events: {
          create: {
            stage: "test_run",
            message: `Attempt ${input.attempt}: tests ${input.passed ? "passed" : "failed"} (exit ${input.exitCode})`,
          },
        },
      },
    });
  }

  async listTestRuns(incidentId: string): Promise<TestRunRecord[]> {
    const runs = await this.prisma.testRun.findMany({
      where: { incidentId },
      orderBy: [{ attempt: "asc" }, { createdAt: "asc" }],
    });
    return runs.map(toTestRunRecord);
  }

  async list(limit = 50): Promise<IncidentRecord[]> {
    const incidents = await this.prisma.incident.findMany({
      orderBy: { lastSeenAt: "desc" },
      take: Math.min(limit, 200),
    });
    return incidents.map(toRecord);
  }
}

function toRecord(row: {
  id: string;
  fingerprint: string;
  status: string;
  service: string;
  environment: string | null;
  release: string | null;
  errorName: string;
  errorMessage: string;
  stackTrace: string;
  endpoint: string | null;
  httpMethod: string | null;
  occurrences: number;
  reproTrace: string | null;
  reproFiles: string[];
  sandboxLog: string | null;
  patchDiff: string | null;
  patchReason: string | null;
  branch: string | null;
  prUrl: string | null;
  prNumber: number | null;
  failureReason: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
}): IncidentRecord {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    status: row.status as IncidentStatus,
    service: row.service,
    environment: row.environment,
    release: row.release,
    errorName: row.errorName,
    errorMessage: row.errorMessage,
    stackTrace: row.stackTrace,
    endpoint: row.endpoint,
    httpMethod: row.httpMethod,
    occurrences: row.occurrences,
    reproTrace: row.reproTrace,
    reproFiles: row.reproFiles,
    sandboxLog: row.sandboxLog,
    patchDiff: row.patchDiff,
    patchReason: row.patchReason,
    branch: row.branch,
    prUrl: row.prUrl,
    prNumber: row.prNumber,
    failureReason: row.failureReason,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
  };
}

function toTestRunRecord(row: {
  id: string;
  incidentId: string;
  attempt: number;
  passed: boolean;
  exitCode: number;
  durationMs: number | null;
  output: string;
  createdAt: Date;
}): TestRunRecord {
  return {
    id: row.id,
    incidentId: row.incidentId,
    attempt: row.attempt,
    passed: row.passed,
    exitCode: row.exitCode,
    durationMs: row.durationMs,
    output: row.output,
    createdAt: row.createdAt,
  };
}

function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}
