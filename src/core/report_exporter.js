/**
 * Zero-CDN Single-File HTML Flight Report Exporter (v3.0).
 * Compiles 1..N recorded flights into an interactive executive observability report
 * with comparative SVG charts, anomaly severity distribution, filterable findings,
 * tool matrix, and secret-redaction guarantees.
 */

import { atomicWriteFileSync, computeBranchMetrics } from './recorder.js';
import { redactFlight, scanSecrets } from './redactor.js';
import { safeJsonForScript } from './exporter.js';
import { detectAnomalies } from './anomalies.js';
import { computeFlightStats } from './stats.js';
import {
  compareMultipleFlights,
  estimateBranchCostUsd,
  computeParetoFrontier,
  buildBranchScatterPoints
} from './multi_compare.js';

function escapeHtmlAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildSingleFlightSummary(flight, redactionReport, anomalyThresholds) {
  const branch = flight.branches.find((b) => b.id === flight.activeBranchId) || flight.branches[0];
  const metrics = branch.metrics || computeBranchMetrics(branch.steps || []);
  const stats = computeFlightStats(flight, redactionReport);
  const anomalies = detectAnomalies(flight, { thresholds: anomalyThresholds });
  const estimatedCostUsd = estimateBranchCostUsd(metrics, branch.model || flight.model);

  return {
    flightId: flight.id,
    title: flight.title,
    repo: flight.repo || '',
    agent: flight.agent || '',
    branchId: branch.id,
    branchName: branch.name || branch.label || branch.id,
    model: branch.model || flight.model || 'unknown-model',
    branchCount: flight.branches.length,
    maxForkDepth: stats.maxForkDepth,
    outcome: metrics.outcome,
    stepCount: metrics.stepCount,
    inputTokens: metrics.inputTokens,
    outputTokens: metrics.outputTokens,
    totalTokens: metrics.totalTokens,
    totalLatencyMs: metrics.totalLatencyMs,
    p50LatencyMs: stats.p50LatencyMs,
    p95LatencyMs: stats.p95LatencyMs,
    additions: metrics.additions,
    deletions: metrics.deletions,
    touchedFilesCount: (metrics.touchedFiles || []).length,
    errorCount: metrics.errorCount,
    testRuns: metrics.testRuns,
    testsPassed: metrics.testsPassed,
    estimatedCostUsd,
    redactionHits: stats.redactionHits,
    toolCounts: stats.toolCounts,
    toolCallsTotal: stats.toolCallsTotal,
    anomalyCount: anomalies.totalAnomalies,
    anomaliesBySeverity: anomalies.bySeverity,
    healthScore: anomalies.healthScore,
    anomalyStatus: anomalies.status,
    findings: anomalies.findings,
    isBaseline: true,
    deltasVsBaseline: { steps: 0, tokens: 0, tokenDeltaPct: 0, latencyMs: 0, latencyDeltaPct: 0, costUsd: 0, healthScore: 0 }
  };
}

/**
 * Generates a self-contained, zero-CDN, redacted HTML Flight Report for 1..N flights.
 *
 * @param {object|Array<object>} flightsInput Single flight or array of flights.
 * @param {object} [options]
 * @param {string} [options.title]
 * @param {string} [options.defaultTheme='dark'] 'dark' | 'light'
 * @param {boolean} [options.strictVerify=true]
 * @param {string} [options.baselineId]
 * @param {object} [options.anomalyThresholds]
 * @param {string[]} [options.extraRedactPatterns]
 */
