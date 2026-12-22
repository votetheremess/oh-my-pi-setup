---
objective: <one sentence: what this multi-session effort is trying to achieve>
status: in_progress
lap: 1
updated: 2026-01-01T00:00:00Z
---

<!-- Injected into every new or reset context for this project. Budget: 50 KB.
     Rewrite, never append: every section says what is true now. Dated
     history goes to LOG.md beside this file, which is never injected. -->

# Highway

## Objective
<The durable goal in 1 to 3 sentences, and why the work exists.>

## Current state
- <What is true right now, with its evidence (command output, test result, file and line). (verified YYYY-MM-DD)>

## Decisions
<!-- One line a subject. A new order replaces the line; the old one goes to LOG.md. -->
- **<Subject>** (YYYY-MM-DD): <the order in force, in the user's words where they gave them> because <reason>. Rejected: <option> because <reason>.

## Next steps
1. <Most immediate action, with the exact file or command, and how to verify it is done.>
2. <Next action.>

## Waiting on others
- <Item>: waiting on <who or what>, since <date>.

## Gotchas
- <A trap a fresh session would otherwise rediscover the hard way, for this effort only. Durable ones go to AGENTS.md.>

## Pointers
- Plan and evidence: <paths>
- History: LOG.md beside this file; transcripts are named in each injected copy.

<!--
EXAMPLE (filled in). Delete everything below when starting a real highway.

---
objective: Add a /metrics Prometheus endpoint to the api server and show it on the staging dashboard.
status: in_progress
lap: 2
updated: 2026-06-04T18:42:10Z
---

# Highway

## Objective
Expose request latency and error rate on /metrics so on-call can see p95 latency without logging in to servers.

## Current state
- /metrics serves Prometheus text: `curl -s localhost:8080/metrics | head` shows `# HELP http_request_duration_seconds`. (verified 2026-06-04)
- Middleware records the histogram and counter: `go test ./internal/metrics/...` passes, 4 tests. (verified 2026-06-04)
- The staging dashboard has no latency panel yet: no match in ops/grafana/staging.json. (verified 2026-06-04)

## Decisions
- **Metrics library** (2026-06-03): prometheus/client_golang ("use the standard library, not our own exporter") because bucket and escaping bugs are common. Rejected: a hand-written exporter.

## Next steps
1. Add a p95 panel to ops/grafana/staging.json with `histogram_quantile(0.95, rate(http_request_duration_seconds_bucket[5m]))`; verify it renders after step 3.
2. Add an error-rate panel with `rate(http_requests_total{code=~"5.."}[5m])`.
3. Run `make grafana-sync ENV=staging` and check both panels in Grafana.

## Waiting on others
- Review of draft PR #412: waiting on the platform team, since 2026-06-04.

## Gotchas
- Record after the handler returns, or every status is 200 (internal/metrics/mw.go:34).
- `make grafana-sync` silently does nothing when ENV is unset.

## Pointers
- Plan and evidence: docs/plans/metrics.md; branch feat/metrics-endpoint.
- History: LOG.md beside this file.
-->
