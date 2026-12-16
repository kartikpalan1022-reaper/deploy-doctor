import type { IncidentRecord, TestRunRecord } from "../db/incidentStore.js";
import { shortFingerprint } from "../intake/fingerprint.js";
import { renderDiff } from "./diffView.js";
import {
  escapeHtml,
  formatDate,
  PAGE_STYLE,
  statusBadge,
  truncate,
} from "./html.js";
import { renderSandboxLog } from "./logView.js";
import { summarizePullRequest } from "./prStatus.js";
import { renderTestRuns } from "./testRunView.js";

/**
 * Incident detail page: one incident, the PR status, the patch diff and the
 * sandbox log on a single server-rendered page. No client bundle.
 */
export function renderIncidentDetail(
  incident: IncidentRecord,
  testRuns: TestRunRecord[] = [],
): string {
  const pr = summarizePullRequest(incident);
  const prLink = pr.url
    ? `<p><a href="${escapeHtml(pr.url)}" rel="noreferrer noopener" target="_blank">${escapeHtml(pr.url)}</a></p>`
    : "";
  const branch = pr.branch
    ? `<code>${escapeHtml(pr.branch)}</code>`
    : '<span class="muted">none</span>';
  const metaBits = [
    incident.service,
    incident.endpoint,
    incident.environment,
    incident.release,
  ].filter((bit): bit is string => Boolean(bit) && bit !== null);
  const meta = metaBits.map((bit) => escapeHtml(bit)).join(" · ");
  const patchReason = incident.patchReason
    ? `<p>${escapeHtml(incident.patchReason)}</p>`
    : '<p class="muted">No patch reason was recorded.</p>';
  const reproFiles =
    incident.reproFiles.length > 0
      ? `<ul class="files">${incident.reproFiles
          .map((file) => `<li><code>${escapeHtml(file)}</code></li>`)
          .join("")}</ul>`
      : '<p class="muted">No files were captured in the trace.</p>';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Deploy Doctor · ${escapeHtml(incident.errorName)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
  <a class="back" href="/dashboard">&larr; All incidents</a>
  <h1>${escapeHtml(incident.errorName)}</h1>
  <p class="sub">${statusBadge(incident.status)} <code title="${escapeHtml(incident.fingerprint)}">${escapeHtml(shortFingerprint(incident.fingerprint))}</code>${meta ? ` · ${meta}` : ""} · seen ${incident.occurrences} time${incident.occurrences === 1 ? "" : "s"}</p>

  <section class="card pr-${pr.state}">
    <h2>Pull request</h2>
    <p class="pr-label">${escapeHtml(pr.label)}</p>
    <p class="muted">${escapeHtml(pr.detail)}</p>
    ${prLink}
    <p class="small muted">Branch: ${branch}</p>
  </section>

  <section>
    <h2>Error</h2>
    <p>${escapeHtml(incident.errorMessage)}</p>
    <pre class="code">${escapeHtml(incident.stackTrace)}</pre>
    <p class="muted small">First seen ${escapeHtml(formatDate(incident.firstSeenAt))} · Last seen ${escapeHtml(formatDate(incident.lastSeenAt))}</p>
  </section>

  <section>
    <h2>Patch</h2>
    ${patchReason}
    ${renderDiff(incident.patchDiff)}
  </section>

  <section>
    <h2>Test runs</h2>
    ${renderTestRuns(testRuns)}
  </section>

  <section>
    <h2>Sandbox</h2>
    <h3>Files in the trace</h3>
    ${reproFiles}
    <h3>Log</h3>
    ${renderSandboxLog(incident.sandboxLog)}
  </section>
</body>
</html>`;
}

export function renderNotFound(id: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Deploy Doctor · incident not found</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
  <a class="back" href="/dashboard">&larr; All incidents</a>
  <h1>Incident not found</h1>
  <p class="sub">No incident has the id <code>${escapeHtml(truncate(id, 80))}</code>.</p>
</body>
</html>`;
}
