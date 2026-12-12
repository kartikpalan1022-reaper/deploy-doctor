# deploy-doctor-demo

The Day 1 target repository for [Deploy Doctor](https://github.com/kartikpalan1022-reaper/deploy-doctor).

Deploy Doctor clones this repo into a sandbox, boots it, hits the failing endpoint,
and opens a review-only pull request against it.

## The bug

`GET /api/reports/summary?month=2026-11` throws:

```
TypeError: Cannot read properties of undefined (reading 'total')
    at getSummary (/app/src/routes/reports.js:10:20)
```

`buildSummary` returns `undefined` for a month with no data, and the route reads
`summary.total` without a guard. That single line is the whole bug.

The repo is intentionally small so the sandbox can clone it, boot it and hit it in
seconds.

## Run locally

```bash
npm install
npm test      # 1 pass, 1 fail: the failing test is the production bug
npm start     # http://localhost:4000/health
curl 'http://localhost:4000/api/reports/summary?month=2026-11'   # 500 + stack
```
