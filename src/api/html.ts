import type { IncidentStatus } from "../db/incidentStore.js";

/**
 * Small HTML helpers shared by the server-rendered dashboard pages.
 * Everything that reaches a page goes through `escapeHtml` first.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}...`;
}

export function formatDate(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19) + "Z";
}

export function statusBadge(status: IncidentStatus): string {
  return `<span class="badge status-${status.toLowerCase()}">${escapeHtml(status)}</span>`;
}

export const PAGE_STYLE = `
  :root { color-scheme: light dark; }
  body { font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; margin: 2rem; line-height: 1.4; max-width: 1100px; }
  h1 { font-size: 1.4rem; margin: 0 0 .25rem; }
  h2 { font-size: 1.05rem; margin: 1.5rem 0 .5rem; }
  h3 { font-size: .8rem; margin: 1rem 0 .35rem; color: #666; text-transform: uppercase; letter-spacing: .04em; }
  p.sub { margin: 0 0 1.5rem; color: #666; }
  table { border-collapse: collapse; width: 100%; font-size: .9rem; }
  th, td { text-align: left; padding: .55rem .65rem; border-bottom: 1px solid #ddd; vertical-align: top; }
  th { font-size: .75rem; text-transform: uppercase; letter-spacing: .04em; color: #666; }
  code { font-family: ui-monospace, monospace; }
  pre { overflow-x: auto; padding: .75rem; border: 1px solid #ddd; border-radius: 6px; font-size: .8rem; line-height: 1.45; margin: .5rem 0; }
  .muted { color: #777; }
  .small { font-size: .78rem; }
  .num { font-variant-numeric: tabular-nums; }
  .error { font-weight: 600; }
  .badge { display: inline-block; font-size: .72rem; padding: .15rem .45rem; border-radius: 999px; border: 1px solid currentColor; }
  .status-pr_opened { color: #067d3a; }
  .status-failed, .status-rejected { color: #b3261e; }
  .status-queued, .status-reproducing, .status-patching, .status-opening_pr { color: #8a5a00; }
  .empty { padding: 2rem; text-align: center; color: #666; }
  .card { border: 1px solid #ddd; border-radius: 8px; padding: 1rem 1.15rem; margin-bottom: 1.5rem; }
  .card .pr-label { font-weight: 600; margin: 0 0 .25rem; }
  .pr-opened { border-color: #067d3a; }
  .pr-failed, .pr-rejected { border-color: #b3261e; }
  .pr-pending { border-color: #8a5a00; }
  .diff { padding: .5rem 0; }
  .diff-line { display: block; padding: 0 .75rem; white-space: pre; }
  .diff-add { background: rgba(46, 160, 67, .15); }
  .diff-del { background: rgba(248, 81, 73, .15); }
  .diff-file { color: #666; font-weight: 600; }
  .diff-hunk { color: #0969da; background: rgba(9, 105, 218, .08); }
  .diff-meta { color: #666; }
  .files { margin: .25rem 0; padding-left: 1.1rem; font-size: .85rem; }
  .back { font-size: .85rem; }
  .test-label { font-weight: 600; margin: 0 0 .25rem; }
  .test-passed, .test-pass { color: #067d3a; }
  .test-failed, .test-fail { color: #b3261e; }
  .test-flaky { color: #8a5a00; }
  .test-summary { margin-bottom: .75rem; }
  details { margin: .25rem 0; }
  summary { cursor: pointer; font-size: .8rem; }
  pre.log { max-height: 360px; overflow-y: auto; }
`;
