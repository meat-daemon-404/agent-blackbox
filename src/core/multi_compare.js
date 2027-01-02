/**
 * Multi-Trace Comparison Engine for agent-blackbox v3.0.
 * Compares 2..N recorded flights side by side across outcome, token efficiency,
 * estimated USD cost, P50/P95 latency, anomaly count, and tool usage.
 */

import { computeBranchMetrics } from './recorder.js';
import { computeFlightStats } from './stats.js';
import { detectAnomalies } from './anomalies.js';

/**
 * Estimates USD cost for a branch metrics snapshot using standard model heuristics.
 * @param {object} metrics
 * @param {string} [model]
 */
export function estimateBranchCostUsd(metrics, model = '') {
  const m = String(model || '').toLowerCase();
  let inputPerM = 3.0;
  let outputPerM = 15.0;
  if (m.includes('haiku') || m.includes('mini') || m.includes('flash')) {
    inputPerM = 0.5;
    outputPerM = 2.0;
  } else if (m.includes('opus')) {
    inputPerM = 15.0;
    outputPerM = 75.0;
  } else if (m.includes('o3') || m.includes('r1')) {
    inputPerM = 2.0;
    outputPerM = 8.0;
  }
  const input = Number(metrics?.inputTokens) || 0;
  const output = Number(metrics?.outputTokens) || 0;
  return Number(((input / 1e6) * inputPerM + (output / 1e6) * outputPerM).toFixed(5));
}

function outcomeRank(outcome) {
  if (outcome === 'pass') return 3;
  if (outcome === 'completed') return 2;
  if (outcome === 'fail') return 1;
  return 0;
}

/**
 * Computes the non-dominated Pareto frontier over numeric scatter points.
 * By default minimizes both X (e.g. totalLatencyMs) and Y (e.g. estimatedCostUsd).
 *
 * @param {Array<object>} points
 * @param {object} [options]
 * @param {string} [options.xKey='totalLatencyMs']
 * @param {string} [options.yKey='estimatedCostUsd']
 * @param {boolean} [options.minimizeX=true]
 * @param {boolean} [options.minimizeY=true]
 * @param {boolean} [options.passOnly=false]
 * @param {string} [options.idKey='id']
 * @returns {{ frontier: Array<object>, dominated: Array<object>, ids: string[] }}
 */
export function computeParetoFrontier(points, options = {}) {
  const xKey = options.xKey || 'totalLatencyMs';
  const yKey = options.yKey || 'estimatedCostUsd';
  const minimizeX = options.minimizeX !== false;
  const minimizeY = options.minimizeY !== false;
  const passOnly = Boolean(options.passOnly);
  const idKey = options.idKey || 'id';

  const valid = (Array.isArray(points) ? points : []).filter((p) => {
    if (!p || typeof p !== 'object') return false;
    if (passOnly && p.outcome !== 'pass') return false;
    return Number.isFinite(Number(p[xKey])) && Number.isFinite(Number(p[yKey]));
  });

  if (valid.length === 0) {
    return { frontier: [], dominated: [], ids: [] };
  }

  const dominates = (a, b) => {
    const ax = Number(a[xKey]);
    const ay = Number(a[yKey]);
    const bx = Number(b[xKey]);
    const by = Number(b[yKey]);
    const betterOrEqX = minimizeX ? ax <= bx : ax >= bx;
    const betterOrEqY = minimizeY ? ay <= by : ay >= by;
    const strictlyBetterX = minimizeX ? ax < bx : ax > bx;
    const strictlyBetterY = minimizeY ? ay < by : ay > by;
    return betterOrEqX && betterOrEqY && (strictlyBetterX || strictlyBetterY);
  };

  const frontier = [];
  const dominated = [];
  for (let i = 0; i < valid.length; i += 1) {
    const candidate = valid[i];
    let isDominated = false;
    for (let j = 0; j < valid.length; j += 1) {
      if (i === j) continue;
      if (dominates(valid[j], candidate)) {
        isDominated = true;
        break;
      }
    }
    if (isDominated) dominated.push(candidate);
    else frontier.push(candidate);
  }

  frontier.sort((a, b) => {
    const dx = Number(a[xKey]) - Number(b[xKey]);
    return dx !== 0 ? dx : Number(a[yKey]) - Number(b[yKey]);
  });

  const ids = frontier.map((p) => String(p[idKey] ?? `${p.flightId || ''}:${p.branchId || ''}`));
  return { frontier, dominated, ids };
}

