/**
 * Time-Forking Engine & Side-by-Side Branch Diff Analyzer.
 * Forks any recorded flight at step N, preserves exact SHA-256 prefix lineage,
 * injects alternate prompt/patch/model decisions, and computes structured diffs.
 */

import { computeBranchMetrics, createStepRecord, sha256 } from './recorder.js';

/**
 * Forks a flight trace at step index `atStep` (inclusive prefix: steps 0..atStep-1 copied,
 * or if `includeStep` is true, 0..atStep copied) and appends optional injected steps.
 *
 * @param {object} flight Flight document (not mutated — returns a cloned flight).
 * @param {object} options
 * @param {string} [options.sourceBranchId] Source branch ID (defaults to activeBranchId or first branch).
 * @param {number} options.atStep Step index at which to fork (0..steps.length).
 * @param {boolean} [options.includeStep=false] If true, copy step `atStep` too before diverging.
 * @param {string} [options.newBranchId] Optional explicit ID for the new branch.
 * @param {string} [options.name] Human label for the forked branch.
 * @param {string} [options.label] Short label (e.g. "Branch B").
 * @param {string} [options.model] Alternate model identifier.
 * @param {string} [options.note] Reason / hypothesis for this fork.
 * @param {object} [options.inject] Single alternate step to inject at the fork point.
 * @param {Array<object>} [options.steps] Array of alternate continuation steps to append.
 * @returns {{ flight: object, branch: object }}
 */
export function forkFlight(flight, options = {}) {
  const cloned = structuredClone(flight);
  const sourceId = options.sourceBranchId || cloned.activeBranchId || cloned.branches[0]?.id;
  const sourceBranch = cloned.branches.find((b) => b.id === sourceId);
  if (!sourceBranch) {
    throw new Error(`Source branch not found: ${sourceId}`);
  }

  const rawAtStep = Number(options.atStep);
  if (!Number.isInteger(rawAtStep) || rawAtStep < 0 || rawAtStep > sourceBranch.steps.length) {
    throw new Error(`Invalid fork step index ${options.atStep} (valid range: 0..${sourceBranch.steps.length})`);
  }

  const copyCount = options.includeStep ? Math.min(rawAtStep + 1, sourceBranch.steps.length) : rawAtStep;
  const prefixSteps = sourceBranch.steps.slice(0, copyCount).map((s) => structuredClone(s));
  const forkBaseHash = prefixSteps.length > 0 ? prefixSteps[prefixSteps.length - 1].stepHash : null;

  const branchNumber = cloned.branches.length + 1;
  const letter = String.fromCharCode(64 + Math.min(branchNumber, 26));
  const slugBase = sha256(`${sourceId}:${copyCount}:${Date.now()}:${Math.random()}`).slice(0, 6);
  const newBranchId = options.newBranchId || `fork-${copyCount}-${slugBase}`;
  if (cloned.branches.some((b) => b.id === newBranchId)) {
    throw new Error(`Branch ID already exists: ${newBranchId}`);
  }

  const createdAt = new Date().toISOString();
  const branch = {
    id: newBranchId,
    name: options.name || `Branch ${letter} · Fork @ #${copyCount}`,
    label: options.label || `Branch ${letter}`,
    model: options.model || sourceBranch.model || cloned.model,
    parentBranchId: sourceBranch.id,
    forkPoint: copyCount,
    forkBaseHash,
    forkNote: options.note || `Forked from ${sourceBranch.label || sourceBranch.id} at step #${copyCount}`,
    createdAt,
    steps: prefixSteps,
    metrics: computeBranchMetrics(prefixSteps)
  };

  const toAppend = [];
  if (options.inject && typeof options.inject === 'object') {
    toAppend.push(options.inject);
  }
  if (Array.isArray(options.steps)) {
    toAppend.push(...options.steps);
  }

  for (const stepInput of toAppend) {
    const idx = branch.steps.length;
    const prevHash = idx > 0 ? branch.steps[idx - 1].stepHash : null;
    const record = createStepRecord(
      {
        ...stepInput,
        model: stepInput.model ?? branch.model
      },
      idx,
      prevHash
    );
    branch.steps.push(record);
  }

  branch.metrics = computeBranchMetrics(branch.steps);
  cloned.branches.push(branch);
  cloned.activeBranchId = branch.id;
  cloned.updatedAt = createdAt;

  return { flight: cloned, branch };
}

/**
 * Rough token cost estimate in USD based on common model family heuristics.
 * Used only for comparative deltas between branches.
 */
function estimateCostUsd(metrics, model = '') {
  const m = String(model).toLowerCase();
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
  return Number(((metrics.inputTokens / 1e6) * inputPerM + (metrics.outputTokens / 1e6) * outputPerM).toFixed(5));
}

/**
 * Computes a side-by-side comparison diff between two branches of a flight.
 * @param {object} flight
 * @param {string} branchAId Baseline branch ID.
 * @param {string} branchBId Candidate/forked branch ID.
 */
