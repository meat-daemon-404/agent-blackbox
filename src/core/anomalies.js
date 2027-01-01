/**
 * Automated Anomaly, Loop, Token-Spike & Cost-Regression Detector (v3.0).
 * Pure deterministic analysis with zero external dependencies.
 */

import { canonicalize, computeBranchMetrics } from './recorder.js';
import { compareBranches } from './forker.js';
import { scanSecrets } from './redactor.js';
import { percentile } from './stats.js';

export const DEFAULT_THRESHOLDS = Object.freeze({
  loopRepeatCount: 3,           // consecutive or windowed identical tool calls
  tokenSpikeMultiplier: 2.8,    // step tokens >= multiplier * median
  tokenSpikeMinTokens: 1200,    // ignore tiny steps below this floor
  latencySpikeMultiplier: 3.0,  // step latency >= multiplier * median
  latencySpikeMinMs: 1500,      // ignore fast steps below this floor
  costRegressionPct: 20,        // forked branch cost/token increase % vs baseline
  errorCascadeLength: 2,        // consecutive error/failed test steps
  excessiveRetryCount: 2        // repeated patch+fail cycles on same file
});

const SEVERITY_PENALTY = {
  critical: 25,
  high: 15,
  medium: 8,
  low: 3
};

const SEVERITY_ORDER = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3
};

function toolSignature(step) {
  const tool = step.tool || step.type;
  const argsStr = step.args !== undefined && step.args !== null ? canonicalize(step.args) : String(step.title || '');
  return `${tool}::${argsStr}`;
}

/**
 * Analyzes a flight across all branches for loops, token/latency spikes,
 * cost regressions, error cascades, retry thrashing, stalls, and raw secrets.
 *
 * @param {object} flight
 * @param {object} [options]
 * @param {object} [options.thresholds] Override any threshold from DEFAULT_THRESHOLDS.
 */