/**
 * Builds scatter point summaries for every branch across 1..N flights.
 * @param {Array<object>} flights
 * @param {Record<string, object>} [healthByFlight]
 */
export function buildBranchScatterPoints(flights, healthByFlight = {}) {
  const points = [];
  for (const flight of Array.isArray(flights) ? flights : []) {
    const branches = Array.isArray(flight?.branches) ? flight.branches : [];
    const activeId = flight?.activeBranchId || branches[0]?.id;
    const flightHealth = healthByFlight[flight.id];
    for (const branch of branches) {
      const metrics = branch.metrics || computeBranchMetrics(branch.steps || []);
      const model = branch.model || flight.model || 'unknown-model';
      const estimatedCostUsd = estimateBranchCostUsd(metrics, model);
      const id = `${flight.id}::${branch.id}`;
      points.push({
        id,
        flightId: flight.id,
        flightTitle: flight.title,
        branchId: branch.id,
        branchName: branch.name || branch.label || branch.id,
        isActive: branch.id === activeId,
        model,
        outcome: metrics.outcome,
        stepCount: metrics.stepCount,
        totalTokens: metrics.totalTokens,
        totalLatencyMs: metrics.totalLatencyMs,
        estimatedCostUsd,
        healthScore: typeof flightHealth === 'number' && branch.id === activeId ? flightHealth : null
      });
    }
  }
  return points;
}

/**
 * Compares multiple flights (2..N) using each flight's active branch (or explicit branch map).
 *
 * @param {Array<object>} flights
 * @param {object} [options]
 * @param {string} [options.baselineId] Flight ID treated as baseline (defaults to first flight).
 * @param {Record<string, string>} [options.branchByFlight] Optional override `{ [flightId]: branchId }`.
 * @param {object} [options.anomalyThresholds]
 */