export function compareBranches(flight, branchAId, branchBId) {
  const branches = flight?.branches || [];
  const branchA = branchAId ? branches.find((b) => b.id === branchAId) : branches[0];
  const branchB = branchBId ? branches.find((b) => b.id === branchBId) : branches[1];

  if (!branchA) {
    throw new Error(branchAId ? `Baseline branch not found: ${branchAId}` : 'Two valid branches are required for comparison.');
  }
  if (!branchB) {
    throw new Error(branchBId ? `Candidate branch not found: ${branchBId}` : 'Two valid branches are required for comparison.');
  }

  const metricsA = branchA.metrics || computeBranchMetrics(branchA.steps);
  const metricsB = branchB.metrics || computeBranchMetrics(branchB.steps);

  const maxLen = Math.max(branchA.steps.length, branchB.steps.length);
  let divergenceIndex = null;
  const alignedSteps = [];

  for (let i = 0; i < maxLen; i += 1) {
    const a = branchA.steps[i] || null;
    const b = branchB.steps[i] || null;
    let status = 'diverged';
    if (a && b && a.contentHash === b.contentHash && divergenceIndex === null) {
      status = 'shared';
    } else if (divergenceIndex === null) {
      divergenceIndex = i;
      if (a && b) status = 'diverged';
      else if (a && !b) status = 'only_a';
      else status = 'only_b';
    } else if (a && !b) {
      status = 'only_a';
    } else if (!a && b) {
      status = 'only_b';
    } else {
      status = a.contentHash === b.contentHash ? 'same_after_fork' : 'diverged';
    }

    alignedSteps.push({
      index: i,
      status,
      a: a
        ? {
            id: a.id,
            type: a.type,
            title: a.title,
            tokens: a.tokens?.total || 0,
            latencyMs: a.latencyMs || 0,
            exitCode: a.exitCode ?? null,
            contentHash: a.contentHash
          }
        : null,
      b: b
        ? {
            id: b.id,
            type: b.type,
            title: b.title,
            tokens: b.tokens?.total || 0,
            latencyMs: b.latencyMs || 0,
            exitCode: b.exitCode ?? null,
            contentHash: b.contentHash
          }
        : null
    });
  }

  if (divergenceIndex === null) {
    divergenceIndex = maxLen;
  }

  const tokenDelta = metricsB.totalTokens - metricsA.totalTokens;
  const tokenSavingsPct =
    metricsA.totalTokens > 0
      ? Number((((metricsA.totalTokens - metricsB.totalTokens) / metricsA.totalTokens) * 100).toFixed(1))
      : 0;

  const latencyDeltaMs = metricsB.totalLatencyMs - metricsA.totalLatencyMs;
  const latencySavingsPct =
    metricsA.totalLatencyMs > 0
      ? Number((((metricsA.totalLatencyMs - metricsB.totalLatencyMs) / metricsA.totalLatencyMs) * 100).toFixed(1))
      : 0;

  const costA = estimateCostUsd(metricsA, branchA.model);
  const costB = estimateCostUsd(metricsB, branchB.model);
  const costDeltaUsd = Number((costB - costA).toFixed(5));

  const filesA = new Set(metricsA.touchedFiles || []);
  const filesB = new Set(metricsB.touchedFiles || []);
  const sharedFiles = [...filesA].filter((f) => filesB.has(f));
  const onlyAFiles = [...filesA].filter((f) => !filesB.has(f));
  const onlyBFiles = [...filesB].filter((f) => !filesA.has(f));

  const sharedPrefixSteps = divergenceIndex;
  const verdict =
    metricsB.outcome === 'pass' && metricsA.outcome !== 'pass'
      ? 'fork_fixed_failure'
      : metricsA.outcome === 'pass' && metricsB.outcome !== 'pass'
        ? 'fork_regressed'
        : tokenDelta < 0 && latencyDeltaMs <= 0
          ? 'fork_more_efficient'
          : tokenDelta > 0 && latencyDeltaMs > 0
            ? 'base_more_efficient'
            : 'mixed_tradeoff';

  return {
    flightId: flight.id,
    branchA: {
      id: branchA.id,
      name: branchA.name,
      label: branchA.label || 'Branch A',
      model: branchA.model,
      metrics: metricsA,
      estimatedCostUsd: costA
    },
    branchB: {
      id: branchB.id,
      name: branchB.name,
      label: branchB.label || 'Branch B',
      model: branchB.model,
      forkPoint: branchB.forkPoint,
      forkNote: branchB.forkNote,
      metrics: metricsB,
      estimatedCostUsd: costB
    },
    divergenceIndex,
    sharedPrefixSteps,
    deltas: {
      steps: metricsB.stepCount - metricsA.stepCount,
      tokens: tokenDelta,
      tokenSavingsPct,
      latencyMs: latencyDeltaMs,
      latencySavingsPct,
      errors: metricsB.errorCount - metricsA.errorCount,
      additions: metricsB.additions - metricsA.additions,
      deletions: metricsB.deletions - metricsA.deletions,
      costUsd: costDeltaUsd
    },
    outcomeShift: {
      from: metricsA.outcome,
      to: metricsB.outcome,
      improved: metricsB.outcome === 'pass' && metricsA.outcome !== 'pass'
    },
    files: {
      shared: sharedFiles,
      onlyA: onlyAFiles,
      onlyB: onlyBFiles
    },
    verdict,
    alignedSteps
  };
}
