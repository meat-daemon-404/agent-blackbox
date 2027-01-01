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

  return {
    schema: 'agent-blackbox.multi-compare/3.0',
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
    rows
  };
}