export function detectAnomalies(flight, options = {}) {
  const t = { ...DEFAULT_THRESHOLDS, ...(options.thresholds || {}) };
  const branches = Array.isArray(flight?.branches) ? flight.branches : [];
  const findings = [];

  const push = (finding) => {
    findings.push({
      id: `anom-${String(findings.length + 1).padStart(3, '0')}`,
      ...finding
    });
  };

  for (const branch of branches) {
    const steps = Array.isArray(branch.steps) ? branch.steps : [];
    const branchId = branch.id || 'unknown';
    const branchLabel = branch.label || branch.name || branchId;

    // 1. Secret exposure scan
    const secretScan = scanSecrets(JSON.stringify(steps));
    if (!secretScan.clean) {
      const totalHits = secretScan.matches.reduce((acc, m) => acc + m.count, 0);
      push({
        code: 'unredacted_secret_exposure',
        severity: 'critical',
        branchId,
        stepIndex: null,
        title: `Unredacted secrets detected in ${branchLabel}`,
        detail: `Found ${totalHits} raw secret hit(s): ${secretScan.matches.map((m) => `${m.label} (${m.count}x)`).join(', ')}.`,
        metric: totalHits,
        threshold: 0,
        recommendation: 'Run `agent-blackbox redact` before committing or sharing; `.agentcast.html` and OTLP exports auto-scrub.'
      });
    }

    // 2. Repeated tool call loops (sliding window of consecutive identical calls)
    const sigCounts = new Map();
    let runSig = null;
    let runStart = 0;
    let runLen = 0;
    const reportedLoopSigs = new Set();

    for (let i = 0; i < steps.length; i += 1) {
      const s = steps[i];
      if (s.type === 'tool_call') {
        const sig = toolSignature(s);
        sigCounts.set(sig, (sigCounts.get(sig) || 0) + 1);
        if (sig === runSig) {
          runLen += 1;
        } else {
          runSig = sig;
          runStart = i;
          runLen = 1;
        }
        if (runLen >= t.loopRepeatCount && !reportedLoopSigs.has(`seq:${sig}:${runStart}`)) {
          reportedLoopSigs.add(`seq:${sig}:${runStart}`);
          push({
            code: 'repeated_tool_loop',
            severity: 'high',
            branchId,
            stepIndex: i,
            title: `Repeated tool loop (${s.tool || 'tool'} ×${runLen})`,
            detail: `Branch "${branchLabel}" executed identical tool call "${s.tool || s.title}" ${runLen} times consecutively starting at step #${runStart}.`,
            metric: runLen,
            threshold: t.loopRepeatCount,
            recommendation: 'Add a loop breaker or inject an alternate strategy via `agent-blackbox fork --at ' + runStart + '`.'
          });
        }
      } else if (s.type !== 'tool_result') {
        runSig = null;
        runLen = 0;
      }
    }

    // Non-consecutive repeated tool calls across branch
    for (const [sig, count] of sigCounts.entries()) {
      if (count >= t.loopRepeatCount + 1 && ![...reportedLoopSigs].some((k) => k.startsWith(`seq:${sig}:`))) {
        const toolName = sig.split('::')[0];
        push({
          code: 'repeated_tool_loop',
          severity: 'medium',
          branchId,
          stepIndex: null,
          title: `High tool repetition (${toolName} ×${count})`,
          detail: `Tool call "${toolName}" was invoked with identical arguments ${count} times across branch "${branchLabel}".`,
          metric: count,
          threshold: t.loopRepeatCount + 1,
          recommendation: 'Cache deterministic read/search tool results inside the agent harness to avoid wasted tokens.'
        });
      }
    }

    // 3. Token spikes (relative to branch median)
    const nonZeroTokens = steps
      .map((s) => Number(s.tokens?.total ?? 0) || 0)
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    const medianTokens = percentile(nonZeroTokens, 50);
    const tokenCutoff = Math.max(t.tokenSpikeMinTokens, Math.round(medianTokens * t.tokenSpikeMultiplier));

    if (nonZeroTokens.length >= 3 && medianTokens > 0) {
      for (const s of steps) {
        const tok = Number(s.tokens?.total ?? 0) || 0;
        if (tok >= tokenCutoff) {
          const ratio = Number((tok / medianTokens).toFixed(2));
          push({
            code: 'token_spike',
            severity: tok >= tokenCutoff * 1.6 ? 'high' : 'medium',
            branchId,
            stepIndex: s.index,
            title: `Token spike at step #${s.index} (${ratio}x median)`,
            detail: `Step "${s.title}" consumed ${tok} tokens vs branch median ${medianTokens} (threshold ${tokenCutoff}).`,
            metric: tok,
            threshold: tokenCutoff,
            recommendation: 'Trim large file dumps/tool outputs or summarize context before this step.'
          });
        }
      }
    }

    // 4. Latency spikes
    const nonZeroLat = steps
      .map((s) => Math.max(0, Number(s.latencyMs) || 0))
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    const medianLat = percentile(nonZeroLat, 50);
    const latCutoff = Math.max(t.latencySpikeMinMs, Math.round(medianLat * t.latencySpikeMultiplier));

    if (nonZeroLat.length >= 3 && medianLat > 0) {
      for (const s of steps) {
        const lat = Math.max(0, Number(s.latencyMs) || 0);
        if (lat >= latCutoff) {
          const ratio = Number((lat / medianLat).toFixed(2));
          push({
            code: 'latency_spike',
            severity: lat >= latCutoff * 1.8 ? 'high' : 'medium',
            branchId,
            stepIndex: s.index,
            title: `Latency spike at step #${s.index} (${lat}ms, ${ratio}x median)`,
            detail: `Step "${s.title}" took ${lat}ms vs branch median ${medianLat}ms (threshold ${latCutoff}ms).`,
            metric: lat,
            threshold: latCutoff,
            recommendation: 'Check slow test/build commands or model streaming timeouts at this step.'
          });
        }
      }
    }

    // 5. Error cascade & excessive retries
    let consecutiveFailures = 0;
    let lastPatchedFiles = [];
    const fileFailCounts = new Map();

    for (const s of steps) {
      const isFailure = s.type === 'error' || (s.type === 'test_run' && s.exitCode !== 0 && s.exitCode !== null && s.exitCode !== undefined);
      if (s.type === 'file_patch') {
        lastPatchedFiles = Array.isArray(s.files) && s.files.length > 0 ? s.files : ['(patch)'];
        consecutiveFailures = 0;
      } else if (isFailure) {
        consecutiveFailures += 1;
        if (consecutiveFailures === t.errorCascadeLength) {
          push({
            code: 'error_cascade',
            severity: 'high',
            branchId,
            stepIndex: s.index,
            title: `Error cascade (${consecutiveFailures} consecutive failures)`,
            detail: `Branch "${branchLabel}" hit ${consecutiveFailures} consecutive error/test-failure steps ending at #${s.index} ("${s.title}").`,
            metric: consecutiveFailures,
            threshold: t.errorCascadeLength,
            recommendation: 'Pause blind retries and inspect root cause before emitting another patch.'
          });
        }
        if (s.type === 'test_run' && lastPatchedFiles.length > 0) {
          for (const f of lastPatchedFiles) {
            fileFailCounts.set(f, (fileFailCounts.get(f) || 0) + 1);
          }
          lastPatchedFiles = [];
        }
      } else if (s.type === 'test_run' && s.exitCode === 0) {
        consecutiveFailures = 0;
        lastPatchedFiles = [];
      }
    }

    for (const [file, count] of fileFailCounts.entries()) {
      if (count >= t.excessiveRetryCount) {
        push({
          code: 'excessive_retries',
          severity: 'medium',
          branchId,
          stepIndex: null,
          title: `Patch/fail thrashing on ${file} (${count} failed test cycles)`,
          detail: `File "${file}" was patched and failed tests ${count} times in branch "${branchLabel}".`,
          metric: count,
          threshold: t.excessiveRetryCount,
          recommendation: `Time-fork before the first failing patch on ${file} and test an alternate hypothesis.`
        });
      }
    }

    // 6. Empty / stalled steps
    for (const s of steps) {
      const hasBody = Boolean(
        (s.content && String(s.content).trim()) ||
          (s.output && String(s.output).trim()) ||
          (s.patch && String(s.patch).trim()) ||
          s.args
      );
      if (!hasBody && (s.tokens?.total ?? 0) === 0 && s.type !== 'test_run') {
        push({
          code: 'empty_or_stalled_step',
          severity: 'low',
          branchId,
          stepIndex: s.index,
          title: `Empty/stalled step #${s.index}`,
          detail: `Step "${s.title}" (${s.type}) recorded zero tokens and no payload content/output/patch.`,
          metric: 0,
          threshold: 1,
          recommendation: 'Verify recorder instrumentation is capturing content or tool output for this step.'
        });
      }
    }
  }

  // 7. Cross-branch cost / token regression detection (fork vs parent)
  for (const branch of branches) {
    if (!branch.parentBranchId) continue;
    const parent = branches.find((b) => b.id === branch.parentBranchId);
    if (!parent) continue;
    try {
      const cmp = compareBranches(flight, parent.id, branch.id);
      const tokenIncreasePct = cmp.deltas.tokenSavingsPct < 0 ? Math.abs(cmp.deltas.tokenSavingsPct) : 0;
      const baseCost = cmp.branchA.estimatedCostUsd || 0;
      const forkCost = cmp.branchB.estimatedCostUsd || 0;
      const costIncreasePct = baseCost > 0 ? Number((((forkCost - baseCost) / baseCost) * 100).toFixed(1)) : 0;
      if (costIncreasePct >= t.costRegressionPct || tokenIncreasePct >= t.costRegressionPct) {
        const worsenedOutcome = cmp.branchA.metrics.outcome === 'pass' && cmp.branchB.metrics.outcome !== 'pass';
        const severity = worsenedOutcome ? 'critical' : Math.max(costIncreasePct, tokenIncreasePct) >= 50 ? 'high' : 'medium';
        push({
          code: 'cost_regression',
          severity,
          branchId: branch.id,
          stepIndex: branch.forkPoint ?? null,
          title: `Cost/token regression on ${branch.label || branch.id} (+${Math.max(costIncreasePct, tokenIncreasePct)}%)`,
          detail: `Forked branch "${branch.label || branch.id}" increased cost from $${baseCost.toFixed(4)} to $${forkCost.toFixed(4)} (${costIncreasePct >= 0 ? '+' : ''}${costIncreasePct}%) and tokens by ${cmp.deltas.tokens >= 0 ? '+' : ''}${cmp.deltas.tokens} vs "${parent.label || parent.id}".`,
          metric: Math.max(costIncreasePct, tokenIncreasePct),
          threshold: t.costRegressionPct,
          recommendation: worsenedOutcome
            ? 'Discard or re-fork this branch — it increased spend while regressing test outcome.'
            : 'Verify whether the extra spend improved outcome or switch to a smaller model at this fork point.'
        });
      }
    } catch {
      // skip if parent comparison unavailable
    }
  }

  findings.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9));

  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
  const byCode = {};
  let penalty = 0;
  for (const f of findings) {
    bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;
    byCode[f.code] = (byCode[f.code] || 0) + 1;
    penalty += SEVERITY_PENALTY[f.severity] ?? 5;
  }

  const healthScore = Math.max(0, 100 - penalty);
  const status = bySeverity.critical > 0 ? 'critical' : bySeverity.high > 0 ? 'warning' : findings.length > 0 ? 'advisory' : 'healthy';

  return {
    flightId: flight?.id || 'unknown',
    branchCount: branches.length,
    totalAnomalies: findings.length,
    healthScore,
    status,
    bySeverity,
    byCode,
    thresholds: t,
    findings,
    branchSummaries: branches.map((b) => ({
      id: b.id,
      name: b.name,
      outcome: (b.metrics || computeBranchMetrics(b.steps || [])).outcome,
      anomalies: findings.filter((f) => f.branchId === b.id).length
    }))
  };
}