export function compareMultipleFlights(flights, options = {}) {
  if (!Array.isArray(flights) || flights.length < 2) {
    throw new Error('Multi-trace comparison requires at least 2 flights.');
  }

  const branchMap = options.branchByFlight || {};
  const entries = flights.map((flight) => {
    const branches = Array.isArray(flight.branches) ? flight.branches : [];
    const targetBranchId = branchMap[flight.id] || flight.activeBranchId || branches[0]?.id;
    const branch = branches.find((b) => b.id === targetBranchId) || branches[0];
    if (!branch) {
      throw new Error(`Flight "${flight.id}" has no branches to compare.`);
    }
    const metrics = branch.metrics || computeBranchMetrics(branch.steps || []);
    const stats = computeFlightStats(flight);
    const anomalies = detectAnomalies(flight, { thresholds: options.anomalyThresholds });
    const estimatedCostUsd = estimateBranchCostUsd(metrics, branch.model || flight.model);

    return {
      flightId: flight.id,
      title: flight.title,
      repo: flight.repo || '',
      agent: flight.agent || '',
      branchId: branch.id,
      branchName: branch.name || branch.label || branch.id,
      model: branch.model || flight.model || 'unknown-model',
      branchCount: branches.length,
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
      findings: anomalies.findings
    };
  });

  const baseline = entries.find((e) => e.flightId === options.baselineId) || entries[0];

  const rows = entries.map((e) => {
    const tokenDelta = e.totalTokens - baseline.totalTokens;
    const tokenDeltaPct = baseline.totalTokens > 0 ? Number(((tokenDelta / baseline.totalTokens) * 100).toFixed(1)) : 0;
    const latencyDeltaMs = e.totalLatencyMs - baseline.totalLatencyMs;
    const latencyDeltaPct = baseline.totalLatencyMs > 0 ? Number(((latencyDeltaMs / baseline.totalLatencyMs) * 100).toFixed(1)) : 0;
    const costDeltaUsd = Number((e.estimatedCostUsd - baseline.estimatedCostUsd).toFixed(5));
    const costDeltaPct =
      baseline.estimatedCostUsd > 0
        ? Number(((costDeltaUsd / baseline.estimatedCostUsd) * 100).toFixed(1))
        : e.estimatedCostUsd > 0
          ? 100
          : 0;
    return {
      ...e,
      isBaseline: e.flightId === baseline.flightId,
      deltasVsBaseline: {
        steps: e.stepCount - baseline.stepCount,
        tokens: tokenDelta,
        tokenDeltaPct,
        latencyMs: latencyDeltaMs,
        latencyDeltaPct,
        costUsd: costDeltaUsd,
        costDeltaPct,
        healthScore: e.healthScore - baseline.healthScore
      }
    };
  });

  const byTokens = [...rows].sort((a, b) => a.totalTokens - b.totalTokens);
  const byLatency = [...rows].sort((a, b) => a.totalLatencyMs - b.totalLatencyMs);
  const byCost = [...rows].sort((a, b) => a.estimatedCostUsd - b.estimatedCostUsd);
  const byHealth = [...rows].sort((a, b) => b.healthScore - a.healthScore || outcomeRank(b.outcome) - outcomeRank(a.outcome));
  const overallRanking = [...rows].sort((a, b) => {
    const oDiff = outcomeRank(b.outcome) - outcomeRank(a.outcome);
    if (oDiff !== 0) return oDiff;
    const hDiff = b.healthScore - a.healthScore;
    if (hDiff !== 0) return hDiff;
    return a.totalTokens - b.totalTokens || a.totalLatencyMs - b.totalLatencyMs;
  });

  // Aggregate unique tool names across all flights
  const allTools = new Set();
  for (const r of rows) {
    for (const tool of Object.keys(r.toolCounts || {})) allTools.add(tool);
  }
  const toolMatrix = [...allTools].sort().map((tool) => ({
    tool,
    countsByFlight: Object.fromEntries(rows.map((r) => [r.flightId, r.toolCounts[tool] || 0])),
    total: rows.reduce((acc, r) => acc + (r.toolCounts[tool] || 0), 0)
  }));

  const aggregateAnomalies = {
    total: rows.reduce((acc, r) => acc + r.anomalyCount, 0),
    critical: rows.reduce((acc, r) => acc + (r.anomaliesBySeverity.critical || 0), 0),
    high: rows.reduce((acc, r) => acc + (r.anomaliesBySeverity.high || 0), 0),
    medium: rows.reduce((acc, r) => acc + (r.anomaliesBySeverity.medium || 0), 0),
    low: rows.reduce((acc, r) => acc + (r.anomaliesBySeverity.low || 0), 0)
  };

  const healthByFlight = Object.fromEntries(rows.map((r) => [r.flightId, r.healthScore]));
  const branchPoints = buildBranchScatterPoints(flights, healthByFlight);
  const activePoints = branchPoints.filter((p) => p.isActive);
  const paretoAll = computeParetoFrontier(branchPoints, { xKey: 'totalLatencyMs', yKey: 'estimatedCostUsd' });
  const paretoActive = computeParetoFrontier(activePoints, { xKey: 'totalLatencyMs', yKey: 'estimatedCostUsd' });
  const paretoPass = computeParetoFrontier(branchPoints, { xKey: 'totalLatencyMs', yKey: 'estimatedCostUsd', passOnly: true });

  return {
    schema: 'agent-blackbox.multi-compare/3.1',
    generatedAt: new Date().toISOString(),
    flightCount: rows.length,
    baselineFlightId: baseline.flightId,
    winners: {
      overall: overallRanking[0].flightId,
      lowestTokens: byTokens[0].flightId,
      lowestLatency: byLatency[0].flightId,
      lowestCost: byCost[0].flightId,
      highestHealth: byHealth[0].flightId
    },
    ranking: overallRanking.map((r, idx) => ({
      rank: idx + 1,
      flightId: r.flightId,
      title: r.title,
      outcome: r.outcome,
      healthScore: r.healthScore,
      totalTokens: r.totalTokens,
      totalLatencyMs: r.totalLatencyMs,
      estimatedCostUsd: r.estimatedCostUsd
    })),
    aggregateAnomalies,
    toolMatrix,
    branchPoints,
    pareto: {
      xKey: 'totalLatencyMs',
      yKey: 'estimatedCostUsd',
      allBranchIds: paretoAll.ids,
      activeBranchIds: paretoActive.ids,
      passBranchIds: paretoPass.ids
    },
    rows
  };
}

