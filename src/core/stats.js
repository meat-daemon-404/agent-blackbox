/**
 * Flight-level analytics & summary statistics (`flight_stats`) for agent-blackbox v2.0.
 * Computes P50/P95 step latency, tool call frequencies, maximum fork depth,
 * and secret redaction counts. Zero external dependencies.
 */

import { computeBranchMetrics } from './recorder.js';

/**
 * Computes nearest-rank percentile on a non-empty sorted ascending numeric array.
 * @param {number[]} sorted
 * @param {number} p Percentile in [0, 100].
 */
export function percentile(sorted, p) {
  if (!Array.isArray(sorted) || sorted.length === 0) return 0;
  const clamped = Math.max(0, Math.min(100, Number(p) || 0));
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((clamped / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

/**
 * Computes the maximum fork lineage depth across all branches in a flight.
 * Root branches have depth 0; a fork of a root branch has depth 1; etc.
 * Guarded against accidental cycles.
 * @param {Array<object>} branches
 */
export function computeMaxForkDepth(branches) {
  const byId = new Map();
  for (const b of branches || []) {
    if (b && b.id) byId.set(b.id, b);
  }
  let maxDepth = 0;
  for (const b of branches || []) {
    let depth = 0;
    let cur = b;
    const seen = new Set();
    while (cur && cur.parentBranchId && byId.has(cur.parentBranchId)) {
      if (seen.has(cur.id)) break;
      seen.add(cur.id);
      depth += 1;
      cur = byId.get(cur.parentBranchId);
    }
    if (depth > maxDepth) maxDepth = depth;
  }
  return maxDepth;
}

/**
 * Builds deterministic waterfall span layout for a single branch's steps.
 * @param {Array<object>} steps
 */
export function buildWaterfallSpans(steps) {
  let cursorMs = 0;
  const spans = [];
  for (let i = 0; i < (steps || []).length; i += 1) {
    const s = steps[i];
    const durationMs = Math.max(1, Math.round(Number(s.latencyMs) || 0));
    const startMs = cursorMs;
    const endMs = startMs + durationMs;
    spans.push({
      index: s.index ?? i,
      id: s.id || `step-${i}`,
      type: s.type || 'thought',
      title: s.title || `Step #${i}`,
      tool: s.tool || null,
      startMs,
      durationMs,
      endMs,
      tokens: (s.tokens && s.tokens.total) || 0,
      exitCode: s.exitCode ?? null
    });
    cursorMs = endMs;
  }
  const totalMs = Math.max(1, cursorMs);
  return {
    totalMs,
    spans: spans.map((sp) => ({
      ...sp,
      offsetPct: Number(((sp.startMs / totalMs) * 100).toFixed(2)),
      widthPct: Number(Math.max(1.2, (sp.durationMs / totalMs) * 100).toFixed(2))
    }))
  };
}

/**
 * Computes comprehensive `flight_stats` across all branches of a flight.
 * @param {object} flight
 * @param {object} [redactionReport]
 */
export function computeFlightStats(flight, redactionReport = null) {
  const branches = Array.isArray(flight?.branches) ? flight.branches : [];
  const latencies = [];
  const toolCounts = {};
  const stepTypeCounts = {};
  let totalSteps = 0;
  let totalTokens = 0;
  let totalLatencyMs = 0;
  let errorCount = 0;
  let patchCount = 0;

  for (const branch of branches) {
    const steps = Array.isArray(branch.steps) ? branch.steps : [];
    const m = branch.metrics || computeBranchMetrics(steps);
    totalSteps += steps.length;
    totalTokens += m.totalTokens || 0;
    totalLatencyMs += m.totalLatencyMs || 0;
    errorCount += m.errorCount || 0;
    patchCount += m.patchCount || 0;

    for (const step of steps) {
      const lat = Math.max(0, Number(step.latencyMs) || 0);
      latencies.push(lat);
      stepTypeCounts[step.type] = (stepTypeCounts[step.type] || 0) + 1;
      if (step.tool) {
        toolCounts[step.tool] = (toolCounts[step.tool] || 0) + 1;
      }
    }
  }

  latencies.sort((a, b) => a - b);
  const toolCallsTotal = Object.values(toolCounts).reduce((a, b) => a + b, 0);
  const sortedTools = Object.entries(toolCounts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tool, count]) => ({ tool, count }));

  const redactionHits = redactionReport?.totalRedactions ?? flight?.redaction?.totalRedactions ?? 0;
  const redactionsByRule = redactionReport?.countsByRule ?? flight?.redaction?.countsByRule ?? {};

  return {
    flightId: flight?.id || 'unknown',
    branchCount: branches.length,
    totalSteps,
    totalTokens,
    totalLatencyMs: Math.round(totalLatencyMs),
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    maxLatencyMs: latencies.length ? Math.round(latencies[latencies.length - 1]) : 0,
    maxForkDepth: computeMaxForkDepth(branches),
    toolCallsTotal,
    toolFrequency: sortedTools,
    toolCounts,
    stepTypeCounts,
    errorCount,
    patchCount,
    redactionHits,
    redactionsByRule
  };
}