export function exportFlightReportHtml(flightsInput, options = {}) {
  const rawList = Array.isArray(flightsInput) ? flightsInput : [flightsInput];
  if (rawList.length === 0 || rawList.some((f) => !f || !Array.isArray(f.branches) || f.branches.length === 0)) {
    throw new Error('exportFlightReportHtml requires at least one valid flight with branches.');
  }

  // Always redact every flight before report generation
  const scrubbedFlights = [];
  let totalRedactions = 0;
  const redactionsByRule = {};
  for (const rawFlight of rawList) {
    const { flight, report } = redactFlight(rawFlight, { extraPatterns: options.extraRedactPatterns });
    if (options.strictVerify !== false) {
      const scan = scanSecrets(JSON.stringify(flight));
      if (!scan.clean) {
        throw new Error(`Report redaction verification failed for ${flight.id}: ${scan.matches.map((m) => m.ruleId).join(', ')}`);
      }
    }
    totalRedactions += report.totalRedactions;
    for (const [k, v] of Object.entries(report.countsByRule || {})) {
      redactionsByRule[k] = (redactionsByRule[k] || 0) + v;
    }
    for (const branch of flight.branches) {
      branch.metrics = computeBranchMetrics(branch.steps || []);
    }
    scrubbedFlights.push({ flight, report });
  }

  const flights = scrubbedFlights.map((x) => x.flight);
  let comparison;
  if (flights.length >= 2) {
    comparison = compareMultipleFlights(flights, {
      baselineId: options.baselineId,
      anomalyThresholds: options.anomalyThresholds
    });
  } else {
    const singleRow = buildSingleFlightSummary(scrubbedFlights[0].flight, scrubbedFlights[0].report, options.anomalyThresholds);
    const toolMatrix = Object.entries(singleRow.toolCounts || {})
      .sort((a, b) => b[1] - a[1])
      .map(([tool, count]) => ({ tool, countsByFlight: { [singleRow.flightId]: count }, total: count }));
    const branchPoints = buildBranchScatterPoints([scrubbedFlights[0].flight], { [singleRow.flightId]: singleRow.healthScore });
    const activePoints = branchPoints.filter((p) => p.isActive);
    const paretoAll = computeParetoFrontier(branchPoints, { xKey: 'totalLatencyMs', yKey: 'estimatedCostUsd' });
    const paretoActive = computeParetoFrontier(activePoints, { xKey: 'totalLatencyMs', yKey: 'estimatedCostUsd' });
    const paretoPass = computeParetoFrontier(branchPoints, { xKey: 'totalLatencyMs', yKey: 'estimatedCostUsd', passOnly: true });
    comparison = {
      schema: 'agent-blackbox.multi-compare/3.1',
      generatedAt: new Date().toISOString(),
      flightCount: 1,
      baselineFlightId: singleRow.flightId,
      winners: {
        overall: singleRow.flightId,
        lowestTokens: singleRow.flightId,
        lowestLatency: singleRow.flightId,
        lowestCost: singleRow.flightId,
        highestHealth: singleRow.flightId
      },
      ranking: [
        {
          rank: 1,
          flightId: singleRow.flightId,
          title: singleRow.title,
          outcome: singleRow.outcome,
          healthScore: singleRow.healthScore,
          totalTokens: singleRow.totalTokens,
          totalLatencyMs: singleRow.totalLatencyMs,
          estimatedCostUsd: singleRow.estimatedCostUsd
        }
      ],
      aggregateAnomalies: {
        total: singleRow.anomalyCount,
        critical: singleRow.anomaliesBySeverity.critical || 0,
        high: singleRow.anomaliesBySeverity.high || 0,
        medium: singleRow.anomaliesBySeverity.medium || 0,
        low: singleRow.anomaliesBySeverity.low || 0
      },
      toolMatrix,
      branchPoints,
      pareto: {
        xKey: 'totalLatencyMs',
        yKey: 'estimatedCostUsd',
        allBranchIds: paretoAll.ids,
        activeBranchIds: paretoActive.ids,
        passBranchIds: paretoPass.ids
      },
      rows: [singleRow]
    };
  }

  const allFindings = [];
  for (const row of comparison.rows) {
    for (const f of row.findings || []) {
      allFindings.push({ ...f, flightId: row.flightId, flightTitle: row.title });
    }
  }
  const sevOrder = { critical: 0, high: 1, medium: 2, low: 3 };
  allFindings.sort((a, b) => (sevOrder[a.severity] ?? 9) - (sevOrder[b.severity] ?? 9));

  const title = options.title || (flights.length === 1 ? `${flights[0].title} — Flight Report` : `Multi-Flight Comparison Report (${flights.length} flights)`);
  const theme = options.defaultTheme === 'light' ? 'light' : 'dark';
  const payload = {
    schema: 'agent-blackbox.report/3.1',
    title,
    generatedAt: new Date().toISOString(),
    defaultTheme: theme,
    redactionSummary: { totalRedactions, countsByRule: redactionsByRule },
    comparison,
    findings: allFindings
  };

  const payloadJson = safeJsonForScript(payload);
  const html = `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtmlAttr(title)} — agent-blackbox</title>
<style>
  :root {
    --orange: #f54e00;
    --tl-thinking: #dfa88f;
    --tl-grep: #9fc9a2;
    --tl-read: #9fbbe0;
    --tl-edit: #c0a8dd;
    --tl-done: #c08532;
    --success: #1f8a65;
    --error: #cf2d56;
    --font-sans: "Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
    --font-mono: "JetBrains Mono", "Cascadia Code", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --r-sm: 6px;
    --r-md: 8px;
    --r-lg: 12px;
    --pill: 9999px;
  }
  html[data-theme="dark"] {
    --canvas: #11110f; --canvas-soft: #161614; --card: #1b1b18; --card-hover: #22221e;
    --surface-strong: #272722; --ink: #f2f1ec; --body: #b8b5ab; --muted: #868277;
    --hairline: #2a2a25; --hairline-strong: #3a3933;
    --pass-bg: rgba(31,138,101,0.18); --pass-ink: #4ade80;
    --fail-bg: rgba(207,45,86,0.18); --fail-ink: #fb7185;
    --warn-bg: rgba(192,133,50,0.20); --warn-ink: #e8b566;
    --chart-grid: #242420;
  }
  html[data-theme="light"] {
    --canvas: #f7f7f4; --canvas-soft: #fafaf7; --card: #ffffff; --card-hover: #f2f1ec;
    --surface-strong: #e6e5e0; --ink: #26251e; --body: #5a5852; --muted: #807d72;
    --hairline: #e6e5e0; --hairline-strong: #cfcdc4;
    --pass-bg: rgba(31,138,101,0.14); --pass-ink: #156d4e;
    --fail-bg: rgba(207,45,86,0.13); --fail-ink: #a31c3f;
    --warn-bg: rgba(192,133,50,0.16); --warn-ink: #8a5912;
    --chart-grid: #efeee8;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--canvas); color: var(--ink); font-family: var(--font-sans); font-size: 13.5px; line-height: 1.5; }
  .shell { max-width: 1380px; margin: 0 auto; padding: 18px 20px 36px; display: flex; flex-direction: column; gap: 14px; }
  .topbar { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 14px 18px; background: var(--card); border: 1px solid var(--hairline); border-radius: var(--r-lg); flex-wrap: wrap; }
  .brand { display: flex; align-items: center; gap: 12px; }
  .mark { width: 32px; height: 32px; border-radius: var(--r-md); background: var(--orange); color: #fff; display: grid; place-items: center; font-family: var(--font-mono); font-weight: 700; font-size: 13px; }
  h1 { margin: 0; font-size: 20px; font-weight: 500; letter-spacing: -0.02em; }
  .sub { font-family: var(--font-mono); font-size: 11.5px; color: var(--muted); margin-top: 2px; }
  .actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .btn { height: 32px; padding: 0 12px; border-radius: var(--r-md); border: 1px solid var(--hairline-strong); background: var(--canvas-soft); color: var(--ink); font-size: 12px; font-weight: 500; cursor: pointer; }
  .btn:hover { background: var(--card-hover); }
  .btn.active { background: var(--orange); border-color: var(--orange); color: #fff; }
  .kpis { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; }
  .kpi { background: var(--card); border: 1px solid var(--hairline); border-radius: var(--r-lg); padding: 13px 15px; }
  .k-lbl { font-size: 10px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
  .k-val { font-family: var(--font-mono); font-size: 22px; font-weight: 500; margin-top: 3px; }
  .k-sub { font-family: var(--font-mono); font-size: 11px; color: var(--muted); margin-top: 2px; }
  .good { color: var(--pass-ink); } .bad { color: var(--fail-ink); } .warn { color: var(--warn-ink); }
  .grid-2 { display: grid; grid-template-columns: 1.4fr 1fr; gap: 14px; }
  .card { background: var(--card); border: 1px solid var(--hairline); border-radius: var(--r-lg); overflow: hidden; }
  .card-head { padding: 10px 14px; border-bottom: 1px solid var(--hairline); background: var(--canvas-soft); display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .card-title { font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
  .card-body { padding: 14px; }
  svg.chart { width: 100%; display: block; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th { text-align: left; padding: 9px 12px; font-size: 10px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); background: var(--canvas-soft); border-bottom: 1px solid var(--hairline); }
  td { padding: 9px 12px; border-bottom: 1px solid var(--hairline); vertical-align: top; }
  tr:last-child td { border-bottom: 0; }
  .mono { font-family: var(--font-mono); }
  .pill { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: var(--pill); font-family: var(--font-mono); font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; }
  .pill.pass, .pill.healthy { background: var(--pass-bg); color: var(--pass-ink); }
  .pill.fail, .pill.critical, .pill.error { background: var(--fail-bg); color: var(--fail-ink); }
  .pill.high, .pill.warning, .pill.medium, .pill.advisory { background: var(--warn-bg); color: var(--warn-ink); }
  .pill.low { background: var(--surface-strong); color: var(--body); }
  .pill.winner { background: rgba(245,78,0,0.16); color: var(--orange); }
  .filter-bar { display: flex; gap: 6px; flex-wrap: wrap; }
  .pareto-wrap { position: relative; }
  .pareto-tip { position: fixed; z-index: 50; max-width: 280px; padding: 9px 11px; border-radius: var(--r-md); background: var(--surface-strong); border: 1px solid var(--hairline-strong); color: var(--ink); font-size: 11.5px; line-height: 1.45; box-shadow: 0 10px 28px rgba(0,0,0,0.34); pointer-events: none; display: none; }
  .pareto-legend { display: flex; gap: 14px; flex-wrap: wrap; align-items: center; margin-top: 8px; font-family: var(--font-mono); font-size: 10.5px; color: var(--muted); }
  .pareto-legend .dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 5px; vertical-align: -1px; }
  .pareto-node { cursor: pointer; outline: none; }
  .pareto-node:focus circle.core { stroke: var(--orange); stroke-width: 2.5; }
  .foot { display: flex; justify-content: space-between; font-family: var(--font-mono); font-size: 11px; color: var(--muted); padding-top: 6px; flex-wrap: wrap; gap: 8px; }
  .empty { color: var(--muted); font-size: 12.5px; padding: 12px 0; }
  @media (max-width: 1024px) {
    .kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .grid-2 { grid-template-columns: 1fr; }
  }
  @media (max-width: 640px) {
    .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
</style>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="brand">
      <div class="mark">AB</div>
      <div>
        <h1 id="report-title">${escapeHtmlAttr(title)}</h1>
        <div class="sub" id="report-meta"></div>
      </div>
    </div>
    <div class="actions">
      <span class="pill pass" id="redaction-pill"></span>
      <button class="btn" id="theme-btn" type="button">Theme</button>
    </div>
  </header>

  <section class="kpis" id="kpi-strip"></section>

  <section class="grid-2">
    <div class="card">
      <div class="card-head">
        <span class="card-title">Comparative Telemetry</span>
        <div class="filter-bar" id="metric-tabs">
          <button class="btn active" data-metric="totalTokens" type="button">Tokens</button>
          <button class="btn" data-metric="totalLatencyMs" type="button">Latency</button>
          <button class="btn" data-metric="estimatedCostUsd" type="button">Est. Cost</button>
          <button class="btn" data-metric="healthScore" type="button">Health</button>
        </div>
      </div>
      <div class="card-body">
        <svg class="chart" id="bar-chart" viewBox="0 0 680 220" role="img" aria-label="Comparative flight metrics chart"></svg>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <span class="card-title">Anomaly Severity Distribution</span>
        <span class="card-title mono" id="anom-total-label"></span>
      </div>
      <div class="card-body">
        <svg class="chart" id="sev-chart" viewBox="0 0 440 220" role="img" aria-label="Anomaly severity distribution"></svg>
      </div>
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <span class="card-title">Cost vs. Latency Pareto Frontier</span>
      <div class="filter-bar" id="pareto-tabs">
        <button class="btn active" data-scope="all" type="button">All Branches</button>
        <button class="btn" data-scope="active" type="button">Active Only</button>
        <button class="btn" data-scope="pass" type="button">Pass Only</button>
      </div>
    </div>
    <div class="card-body pareto-wrap">
      <svg class="chart" id="pareto-chart" viewBox="0 0 920 300" role="img" aria-label="Cost versus latency Pareto frontier scatter chart"></svg>
      <div class="pareto-legend">
        <span><span class="dot" style="background:#f54e00"></span>Pareto-optimal frontier (lower cost &amp; latency)</span>
        <span><span class="dot" style="background:var(--pass-ink)"></span>Pass</span>
        <span><span class="dot" style="background:var(--fail-ink)"></span>Fail</span>
        <span>Bubble size = total tokens · Dashed line = non-dominated frontier</span>
      </div>
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <span class="card-title">Multi-Trace Comparison Matrix</span>
      <span class="card-title mono" id="baseline-label"></span>
    </div>
    <div style="overflow-x:auto">
      <table>
        <thead>
          <tr>
            <th>Rank</th>
            <th>Flight / Branch</th>
            <th>Outcome</th>
            <th>Health</th>
            <th>Tokens</th>
            <th>Latency (P50 / P95)</th>
            <th>Est. Cost</th>
            <th>Anomalies</th>
          </tr>
        </thead>
        <tbody id="matrix-body"></tbody>
      </table>
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <span class="card-title">Automated Anomaly &amp; Regression Findings</span>
      <div class="filter-bar" id="sev-filters">
        <button class="btn active" data-sev="all" type="button">All</button>
        <button class="btn" data-sev="critical" type="button">Critical</button>
        <button class="btn" data-sev="high" type="button">High</button>
        <button class="btn" data-sev="medium" type="button">Medium</button>
        <button class="btn" data-sev="low" type="button">Low</button>
      </div>
    </div>
    <div style="overflow-x:auto">
      <table>
        <thead>
          <tr>
            <th style="width:92px">Severity</th>
            <th style="width:165px">Code</th>
            <th>Flight / Step</th>
            <th>Finding &amp; Recommendation</th>
          </tr>
        </thead>
        <tbody id="findings-body"></tbody>
      </table>
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <span class="card-title">Tool Call Usage Matrix</span>
      <span class="card-title mono" id="tool-count-label"></span>
    </div>
    <div style="overflow-x:auto" id="tool-matrix-wrap"></div>
  </section>

  <footer class="foot">
    <span>agent-blackbox v3.1 · zero-CDN offline observability report</span>
    <span id="generated-at"></span>
  </footer>
</div>
<div class="pareto-tip" id="pareto-tip" role="status" aria-live="polite"></div>

<script id="report-data" type="application/json">${payloadJson}</script>
<script>
(function () {
  const data = JSON.parse(document.getElementById('report-data').textContent || '{}');
  const cmp = data.comparison || { rows: [], aggregateAnomalies: {}, toolMatrix: [], winners: {} };
  const rows = cmp.rows || [];
  const findings = data.findings || [];
  const state = { metric: 'totalTokens', severity: 'all', paretoScope: 'all' };
  const branchPoints = cmp.branchPoints || [];
  const paretoMeta = cmp.pareto || {};

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtNum(n) { return Number(n || 0).toLocaleString('en-US'); }
  function fmtMs(ms) {
    const v = Number(ms || 0);
    return v >= 1000 ? (v / 1000).toFixed(2) + 's' : Math.round(v) + 'ms';
  }
  function fmtMetric(key, val) {
    if (key === 'totalLatencyMs') return fmtMs(val);
    if (key === 'estimatedCostUsd') return '$' + Number(val || 0).toFixed(4);
    if (key === 'healthScore') return Math.round(val || 0) + '/100';
    return fmtNum(val);
  }

  function renderHeaderAndKpis() {
    document.getElementById('report-meta').textContent =
      rows.length + ' flight(s) · baseline: ' + (cmp.baselineFlightId || '-') + ' · schema ' + (data.schema || '3.0');
    const red = (data.redactionSummary && data.redactionSummary.totalRedactions) || 0;
    document.getElementById('redaction-pill').textContent = red + ' secrets scrubbed';
    document.getElementById('generated-at').textContent = 'generated ' + (data.generatedAt || '');
    document.getElementById('baseline-label').textContent = 'overall winner: ' + (cmp.winners && cmp.winners.overall || '-');

    const totalTok = rows.reduce((a, r) => a + (r.totalTokens || 0), 0);
    const totalCost = rows.reduce((a, r) => a + (r.estimatedCostUsd || 0), 0);
    const avgHealth = rows.length ? Math.round(rows.reduce((a, r) => a + (r.healthScore || 0), 0) / rows.length) : 100;
    const passCount = rows.filter((r) => r.outcome === 'pass').length;
    const agg = cmp.aggregateAnomalies || {};

    document.getElementById('kpi-strip').innerHTML = [
      '<div class="kpi"><div class="k-lbl">Flights Passing</div><div class="k-val good">' + passCount + ' / ' + rows.length + '</div><div class="k-sub">active branches</div></div>',
      '<div class="kpi"><div class="k-lbl">Avg Health Score</div><div class="k-val ' + (avgHealth >= 85 ? 'good' : avgHealth >= 60 ? 'warn' : 'bad') + '">' + avgHealth + '/100</div><div class="k-sub">deterministic audit</div></div>',
      '<div class="kpi"><div class="k-lbl">Total Tokens</div><div class="k-val">' + fmtNum(totalTok) + '</div><div class="k-sub">across compared runs</div></div>',
      '<div class="kpi"><div class="k-lbl">Total Est. Cost</div><div class="k-val">$' + totalCost.toFixed(4) + '</div><div class="k-sub">model-weighted USD</div></div>',
      '<div class="kpi"><div class="k-lbl">Anomalies Found</div><div class="k-val ' + ((agg.critical || 0) > 0 ? 'bad' : (agg.total || 0) > 0 ? 'warn' : 'good') + '">' + fmtNum(agg.total || 0) + '</div><div class="k-sub">' + (agg.critical || 0) + ' crit · ' + (agg.high || 0) + ' high</div></div>'
    ].join('');
  }

  function renderBarChart() {
    const svg = document.getElementById('bar-chart');
    const metric = state.metric;
    const maxVal = Math.max(metric === 'healthScore' ? 100 : 1e-6, ...rows.map((r) => Number(r[metric] || 0)));
    const rowH = 38;
    const padTop = 18;
    const labelW = 190;
    const plotW = 390;
    const h = Math.max(160, padTop + rows.length * rowH + 22);
    svg.setAttribute('viewBox', '0 0 680 ' + h);

    const grid = [0, 0.5, 1].map((t) => {
      const x = labelW + t * plotW;
      return '<line x1="' + x + '" y1="8" x2="' + x + '" y2="' + (h - 14) + '" stroke="var(--chart-grid)" stroke-width="1"></line>';
    }).join('');

    const bars = rows.map((r, i) => {
      const val = Number(r[metric] || 0);
      const y = padTop + i * rowH;
      const bw = Math.max(4, (val / maxVal) * plotW);
      const isWinner =
        (metric === 'totalTokens' && cmp.winners.lowestTokens === r.flightId) ||
        (metric === 'totalLatencyMs' && cmp.winners.lowestLatency === r.flightId) ||
        (metric === 'estimatedCostUsd' && cmp.winners.lowestCost === r.flightId) ||
        (metric === 'healthScore' && cmp.winners.highestHealth === r.flightId);
      const fill = isWinner ? '#f54e00' : (metric === 'healthScore' ? '#9fc9a2' : '#9fbbe0');
      const shortId = String(r.flightId).slice(0, 24);
      return '<g>' +
        '<text x="4" y="' + (y + 17) + '" fill="var(--ink)" font-size="11.5" font-family="var(--font-mono)">' + esc(shortId) + '</text>' +
        '<rect x="' + labelW + '" y="' + (y + 5) + '" width="' + bw.toFixed(1) + '" height="18" rx="4" fill="' + fill + '"></rect>' +
        '<text x="' + (labelW + bw + 8).toFixed(1) + '" y="' + (y + 18) + '" fill="var(--body)" font-size="11" font-family="var(--font-mono)">' + esc(fmtMetric(metric, val)) + (isWinner ? ' *' : '') + '</text>' +
      '</g>';
    }).join('');
    svg.innerHTML = grid + bars;
  }

  function renderSeverityChart() {
    const svg = document.getElementById('sev-chart');
    const agg = cmp.aggregateAnomalies || {};
    document.getElementById('anom-total-label').textContent = fmtNum(agg.total || 0) + ' total';
    const items = [
      { key: 'critical', label: 'CRITICAL', count: agg.critical || 0, color: '#cf2d56' },
      { key: 'high', label: 'HIGH', count: agg.high || 0, color: '#f54e00' },
      { key: 'medium', label: 'MEDIUM', count: agg.medium || 0, color: '#c08532' },
      { key: 'low', label: 'LOW', count: agg.low || 0, color: '#9fbbe0' }
    ];
    const maxC = Math.max(1, ...items.map((x) => x.count));
    const bars = items.map((it, i) => {
      const y = 26 + i * 44;
      const w = (it.count / maxC) * 260;
      return '<g>' +
        '<text x="6" y="' + (y + 16) + '" fill="var(--muted)" font-size="10.5" font-weight="600" font-family="var(--font-mono)">' + it.label + '</text>' +
        '<rect x="90" y="' + (y + 3) + '" width="260" height="20" rx="5" fill="var(--canvas-soft)"></rect>' +
        '<rect x="90" y="' + (y + 3) + '" width="' + Math.max(it.count > 0 ? 8 : 0, w).toFixed(1) + '" height="20" rx="5" fill="' + it.color + '"></rect>' +
        '<text x="364" y="' + (y + 17) + '" fill="var(--ink)" font-size="12" font-family="var(--font-mono)">' + fmtNum(it.count) + '</text>' +
      '</g>';
    }).join('');
    svg.innerHTML = bars;
  }

  function renderParetoChart() {
    const svg = document.getElementById('pareto-chart');
    const tip = document.getElementById('pareto-tip');
    if (!svg) return;
    const scope = state.paretoScope;
    const pts = branchPoints.filter((p) => {
      if (scope === 'active') return p.isActive;
      if (scope === 'pass') return p.outcome === 'pass';
      return true;
    });
    const W = 920, H = 300;
    const padL = 78, padR = 46, padT = 26, padB = 46;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);

    if (!pts.length) {
      svg.innerHTML = '<text x="460" y="150" text-anchor="middle" fill="var(--muted)" font-size="13" font-family="var(--font-mono)">No branches match this Pareto scope.</text>';
      return;
    }

    const frontierSet = new Set(
      scope === 'active'
        ? (paretoMeta.activeBranchIds || [])
        : scope === 'pass'
          ? (paretoMeta.passBranchIds || [])
          : (paretoMeta.allBranchIds || [])
    );

    const maxLat = Math.max(1000, ...pts.map((p) => Number(p.totalLatencyMs || 0)));
    const maxCost = Math.max(0.005, ...pts.map((p) => Number(p.estimatedCostUsd || 0)));
    const maxTok = Math.max(1, ...pts.map((p) => Number(p.totalTokens || 0)));
    const xMax = maxLat * 1.12;
    const yMax = maxCost * 1.16;

    const toX = (v) => padL + (Number(v || 0) / xMax) * plotW;
    const toY = (v) => padT + plotH - (Number(v || 0) / yMax) * plotH;

    let grid = '';
    for (let i = 0; i <= 4; i += 1) {
      const tx = (i / 4) * xMax;
      const gx = toX(tx);
      grid += '<line x1="' + gx.toFixed(1) + '" y1="' + padT + '" x2="' + gx.toFixed(1) + '" y2="' + (padT + plotH) + '" stroke="var(--chart-grid)" stroke-width="1"></line>';
      grid += '<text x="' + gx.toFixed(1) + '" y="' + (padT + plotH + 18) + '" text-anchor="middle" fill="var(--muted)" font-size="10.5" font-family="var(--font-mono)">' + esc(fmtMs(tx)) + '</text>';
      const ty = (i / 4) * yMax;
      const gy = toY(ty);
      grid += '<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (padL + plotW) + '" y2="' + gy.toFixed(1) + '" stroke="var(--chart-grid)" stroke-width="1"></line>';
      grid += '<text x="' + (padL - 8) + '" y="' + (gy + 3.5).toFixed(1) + '" text-anchor="end" fill="var(--muted)" font-size="10.5" font-family="var(--font-mono)">$' + ty.toFixed(3) + '</text>';
    }

    const axes =
      '<line x1="' + padL + '" y1="' + (padT + plotH) + '" x2="' + (padL + plotW) + '" y2="' + (padT + plotH) + '" stroke="var(--hairline-strong)" stroke-width="1"></line>' +
      '<line x1="' + padL + '" y1="' + padT + '" x2="' + padL + '" y2="' + (padT + plotH) + '" stroke="var(--hairline-strong)" stroke-width="1"></line>' +
      '<text x="' + (padL + plotW / 2) + '" y="' + (H - 8) + '" text-anchor="middle" fill="var(--muted)" font-size="10.5" font-weight="600" font-family="var(--font-mono)">TOTAL LATENCY (lower is better → left)</text>' +
      '<text x="16" y="' + (padT + plotH / 2) + '" text-anchor="middle" fill="var(--muted)" font-size="10.5" font-weight="600" font-family="var(--font-mono)" transform="rotate(-90 16 ' + (padT + plotH / 2) + ')">EST. COST USD</text>';

    const frontierPts = pts
      .filter((p) => frontierSet.has(p.id))
      .sort((a, b) => Number(a.totalLatencyMs) - Number(b.totalLatencyMs));

    const frontierLine = frontierPts.length >= 2
      ? '<polyline fill="none" stroke="#f54e00" stroke-width="2" stroke-dasharray="5 4" opacity="0.85" points="' +
        frontierPts.map((p) => toX(p.totalLatencyMs).toFixed(1) + ',' + toY(p.estimatedCostUsd).toFixed(1)).join(' ') +
        '"></polyline>'
      : '';

    const nodes = pts.map((p, idx) => {
      const cx = toX(p.totalLatencyMs);
      const cy = toY(p.estimatedCostUsd);
      const r = 6 + Math.sqrt(Number(p.totalTokens || 0) / maxTok) * 7;
      const isFront = frontierSet.has(p.id);
      const fill = p.outcome === 'pass' ? '#1f8a65' : (p.outcome === 'fail' ? '#cf2d56' : '#c08532');
      const shortLabel = p.flightId.replace(/-race-debug|-refactor/, '') + ' · ' + p.branchId.replace(/^branch-[a-z]-/, '');
      const anchor = cx > padL + plotW * 0.68 ? 'end' : 'start';
      const lx = anchor === 'end' ? cx - r - 6 : cx + r + 6;
      const ly = cy < padT + 18 ? cy + r + 14 : cy - (isFront ? 2 : 0);
      return '<g class="pareto-node" tabindex="0" data-idx="' + idx + '" aria-label="' + esc(shortLabel + ' ' + fmtMs(p.totalLatencyMs) + ' $' + Number(p.estimatedCostUsd).toFixed(4)) + '">' +
        (isFront ? '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + (r + 4.5).toFixed(1) + '" fill="none" stroke="#f54e00" stroke-width="2" opacity="0.9"></circle>' : '') +
        '<circle class="core" cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + r.toFixed(1) + '" fill="' + fill + '" fill-opacity="' + (isFront ? '0.92' : '0.68') + '" stroke="var(--canvas)" stroke-width="1.5"></circle>' +
        '<text x="' + lx.toFixed(1) + '" y="' + (ly + 3.5).toFixed(1) + '" text-anchor="' + anchor + '" fill="' + (isFront ? 'var(--ink)' : 'var(--body)') + '" font-size="10.5" font-weight="' + (isFront ? '600' : '400') + '" font-family="var(--font-mono)">' + esc(shortLabel) + (isFront ? ' [P]' : '') + '</text>' +
      '</g>';
    }).join('');

    svg.innerHTML = grid + axes + frontierLine + nodes;

    const showTip = (p, ev) => {
      if (!tip) return;
      const isFront = frontierSet.has(p.id);
      tip.innerHTML =
        '<strong>' + esc(p.flightId) + '</strong><br/>' +
        '<span class="mono">' + esc(p.branchId) + '</span> · ' + esc(String(p.outcome || '').toUpperCase()) + (isFront ? ' · <span style="color:#f54e00;font-weight:600">PARETO</span>' : '') + '<br/>' +
        'Model: <span class="mono">' + esc(p.model) + '</span><br/>' +
        'Latency: <span class="mono">' + esc(fmtMs(p.totalLatencyMs)) + '</span> · Cost: <span class="mono">$' + Number(p.estimatedCostUsd || 0).toFixed(5) + '</span><br/>' +
        'Tokens: <span class="mono">' + esc(fmtNum(p.totalTokens)) + '</span> · Steps: <span class="mono">' + esc(p.stepCount) + '</span>';
      tip.style.display = 'block';
      const rect = ev && ev.clientX ? { x: ev.clientX, y: ev.clientY } : null;
      if (rect) {
        const left = Math.min(window.innerWidth - 296, Math.max(12, rect.x + 14));
        const top = Math.min(window.innerHeight - 120, Math.max(12, rect.y - 14));
        tip.style.left = left + 'px';
        tip.style.top = top + 'px';
      } else {
        tip.style.left = '24px';
        tip.style.top = '24px';
      }
    };
    const hideTip = () => { if (tip) tip.style.display = 'none'; };

    svg.querySelectorAll('.pareto-node').forEach((el) => {
      const p = pts[Number(el.getAttribute('data-idx'))];
      if (!p) return;
      el.addEventListener('pointerenter', (ev) => showTip(p, ev));
      el.addEventListener('pointermove', (ev) => showTip(p, ev));
      el.addEventListener('pointerleave', hideTip);
      el.addEventListener('focus', () => showTip(p, null));
      el.addEventListener('blur', hideTip);
    });
  }

  function renderMatrix() {
    const rankMap = new Map((cmp.ranking || []).map((r) => [r.flightId, r.rank]));
    const sorted = [...rows].sort((a, b) => (rankMap.get(a.flightId) || 99) - (rankMap.get(b.flightId) || 99));
    document.getElementById('matrix-body').innerHTML = sorted.map((r) => {
      const d = r.deltasVsBaseline || {};
      const tokDelta = r.isBaseline ? 'baseline' : ((d.tokens >= 0 ? '+' : '') + fmtNum(d.tokens) + ' (' + (d.tokenDeltaPct >= 0 ? '+' : '') + d.tokenDeltaPct + '%)');
      const winBadge = cmp.winners.overall === r.flightId ? ' <span class="pill winner">best</span>' : '';
      return '<tr>' +
        '<td class="mono">#' + (rankMap.get(r.flightId) || '-') + '</td>' +
        '<td><strong>' + esc(r.title) + '</strong>' + winBadge + '<div class="mono" style="font-size:10.5px;color:var(--muted)">' + esc(r.flightId) + ' · ' + esc(r.branchName) + ' · ' + esc(r.model) + '</div></td>' +
        '<td><span class="pill ' + esc(r.outcome) + '">' + esc(r.outcome) + '</span></td>' +
        '<td class="mono ' + (r.healthScore >= 85 ? 'good' : r.healthScore >= 60 ? 'warn' : 'bad') + '">' + r.healthScore + '/100</td>' +
        '<td class="mono">' + fmtNum(r.totalTokens) + '<div style="font-size:10px;color:var(--muted)">' + esc(tokDelta) + '</div></td>' +
        '<td class="mono">' + fmtMs(r.totalLatencyMs) + '<div style="font-size:10px;color:var(--muted)">' + fmtMs(r.p50LatencyMs) + ' / ' + fmtMs(r.p95LatencyMs) + '</div></td>' +
        '<td class="mono">$' + Number(r.estimatedCostUsd || 0).toFixed(4) + '</td>' +
        '<td class="mono">' + r.anomalyCount + '</td>' +
      '</tr>';
    }).join('');
  }

  function renderFindings() {
    const filtered = state.severity === 'all' ? findings : findings.filter((f) => f.severity === state.severity);
    const body = document.getElementById('findings-body');
    if (!filtered.length) {
      body.innerHTML = '<tr><td colspan="4" class="empty">No anomaly findings match this filter.</td></tr>';
      return;
    }
    body.innerHTML = filtered.map((f) => {
      const stepTag = f.stepIndex !== null && f.stepIndex !== undefined ? ' · step #' + f.stepIndex : '';
      return '<tr>' +
        '<td><span class="pill ' + esc(f.severity) + '">' + esc(f.severity) + '</span></td>' +
        '<td class="mono">' + esc(f.code) + '</td>' +
        '<td class="mono"><div>' + esc(f.flightId) + '</div><div style="font-size:10.5px;color:var(--muted)">' + esc(f.branchId) + stepTag + '</div></td>' +
        '<td><strong>' + esc(f.title) + '</strong><div style="color:var(--body);margin-top:2px">' + esc(f.detail) + '</div><div style="font-size:11.5px;color:var(--muted);margin-top:2px">Action: ' + esc(f.recommendation) + '</div></td>' +
      '</tr>';
    }).join('');
  }

  function renderToolMatrix() {
    const tm = cmp.toolMatrix || [];
    document.getElementById('tool-count-label').textContent = tm.length + ' unique tool(s)';
    const wrap = document.getElementById('tool-matrix-wrap');
    if (!tm.length) {
      wrap.innerHTML = '<div class="card-body empty">No tool calls recorded across these flights.</div>';
      return;
    }
    const headers = rows.map((r) => '<th>' + esc(r.flightId) + '</th>').join('');
    const body = tm.map((item) => {
      const cells = rows.map((r) => '<td class="mono">' + fmtNum(item.countsByFlight[r.flightId] || 0) + '</td>').join('');
      return '<tr><td class="mono"><strong>' + esc(item.tool) + '</strong></td>' + cells + '<td class="mono">' + fmtNum(item.total) + '</td></tr>';
    }).join('');
    wrap.innerHTML = '<table><thead><tr><th>Tool</th>' + headers + '<th>Total</th></tr></thead><tbody>' + body + '</tbody></table>';
  }

  document.querySelectorAll('#metric-tabs .btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.metric = btn.getAttribute('data-metric');
      document.querySelectorAll('#metric-tabs .btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderBarChart();
    });
  });

  document.querySelectorAll('#sev-filters .btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.severity = btn.getAttribute('data-sev');
      document.querySelectorAll('#sev-filters .btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderFindings();
    });
  });

  document.querySelectorAll('#pareto-tabs .btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.paretoScope = btn.getAttribute('data-scope');
      document.querySelectorAll('#pareto-tabs .btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderParetoChart();
    });
  });

  document.getElementById('theme-btn').addEventListener('click', () => {
    const root = document.documentElement;
    root.setAttribute('data-theme', root.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
  });

  renderHeaderAndKpis();
  renderBarChart();
  renderSeverityChart();
  renderParetoChart();
  renderMatrix();
  renderFindings();
  renderToolMatrix();
})();
</script>
</body>
</html>
`;

  return { html, comparison, findings: allFindings, redactionSummary: payload.redactionSummary };
}

/**
 * Exports a single-file HTML flight report atomically to disk.
 * @param {object|Array<object>} flights
 * @param {string} outPath
 * @param {object} [options]
 */
export function writeFlightReportFile(flights, outPath, options = {}) {
  const result = exportFlightReportHtml(flights, options);
  const abs = atomicWriteFileSync(outPath, result.html);
  return { ...result, outPath: abs, bytes: Buffer.byteLength(result.html, 'utf8') };
}