function validateNonNegThreshold(name, raw) {
  if (raw === undefined || raw === null) return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid ${name} threshold: ${raw}. Expected non-negative finite number.`);
  }
  return num;
}

/**
 * Evaluates a CI regression gate against a `compareMultipleFlights()` result.
 * Fails if any non-baseline flight exceeds cost/latency % regression or health drop limits.
 *
 * @param {object} comparison
 * @param {object} [thresholds]
 * @param {number} [thresholds.maxCostPct] Maximum allowed cost increase % vs baseline.
 * @param {number} [thresholds.maxLatencyPct] Maximum allowed latency increase % vs baseline.
 * @param {number} [thresholds.maxHealthDrop] Maximum allowed health score drop (points) vs baseline.
 */
export function evaluateRegressionGate(comparison, thresholds = {}) {
  if (!comparison || !Array.isArray(comparison.rows)) {
    throw new Error('evaluateRegressionGate requires a valid compareMultipleFlights result.');
  }

  const maxCostPct = validateNonNegThreshold('maxCostPct', thresholds.maxCostPct);
  const maxLatencyPct = validateNonNegThreshold('maxLatencyPct', thresholds.maxLatencyPct);
  const maxHealthDrop = validateNonNegThreshold('maxHealthDrop', thresholds.maxHealthDrop);
  const evaluated = maxCostPct !== null || maxLatencyPct !== null || maxHealthDrop !== null;

  const baselineRow =
    comparison.rows.find((r) => r.isBaseline || r.flightId === comparison.baselineFlightId) ||
    comparison.rows[0];
  const breaches = [];

  if (evaluated && baselineRow) {
    for (const row of comparison.rows) {
      if (row.flightId === baselineRow.flightId) continue;
      const d = row.deltasVsBaseline || {};
      const costDeltaPct =
        typeof d.costDeltaPct === 'number'
          ? d.costDeltaPct
          : baselineRow.estimatedCostUsd > 0
            ? Number((((row.estimatedCostUsd - baselineRow.estimatedCostUsd) / baselineRow.estimatedCostUsd) * 100).toFixed(1))
            : row.estimatedCostUsd > 0
              ? 100
              : 0;
      const latencyDeltaPct =
        typeof d.latencyDeltaPct === 'number'
          ? d.latencyDeltaPct
          : baselineRow.totalLatencyMs > 0
            ? Number((((row.totalLatencyMs - baselineRow.totalLatencyMs) / baselineRow.totalLatencyMs) * 100).toFixed(1))
            : row.totalLatencyMs > 0
              ? 100
              : 0;
      const healthDrop = Number((baselineRow.healthScore - row.healthScore).toFixed(1));

      if (maxCostPct !== null && costDeltaPct > maxCostPct) {
        breaches.push({
          flightId: row.flightId,
          metric: 'costPct',
          actual: costDeltaPct,
          limit: maxCostPct,
          baseline: baselineRow.estimatedCostUsd,
          candidate: row.estimatedCostUsd,
          message: `${row.flightId}: cost delta +${costDeltaPct}% exceeds limit +${maxCostPct}% ($${baselineRow.estimatedCostUsd.toFixed(5)} -> $${row.estimatedCostUsd.toFixed(5)})`
        });
      }
      if (maxLatencyPct !== null && latencyDeltaPct > maxLatencyPct) {
        breaches.push({
          flightId: row.flightId,
          metric: 'latencyPct',
          actual: latencyDeltaPct,
          limit: maxLatencyPct,
          baseline: baselineRow.totalLatencyMs,
          candidate: row.totalLatencyMs,
          message: `${row.flightId}: latency delta +${latencyDeltaPct}% exceeds limit +${maxLatencyPct}% (${baselineRow.totalLatencyMs}ms -> ${row.totalLatencyMs}ms)`
        });
      }
      if (maxHealthDrop !== null && healthDrop > maxHealthDrop) {
        breaches.push({
          flightId: row.flightId,
          metric: 'healthDrop',
          actual: healthDrop,
          limit: maxHealthDrop,
          baseline: baselineRow.healthScore,
          candidate: row.healthScore,
          message: `${row.flightId}: health dropped ${healthDrop} pts (${baselineRow.healthScore} -> ${row.healthScore}), exceeding limit ${maxHealthDrop} pts`
        });
      }
    }
  }

  return {
    schema: 'agent-blackbox.regression-gate/3.2',
    evaluated,
    passed: breaches.length === 0,
    baselineFlightId: baselineRow ? baselineRow.flightId : null,
    thresholds: { maxCostPct, maxLatencyPct, maxHealthDrop },
    breaches
  };
}

function fmtSignedPct(v) {
  const n = Number(v || 0);
  return `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;
}

