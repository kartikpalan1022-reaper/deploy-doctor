import type { IncidentRecord } from "../db/incidentStore.js";
import { shortFingerprint } from "../intake/fingerprint.js";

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

      return `<tr>
  <td><code title="${escapeHtml(incident.fingerprint)}">${escapeHtml(shortFingerprint(incident.fingerprint))}</code></td>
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
<style>
  :root { color-scheme: light dark; }
  body { font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; margin: 2rem; line-height: 1.4; }
  h1 { font-size: 1.4rem; margin: 0 .25rem .25rem; }
  p.sub { margin: 0 0 1.5rem; color: #666; }
  table { border-collapse: collapse; width: 100%; font-size: .9rem; }
  th, td { text-align: left; padding: .55rem .65rem; border-bottom: 1px solid #ddd; vertical-align: top; }
  th { font-size: .75rem; text-transform: uppercase; letter-spacing: .04em; color: #666; }
  code { font-family: ui-monospace, monospace; }
  .muted { color: #777; }
  .small { font-size: .78rem; }
  .num { font-variant-numeric: tabular-nums; }
  .error { font-weight: 600; }
  .badge { display: inline-block; font-size: .72rem; padding: .15rem .45rem; border-radius: 999px; border: 1px solid currentColor; }
  .status-pr_opened { color: #067d3a; }
  .status-failed, .status-rejected { color: #b3261e; }
  .status-queued, .status-reproducing, .status-patching, .status-opening_pr { color: #8a5a00; }
  .empty { padding: 2rem; text-align: center; color: #666; }
</style>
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

function statusBadge(status: IncidentRecord["status"]): string {
  return `<span class="badge status-${status.toLowerCase()}">${escapeHtml(status)}</span>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}...`;
}

function formatDate(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19) + "Z";
}
