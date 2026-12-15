import type { IncidentRecord } from "../db/incidentStore.js";
import { shortFingerprint } from "../intake/fingerprint.js";
import {
  escapeHtml,
  formatDate,
  PAGE_STYLE,
  statusBadge,
  truncate,
} from "./html.js";

/**
 * Dashboard v1: one server-rendered page. No build step, no client bundle.
 * It answers one question - what happened to each incident, and where is the PR?
 */
export function renderDashboard(incidents: IncidentRecord[]): string {
  const rows = incidents
    .map((incident) => {
      const pr = incident.prUrl
        ? `<a href="${escapeHtml(incident.prUrl)}" rel="noreferrer noopener" target="_blank">#${incident.prNumber ?? "?"}</a>`
        : '<span class="muted">none</span>';
      const detailHref = `/dashboard/incidents/${encodeURIComponent(incident.id)}`;

      return `<tr>
  <td><a href="${detailHref}"><code title="${escapeHtml(incident.fingerprint)}">${escapeHtml(shortFingerprint(incident.fingerprint))}</code></a></td>
  <td>${statusBadge(incident.status)}</td>
  <td>
    <div class="error">${escapeHtml(incident.errorName)}</div>
    <div class="muted">${escapeHtml(truncate(incident.errorMessage, 120))}</div>
    <div class="muted small">${escapeHtml(incident.service)}${incident.endpoint ? ` · ${escapeHtml(incident.endpoint)}` : ""}</div>
  </td>
  <td class="num">${incident.occurrences}</td>
  <td>${pr}</td>
  <td class="muted small">${escapeHtml(formatDate(incident.lastSeenAt))}</td>
</tr>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Deploy Doctor · incidents</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
  <h1>Deploy Doctor</h1>
  <p class="sub">${incidents.length} incident${incidents.length === 1 ? "" : "s"} · newest first · the agent opens PRs, humans merge them</p>
  <table>
    <thead>
      <tr><th>Fingerprint</th><th>Status</th><th>Error</th><th>Seen</th><th>PR</th><th>Last seen</th></tr>
    </thead>
    <tbody>
      ${rows || '<tr><td colspan="6" class="empty">No incidents yet.</td></tr>'}
    </tbody>
  </table>
</body>
</html>`;
}