/**
 * Formats a `compareMultipleFlights()` result (and optional regression gate)
 * as a concise GitHub Actions `$GITHUB_STEP_SUMMARY`-ready Markdown report.
 *
 * @param {object} comparison
 * @param {object|null} [gate=null]
 */
export function formatCompareSummaryMarkdown(comparison, gate = null) {
  const lines = [];
  lines.push('## agent-blackbox Multi-Trace Comparison');
  lines.push('');
  lines.push(
    `- **Baseline**: \`${comparison.baselineFlightId}\` · **Flights**: ${comparison.flightCount} · **Overall Winner**: \`${comparison.winners?.overall || '-'}\``
  );
  if (gate && gate.evaluated) {
    lines.push(
      `- **Regression Gate**: **${gate.passed ? 'PASS' : 'FAIL'}** (${gate.breaches.length} breach${gate.breaches.length === 1 ? '' : 'es'})`
    );
  }
  lines.push('');
  lines.push('| Rank | Flight | Branch | Outcome | Health | Tokens | Latency | Est. Cost | Delta vs Baseline |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');

  const rankMap = new Map((comparison.ranking || []).map((r) => [r.flightId, r.rank]));
  const sorted = [...(comparison.rows || [])].sort(
    (a, b) => (rankMap.get(a.flightId) || 999) - (rankMap.get(b.flightId) || 999)
  );

  for (const r of sorted) {
    const d = r.deltasVsBaseline || {};
    const costPct =
      typeof d.costDeltaPct === 'number' ? d.costDeltaPct : 0;
    const deltaText = r.isBaseline
      ? 'baseline'
      : `cost ${fmtSignedPct(costPct)}, lat ${fmtSignedPct(d.latencyDeltaPct)}, health ${d.healthScore >= 0 ? '+' : ''}${d.healthScore}`;
    lines.push(
      `| #${rankMap.get(r.flightId) || '-'} | \`${r.flightId}\` | \`${r.branchId}\` | ${String(r.outcome).toUpperCase()} | ${r.healthScore}/100 | ${Number(r.totalTokens).toLocaleString('en-US')} | ${r.totalLatencyMs}ms | $${Number(r.estimatedCostUsd).toFixed(5)} | ${deltaText} |`
    );
  }

  if (comparison.pareto?.allBranchIds?.length) {
    lines.push('');
    lines.push(
      `**Pareto Frontier (cost vs latency)**: ${comparison.pareto.allBranchIds.map((id) => `\`${id}\``).join(', ')}`
    );
  }

  if (gate && gate.evaluated) {
    lines.push('');
    lines.push('### Regression Gate Details');
    if (gate.breaches.length === 0) {
      lines.push('');
      lines.push('All candidate flights stayed within configured regression limits.');
    } else {
      lines.push('');
      for (const b of gate.breaches) {
        lines.push(`- **[FAIL]** ${b.message}`);
      }
    }
  }

  return lines.join('\n') + '\n';
}
