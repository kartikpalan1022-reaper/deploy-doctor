import Fastify, { type FastifyInstance } from "fastify";
import type { Config } from "../config.js";
import type { IncidentStore } from "../db/incidentStore.js";
import type { ErrorEvent } from "../intake/event.js";
import { InvalidErrorEvent } from "../intake/event.js";
import { ingestErrorEvent, type IngestResult } from "../intake/ingest.js";
import { toErrorEvent } from "../intake/sentry.js";
import { isDashboardAuthorized, isWebhookAuthorized } from "./auth.js";
import { renderDashboard } from "./dashboard.js";
import { renderIncidentDetail, renderNotFound } from "./incidentDetail.js";

export interface AppDeps {
  config: Config;
  store: IncidentStore;
  enqueue: (incident: { id: string; fingerprint: string }) => Promise<boolean>;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: {
      level: deps.config.logLevel,
      redact: [
        "req.headers.authorization",
        "req.headers.x-deploy-doctor-token",
        "req.headers.x-api-key",
      ],
    },
    bodyLimit: 2 * 1024 * 1024,
  });

  const ingestDeps = {
    store: deps.store,
    enqueue: (incident: { id: string; fingerprint: string }) =>
      deps.enqueue(incident),
    logger: {
      info: (message: string) => app.log.info(message),
      warn: (message: string) => app.log.warn(message),
    },
  };

  app.get("/healthz", () => ({ ok: true }));

  // The dashboard pages and the incidents JSON all show incident data, so they
  // share one HTTP Basic guard. The webhook and health check stay open.
  app.addHook("onRequest", async (request, reply) => {
    if (!needsDashboardAuth(request.url)) return;
    if (isDashboardAuthorized(deps.config, request.headers.authorization)) return;
    return reply
      .header("www-authenticate", 'Basic realm="Deploy Doctor", charset="UTF-8"')
      .code(401)
      .send({ error: "authentication required" });
  });

  app.post("/webhook/errors", async (request, reply) => {
    const provided = request.headers["x-deploy-doctor-token"];
    if (typeof provided !== "string" || provided.length === 0) {
      return reply.code(401).send({ error: "invalid webhook token" });
    }

    let event: ErrorEvent;
    try {
      event = toErrorEvent(request.body);
    } catch (error) {
      if (error instanceof InvalidErrorEvent) {
        return reply.code(422).send({ error: error.message, issues: error.issues });
      }
      throw error;
    }

    // The service comes from the event, so the token check waits for the parse.
    if (!isWebhookAuthorized(deps.config, event.service, provided)) {
      return reply.code(401).send({ error: "invalid webhook token" });
    }

    const result = await ingestErrorEvent(event, request.body, ingestDeps);
    return reply.code(result.created ? 202 : 200).send(toResponse(result));
  });

  app.get("/incidents", async () => {
    const incidents = await deps.store.list(100);
    return {
      incidents: incidents.map((incident) => ({
        id: incident.id,
        fingerprint: incident.fingerprint,
        status: incident.status,
        service: incident.service,
        errorName: incident.errorName,
        errorMessage: incident.errorMessage,
        occurrences: incident.occurrences,
        endpoint: incident.endpoint,
        prUrl: incident.prUrl,
        failureReason: incident.failureReason,
        lastSeenAt: incident.lastSeenAt.toISOString(),
      })),
    };
  });

  app.get("/dashboard", async (_request, reply) => {
    const incidents = await deps.store.list(100);
    return reply
      .header("content-type", "text/html; charset=utf-8")
      .send(renderDashboard(incidents));
  });

  app.get("/dashboard/incidents/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const incident = await deps.store.get(id);
    reply.header("content-type", "text/html; charset=utf-8");
    if (!incident) {
      return reply.code(404).send(renderNotFound(id));
    }
    const testRuns = await deps.store.listTestRuns(id);
    return reply.send(renderIncidentDetail(incident, testRuns));
  });

  app.get("/", async (_request, reply) => reply.redirect("/dashboard"));

  app.setErrorHandler((error, request, reply) => {
    request.log.error({ err: error }, "request failed");
    reply.code(500).send({ error: "internal error" });
  });

  return app;
}

/** Paths that show incident data: the dashboard pages and the incidents JSON. */
function needsDashboardAuth(url: string): boolean {
  const path = url.split("?")[0] ?? "/";
  return path === "/incidents" || path === "/dashboard" || path.startsWith("/dashboard/");
}

function toResponse(result: IngestResult) {
  return {
    incidentId: result.incident.id,
    fingerprint: result.incident.fingerprint,
    deduped: !result.created,
    queued: result.queued,
    occurrences: result.incident.occurrences,
  };
}
