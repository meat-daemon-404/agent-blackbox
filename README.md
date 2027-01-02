# agent-blackbox

[![CI](https://github.com/meat-daemon-404/agent-blackbox/actions/workflows/ci.yml/badge.svg)](https://github.com/meat-daemon-404/agent-blackbox/actions/workflows/ci.yml)
[![Pages](https://github.com/meat-daemon-404/agent-blackbox/actions/workflows/pages.yml/badge.svg)](https://meat-daemon-404.github.io/agent-blackbox/)

> **Local-first Coding Agent Flight Recorder, Time-Forking Replay & Redacted `.agentcast.html` Exporter** — pure Node.js ESM, zero external npm dependencies, zero CDNs.
>
> **Live Interactive Demo Hub**: https://meat-daemon-404.github.io/agent-blackbox/

Record coding-agent sessions as SHA-256 content-addressed step chains, **fork any recorded run at step `N`** to test an alternate strategy or model, compare branches side by side (outcome shift, token savings, latency delta, divergence index), and export **single-file, secret-redacted `.agentcast.html`** interactive replays that work offline anywhere.

---

## Features

- **Content-Addressed Flight Recorder (`src/core/recorder.js`)**
  - Ordered SHA-256 hash-chained step events: `prompt`, `thought`, `tool_call`, `tool_result`, `file_patch`, `test_run`, `error`, `decision`
  - Tracks canonical `contentHash`, `prevHash`, `stepHash`, token usage, latency (`ms`), unified diff stats, exit codes, and model metadata
  - Built-in tamper detection (`verifyFlightIntegrity`) and local content-addressed object store (`.agent-blackbox/`)
- **Automatic Secret Redactor (`src/core/redactor.js`)**
  - Scrubs OpenAI (`sk-*`), Anthropic (`sk-ant-*`), GitHub (`ghp_*`, `gho_*`, `github_pat_*`), AWS keys (`AKIA*`, `aws_secret_access_key`), Slack tokens, Google/Stripe keys, Bearer tokens, JWTs, URL credentials, PEM private keys, `.env` assignments, JSON secret fields, and emails
  - Runs automatically and strictly verifies zero residual matches **before** generating any `.agentcast.html`
- **Time-Forking & Branch Diff (`src/core/forker.js`)**
  - Fork any branch at step index `N` while preserving exact prefix hash lineage (`forkPoint`, `forkBaseHash`)
  - Side-by-side comparison metrics: outcome shift (`FAIL -> PASS`), token & latency savings `%`, estimated cost delta, step divergence table, touched file delta
- **Zero-CDN `.agentcast.html` Exporter v2.0 (`src/core/exporter.js`, `src/core/player-template.js`, `src/core/stats.js`)**
  - Single self-contained HTML file with Play/Pause/Scrub timeline, `1x/2x/4x` speed, clickable token & latency SVG sparkline, **SVG Latency Waterfall & Flamegraph (`W`)**, **Side-by-Side Unified Patch Diff (`D`)**, `flight_stats` strip (P50/P95 step latency, tool call frequency, max fork depth, redaction hits), SHA-256 hash inspector, redaction audit modal, and keyboard shortcuts (`Space`, `Left`/`Right`, `1`/`2`/`4`, `W`, `D`, `T`, `R`)
  - Fully backwards-compatible with single-branch flights (Waterfall & `flight_stats` always enabled)
  - Styled with Cursor's sleek dark editor palette (default) and a 1-click toggle to Cursor's warm-cream editorial light theme (`DESIGN.md`)
- **Multi-Format Importers, Streaming JSONL & Realistic Demos (`src/core/importers.js`, `src/demo/flights.js`)**
  - Auto-detects generic JSONL, OpenAI Chat/Responses tool logs, and Claude/Anthropic `tool_use` / `tool_result` transcripts
  - Streaming line-by-line importer (`importJsonlStream`) with bounded format-detection buffering, UTF-8 BOM/CRLF support, `skipInvalidLines`, `maxLines`, and `onStep` hooks
  - Ships 2 built-in multi-branch demo flights:
    1. `auth-refresh-race-debug` — Naive retry loop (`FAIL`) vs forked single-flight Promise mutex (`PASS`)
    2. `sql-nplus1-refactor` — `Promise.all` pool exhaustion (`FAIL`) vs forked batched `ANY($1)` query (`PASS`)
- **OpenTelemetry OTLP/JSON Trace Bridge (`src/core/otlp.js`)**
  - Losslessly exports multi-branch flights to standard OTLP/JSON (`resourceSpans -> scopeSpans -> spans`) with GenAI semantic attributes, nanosecond timestamps, `file_patch`/`exception` events, and mandatory secret redaction
  - Imports both `agent-blackbox`-exported multi-branch OTLP traces and third-party OpenTelemetry GenAI spans (also auto-detected by `importJsonlTranscript`)
- **Automated Anomaly & Regression Detector (`src/core/anomalies.js`)**
  - Deterministic checks for `repeated_tool_loop`, `token_spike`, `latency_spike`, `cost_regression`, `error_cascade`, `excessive_retries`, `empty_or_stalled_step`, and `unredacted_secret_exposure`
  - Computes severity breakdown, actionable recommendations, and overall `healthScore` (`0–100`)
- **Multi-Trace Comparison, Pareto Frontier, CI Regression Gate & Zero-CDN HTML Report (`src/core/multi_compare.js`, `src/core/report_exporter.js`)**
  - Compares `2..N` flights across outcome, health score, tokens, estimated USD cost, P50/P95 latency, tool call matrix, and baseline deltas (incl. `costDeltaPct`)
  - CI regression gate (`evaluateRegressionGate` + `formatCompareSummaryMarkdown`): fails non-zero on `--fail-on-cost-pct`, `--fail-on-latency-pct`, and `--fail-on-health-drop`, and emits `$GITHUB_STEP_SUMMARY`-ready Markdown via `--summary-md <file|->`
  - Computes non-dominated **Cost-vs-Latency Pareto frontier** (`computeParetoFrontier`, `buildBranchScatterPoints`) across all branches, active branches, and passing branches
  - Exports single-file, redacted, zero-CDN interactive `.html` observability reports (v3.1) with interactive Pareto SVG scatter chart, scope toggles (`All Branches` / `Active Only` / `Pass Only`), inline SVG bar/severity charts, and filterable anomaly tables
- **OTLP/HTTP Loopback Receiver Dry-Run Mode (`src/core/otlp_receiver.js`)**
  - `node src/cli.js otlp-serve --port 4318` binds strictly to loopback (`127.0.0.1`/`localhost`/`::1`, refusing non-loopback hosts unless `--allow-non-loopback` is passed)
  - Accepts `POST /v1/traces` (`application/json`, `415` on protobuf), enforces hard body byte cap (`413`), scrubs secrets strictly before accepting (`422` on residual secrets), exposes `/health` & `/v1/receipts`, and defaults to `dry-run` (zero disk writes unless `--persist` is set)
- **Local Workbench Server & CLI (`src/server.js`, `src/cli.js`, `public/`)**
  - Pure `node:http` REST API + zero-CDN SPA workbench to browse flights, record steps live, import JSONL, fork at any step, inspect redactions, and export `.agentcast.html`

---

## Quick Start

Requires **Node.js >= 20** (zero `npm install` needed).

```bash
# 1. Seed built-in multi-branch demos & export standalone HTML replays
node src/cli.js demo --export artifacts

# 2. Launch the local Flight Recorder Workbench (http://127.0.0.1:4747)
node src/cli.js serve

# 3. Verify integrity & inspect flight_stats (P50/P95 latency, tool frequency, fork depth)
node src/cli.js verify auth-refresh-race-debug
node src/cli.js stats auth-refresh-race-debug

# 4. Fork an existing flight at step #6
node src/cli.js fork auth-refresh-race-debug --at 6 --name "Branch C · Epoch Guard" --inject-json '{"type":"decision","title":"Add generation epoch","content":"Guard stale refresh writes"}'

# 5. Export any flight to a redacted, offline .agentcast.html replay
node src/cli.js export auth-refresh-race-debug --out artifacts/my-flight.agentcast.html

# 6. Scrub secrets directly from a transcript file
node src/cli.js redact raw-session.jsonl --out safe-session.jsonl

# 7. v3.2 OpenTelemetry OTLP bridge, loopback receiver, anomaly audit, CI regression gate & HTML report
node src/cli.js export-otlp auth-refresh-race-debug --out artifacts/auth-refresh-demo.otlp.json
node src/cli.js import-otlp artifacts/auth-refresh-demo.otlp.json --id imported-otlp
node src/cli.js otlp-serve --port 4318
node src/cli.js anomalies auth-refresh-race-debug --fail-on-critical
node src/cli.js compare-multi auth-refresh-race-debug sql-nplus1-refactor --baseline sql-nplus1-refactor --fail-on-cost-pct 15 --fail-on-latency-pct 20 --fail-on-health-drop 10 --summary-md summary.md
node src/cli.js report auth-refresh-race-debug sql-nplus1-refactor --out artifacts/multi-flight-report.html
```

---

## Sample Artifacts

Pre-generated, verified zero-CDN offline replays live in [`artifacts/`](./artifacts/):

- [`artifacts/auth-refresh-demo.agentcast.html`](./artifacts/auth-refresh-demo.agentcast.html) — Multi-branch OAuth2 concurrent refresh race trace (secrets scrubbed pre-export)
- [`artifacts/sql-nplus1-demo.agentcast.html`](./artifacts/sql-nplus1-demo.agentcast.html) — Multi-branch PostgreSQL N+1 refactor trace (`101 -> 3` SQL queries)
- [`artifacts/multi-flight-report.html`](./artifacts/multi-flight-report.html) — v3.1 multi-flight report with Cost-vs-Latency Pareto SVG scatter frontier (`38.3 KB`, 4 demo branches, 11 secrets scrubbed)
- [`artifacts/auth-refresh-demo.otlp.json`](./artifacts/auth-refresh-demo.otlp.json) — Redacted OpenTelemetry OTLP/JSON export (`23` spans, `119.0 KB`)

Verify embedded JS syntax, zero external URLs, and zero residual secrets:

```bash
npm run check
npm test
npm run verify:export
node scripts/bench.mjs
node scripts/bench-trace.mjs --lines 5000 --format generic
```

### Hardening & Benchmark

- **Atomic writes & corruption recovery**: `FlightStore` and `writeAgentcastFile` write via temp file + rename (`atomicWriteFileSync`); `listFlights({ includeWarnings: true })` skips truncated/corrupt JSON files cleanly.
- **Path & input safety**: Rejects path-traversal/Windows-reserved flight IDs, validates 64-hex SHA-256 object hashes, enforces `path.sep` static root checks, handles malformed URL encoding (`400`), returns `413` on oversized bodies, validates `fork` `atStep` strictly (no `true -> 1` coercion), and adds `X-Content-Type-Options: nosniff`.
- **Resilient JSONL imports**: Supports UTF-8 BOM, optional `{ skipInvalidLines: true }` for truncated transcripts, and true streaming line-by-line ingestion via `importJsonlStream`.
- **Measured throughput (`node scripts/bench.mjs`, 500 steps)**: ~`17,659 steps/s` record, `4.18 ms` SHA-256 chain verify, `20.71 ms` 500-secret redaction, `3.69 ms` `.agentcast.html` export.
- **Streaming trace benchmark (`node scripts/bench-trace.mjs --lines 5000`)**: `4,637 lines/s` (`1.18 MB/s`, `8.87 MB` heap delta, `72 MB` RSS) ingest, `131,001 steps/s` SHA-256 verify, `200` secrets scrubbed (`161.15 ms`), `4`-branch Pareto frontier (`9.03 ms`).
- **Automated suite**: `83/83` `node --test` tests passing (Node 20 & 24 CI green).

---

## Architecture

```
src/
  index.js                 Public ESM library exports
  cli.js                   CLI: record | fork | export | redact | serve | demo | list | verify | stats | export-otlp | import-otlp | otlp-serve | anomalies | compare-multi | report
  server.js                Zero-dependency HTTP REST API + static UI server
  core/
    redactor.js            16-rule secret scrubber + residual scanner
    recorder.js            SHA-256 content-addressed step chain & FlightStore
    forker.js              Time-forking engine & branch comparison diff analyzer
    stats.js               flight_stats & waterfall span analytics (P50/P95, fork depth, tools)
    otlp.js                OpenTelemetry OTLP/JSON importer/exporter (GenAI attrs, redacted)
    otlp_receiver.js       Loopback OTLP/HTTP JSON receiver (dry-run default, size & secret guards)
    anomalies.js           Loop, spike, error-cascade, cost-regression & secret detector
    multi_compare.js       2..N flight comparison matrix, USD cost model & ranking scorecard
    report_exporter.js     Zero-CDN single-file interactive HTML flight report exporter
    importers.js           Generic JSONL / OpenAI / Claude / OTLP log auto-importer
    player-template.js     Zero-CDN standalone .agentcast.html player template
    exporter.js            Safe JSON escaping, strict redaction & HTML bundler
  demo/
    flights.js             Two realistic multi-branch demo flights
public/                    Local workbench SPA (Cursor dark editor + warm light editorial)
tests/                     node:test suite (redactor, recorder, forker, importers, exporter, HTTP API)
scripts/
  bench.mjs                Core pipeline benchmark (record/verify/redact/export)
  bench-trace.mjs          v3.1 JSONL streaming ingest & Pareto throughput benchmark
  verify_export.mjs        Validates 0 CDNs, 0 residual secrets & node --check on inline player JS
  screenshot.py            Playwright 1440x900 visual QA capture
```

---

## License

[MIT](./LICENSE)
