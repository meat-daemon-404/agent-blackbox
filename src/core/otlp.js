/**
 * OpenTelemetry OTLP/JSON Trace Importer & Exporter for agent-blackbox v3.0.
 * Zero external dependencies — maps hash-chained flights & branches to standard
 * OTLP `resourceSpans -> scopeSpans -> spans` with GenAI semantic attributes.
 * ALWAYS redacts secrets before exporting OTLP JSON.
 */

import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync, canonicalize, FlightRecorder, sha256, STEP_TYPES } from './recorder.js';
import { redactFlight, scanSecrets } from './redactor.js';
import { forkFlight } from './forker.js';

export const OTLP_SCOPE_NAME = 'agent-blackbox';
export const OTLP_SCOPE_VERSION = '3.0.0';

const STEP_TYPE_SET = new Set(STEP_TYPES);

function toTraceId(seed) {
  return sha256(`trace:${seed}`).slice(0, 32);
}

function toSpanId(seed) {
  return sha256(`span:${seed}`).slice(0, 16);
}

function isoToUnixNano(isoString, fallbackMs) {
  const parsed = Date.parse(isoString);
  const ms = Number.isFinite(parsed) ? parsed : fallbackMs;
  return (BigInt(Math.max(0, Math.round(ms))) * 1_000_000n).toString();
}

function unixNanoToIso(nanoStr, fallbackIso) {
  try {
    if (nanoStr === undefined || nanoStr === null || nanoStr === '') return fallbackIso;
    const ms = Number(BigInt(String(nanoStr)) / 1_000_000n);
    if (!Number.isFinite(ms) || ms < 0) return fallbackIso;
    return new Date(ms).toISOString();
  } catch {
    return fallbackIso;
  }
}

function attrValue(val) {
  if (val === null || val === undefined) return { stringValue: '' };
  if (typeof val === 'boolean') return { boolValue: val };
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Number.isInteger(val) ? { intValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  return { stringValue: canonicalize(val) };
}

function toAttributes(mapObj) {
  const out = [];
  for (const [key, val] of Object.entries(mapObj)) {
    if (val === undefined || val === null) continue;
    out.push({ key, value: attrValue(val) });
  }
  return out;
}

function readAttrMap(attrs) {
  const map = {};
  if (!Array.isArray(attrs)) return map;
  for (const entry of attrs) {
    if (!entry || typeof entry.key !== 'string' || !entry.value) continue;
    const v = entry.value;
    if ('stringValue' in v) map[entry.key] = String(v.stringValue);
    else if ('intValue' in v) map[entry.key] = Number(v.intValue);
    else if ('doubleValue' in v) map[entry.key] = Number(v.doubleValue);
    else if ('boolValue' in v) map[entry.key] = Boolean(v.boolValue);
    else if ('arrayValue' in v && Array.isArray(v.arrayValue?.values)) {
      map[entry.key] = v.arrayValue.values.map((item) => item?.stringValue ?? item?.intValue ?? item?.doubleValue ?? item?.boolValue ?? '');
    }
  }
  return map;
}

/**
 * Exports a flight (or array of flights) to standard OpenTelemetry OTLP/JSON format.
 * Redacts secrets strictly before serialization.
 *
 * @param {object} rawFlight
 * @param {object} [options]
 * @param {boolean} [options.redact=true] Always scrub secrets before exporting (default true).
 * @param {boolean} [options.strictVerify=true] Throw if unredacted secrets remain after scrub.
 * @param {string[]} [options.extraRedactPatterns]
 * @param {string} [options.serviceName='agent-blackbox']
 */
export function exportOtlpJson(rawFlight, options = {}) {
  if (!rawFlight || !Array.isArray(rawFlight.branches) || rawFlight.branches.length === 0) {
    throw new Error('Cannot export OTLP for a flight with no branches.');
  }

  let flight = rawFlight;
  let redactionReport = { totalRedactions: 0, countsByRule: {}, redactedFields: [] };
  if (options.redact !== false) {
    const scrubbed = redactFlight(rawFlight, { extraPatterns: options.extraRedactPatterns });
    flight = scrubbed.flight;
    redactionReport = scrubbed.report;
    if (options.strictVerify !== false) {
      const residual = scanSecrets(JSON.stringify(flight));
      if (!residual.clean) {
        throw new Error(`OTLP redaction verification failed: ${residual.matches.map((m) => m.ruleId).join(', ')}`);
      }
    }
  }

  const traceId = toTraceId(flight.id || flight.title || 'flight');
  const spans = [];
  const flightCreatedMs = Date.parse(flight.createdAt) || Date.now();

  for (const branch of flight.branches) {
    const steps = Array.isArray(branch.steps) ? branch.steps : [];
    const branchSpanId = toSpanId(`${flight.id}:${branch.id}:root`);
    const branchStartNano = isoToUnixNano(branch.createdAt || flight.createdAt, flightCreatedMs);
    const totalLatencyMs = steps.reduce((acc, s) => acc + Math.max(0, Number(s.latencyMs) || 0), 0);
    const branchEndNano = (BigInt(branchStartNano) + BigInt(Math.round(Math.max(1, totalLatencyMs))) * 1_000_000n).toString();
    const branchHasError = branch.metrics?.outcome === 'fail' || branch.metrics?.outcome === 'error';

    // Branch root span (carries lineage metadata for exact lossless round-trip)
    spans.push({
      traceId,
      spanId: branchSpanId,
      parentSpanId: branch.parentBranchId ? toSpanId(`${flight.id}:${branch.parentBranchId}:root`) : '',
      name: `branch:${branch.id}`,
      kind: 1, // SPAN_KIND_INTERNAL
      startTimeUnixNano: branchStartNano,
      endTimeUnixNano: branchEndNano,
      attributes: toAttributes({
        'agent_blackbox.span_role': 'branch',
        'agent_blackbox.flight.id': flight.id,
        'agent_blackbox.flight.title': flight.title,
        'agent_blackbox.flight.description': flight.description || '',
        'agent_blackbox.flight.repo': flight.repo || '',
        'agent_blackbox.flight.agent': flight.agent || '',
        'agent_blackbox.flight.tags': Array.isArray(flight.tags) ? JSON.stringify(flight.tags) : '[]',
        'agent_blackbox.branch.id': branch.id,
        'agent_blackbox.branch.name': branch.name || branch.id,
        'agent_blackbox.branch.label': branch.label || branch.name || branch.id,
        'agent_blackbox.branch.parent_id': branch.parentBranchId || '',
        'agent_blackbox.branch.fork_point': branch.forkPoint !== null && branch.forkPoint !== undefined ? branch.forkPoint : -1,
        'agent_blackbox.branch.fork_note': branch.forkNote || '',
        'agent_blackbox.branch.is_active': branch.id === flight.activeBranchId,
        'gen_ai.request.model': branch.model || flight.model || 'unknown-model',
        'gen_ai.usage.input_tokens': branch.metrics?.inputTokens ?? 0,
        'gen_ai.usage.output_tokens': branch.metrics?.outputTokens ?? 0
      }),
      events: [],
      status: {
        code: branchHasError ? 2 : 1, // STATUS_CODE_ERROR : STATUS_CODE_OK
        message: branchHasError ? `outcome:${branch.metrics?.outcome}` : ''
      }
    });

    let cursorMs = Date.parse(branch.createdAt || flight.createdAt) || flightCreatedMs;
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      const stepSpanId = toSpanId(`${flight.id}:${branch.id}:${i}:${step.stepHash || step.id}`);
      const latencyMs = Math.max(0, Math.round(Number(step.latencyMs) || 0));
      const parsedTs = Date.parse(step.timestamp);
      const startMs = Number.isFinite(parsedTs) ? parsedTs : cursorMs;
      const startNano = (BigInt(Math.max(0, Math.round(startMs))) * 1_000_000n).toString();
      const endNano = (BigInt(startNano) + BigInt(Math.max(1, latencyMs)) * 1_000_000n).toString();
      cursorMs = startMs + latencyMs;

      const isErr = step.type === 'error' || (step.exitCode !== undefined && step.exitCode !== null && step.exitCode !== 0);
      const events = [];
      if (step.patch) {
        events.push({
          timeUnixNano: startNano,
          name: 'file_patch',
          attributes: toAttributes({
            'patch.files': Array.isArray(step.files) ? JSON.stringify(step.files) : '[]',
            'patch.bytes': Buffer.byteLength(step.patch, 'utf8')
          })
        });
      }
      if (isErr) {
        events.push({
          timeUnixNano: endNano,
          name: 'exception',
          attributes: toAttributes({
            'exception.type': step.type,
            'exception.message': String(step.content || step.output || step.title).slice(0, 500)
          })
        });
      }

      spans.push({
        traceId,
        spanId: stepSpanId,
        parentSpanId: branchSpanId,
        name: step.tool ? `tool:${step.tool}` : `step:${step.type}`,
        kind: step.type === 'tool_call' ? 3 : 1, // CLIENT for tool_call, INTERNAL otherwise
        startTimeUnixNano: startNano,
        endTimeUnixNano: endNano,
        attributes: toAttributes({
          'agent_blackbox.span_role': 'step',
          'agent_blackbox.flight.id': flight.id,
          'agent_blackbox.branch.id': branch.id,
          'agent_blackbox.step.index': step.index ?? i,
          'agent_blackbox.step.id': step.id || `step-${i}`,
          'agent_blackbox.step.type': step.type,
          'agent_blackbox.step.title': step.title || '',
          'agent_blackbox.step.content': step.content || '',
          'agent_blackbox.step.latency_ms': latencyMs,
          'agent_blackbox.step.content_hash': step.contentHash || '',
          'agent_blackbox.step.step_hash': step.stepHash || '',
          'agent_blackbox.step.tool': step.tool || '',
          'agent_blackbox.step.args': step.args !== undefined && step.args !== null ? JSON.stringify(step.args) : '',
          'agent_blackbox.step.output': step.output || '',
          'agent_blackbox.step.patch': step.patch || '',
          'agent_blackbox.step.files': Array.isArray(step.files) ? JSON.stringify(step.files) : '',
          'agent_blackbox.step.exit_code': step.exitCode !== undefined && step.exitCode !== null ? step.exitCode : null,
          'agent_blackbox.step.meta': step.meta !== undefined && step.meta !== null ? JSON.stringify(step.meta) : '',
          'gen_ai.request.model': step.model || branch.model || flight.model || 'unknown-model',
          'gen_ai.system': flight.agent || 'coding-agent',
          'gen_ai.usage.input_tokens': step.tokens?.input ?? 0,
          'gen_ai.usage.output_tokens': step.tokens?.output ?? 0,
          'gen_ai.usage.total_tokens': step.tokens?.total ?? ((step.tokens?.input ?? 0) + (step.tokens?.output ?? 0))
        }),
        events,
        status: {
          code: isErr ? 2 : 1,
          message: isErr ? (step.exitCode !== undefined && step.exitCode !== null ? `exit:${step.exitCode}` : 'error') : ''
        }
      });
    }
  }

  const otlp = {
    resourceSpans: [
      {
        resource: {
          attributes: toAttributes({
            'service.name': options.serviceName || 'agent-blackbox',
            'service.version': OTLP_SCOPE_VERSION,
            'gen_ai.system': flight.agent || 'coding-agent',
            'agent_blackbox.flight.id': flight.id,
            'agent_blackbox.flight.title': flight.title,
            'agent_blackbox.redaction.count': redactionReport.totalRedactions
          })
        },
        scopeSpans: [
          {
            scope: {
              name: OTLP_SCOPE_NAME,
              version: OTLP_SCOPE_VERSION
            },
            spans
          }
        ]
      }
    ]
  };

  return { otlp, traceId, spanCount: spans.length, redactionReport };
}

/**
 * Checks if a parsed JSON object looks like an OpenTelemetry OTLP trace payload.
 * @param {any} data
 */
export function isOtlpPayload(data) {
  return Boolean(
    data &&
      typeof data === 'object' &&
      Array.isArray(data.resourceSpans) &&
      data.resourceSpans.some((rs) => Array.isArray(rs?.scopeSpans))
  );
}

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function mapGenericOtlpSpanToStep(span, attrs, index) {
  const name = String(span.name || `span-${index}`);
  let type = 'thought';
  if (attrs['agent_blackbox.step.type'] && STEP_TYPE_SET.has(attrs['agent_blackbox.step.type'])) {
    type = attrs['agent_blackbox.step.type'];
  } else if (span.status?.code === 2 || /error|exception|fail/i.test(name)) {
    type = 'error';
  } else if (/test|pytest|vitest|junit/i.test(name)) {
    type = 'test_run';
  } else if (/patch|edit|diff|write_file/i.test(name)) {
    type = 'file_patch';
  } else if (attrs['gen_ai.tool.name'] || /^tool:/i.test(name) || span.kind === 3) {
    type = 'tool_call';
  } else if (/prompt|user|input/i.test(name)) {
    type = 'prompt';
  } else if (/result|response|output/i.test(name)) {
    type = 'tool_result';
  }

  let latencyMs = Number(attrs['agent_blackbox.step.latency_ms']);
  if (!Number.isFinite(latencyMs) || latencyMs < 0) {
    try {
      const startN = BigInt(String(span.startTimeUnixNano || 0));
      const endN = BigInt(String(span.endTimeUnixNano || 0));
      latencyMs = endN >= startN ? Number((endN - startN) / 1_000_000n) : 0;
    } catch {
      latencyMs = 0;
    }
  }

  const inputTokens = Number(attrs['gen_ai.usage.input_tokens'] ?? attrs['llm.token_count.prompt'] ?? 0) || 0;
  const outputTokens = Number(attrs['gen_ai.usage.output_tokens'] ?? attrs['llm.token_count.completion'] ?? 0) || 0;
  const exitRaw = attrs['agent_blackbox.step.exit_code'];
  const exitCode =
    exitRaw !== undefined && exitRaw !== null && exitRaw !== '' && Number.isFinite(Number(exitRaw))
      ? Number(exitRaw)
      : span.status?.code === 2
        ? 1
        : null;

  const tool = attrs['agent_blackbox.step.tool'] || attrs['gen_ai.tool.name'] || (name.startsWith('tool:') ? name.slice(5) : null);
  const content =
    attrs['agent_blackbox.step.content'] ||
    attrs['gen_ai.prompt'] ||
    attrs['gen_ai.completion'] ||
    (span.status?.message ? String(span.status.message) : '');
  const args = attrs['agent_blackbox.step.args'] ? safeJsonParse(attrs['agent_blackbox.step.args'], attrs['agent_blackbox.step.args']) : null;
  const files = attrs['agent_blackbox.step.files'] ? safeJsonParse(attrs['agent_blackbox.step.files'], null) : null;
  const meta = attrs['agent_blackbox.step.meta'] ? safeJsonParse(attrs['agent_blackbox.step.meta'], null) : null;

  return {
    index: Number.isInteger(attrs['agent_blackbox.step.index']) ? attrs['agent_blackbox.step.index'] : index,
    id: attrs['agent_blackbox.step.id'] || undefined,
    type,
    title: attrs['agent_blackbox.step.title'] || name,
    timestamp: unixNanoToIso(span.startTimeUnixNano, new Date().toISOString()),
    content,
    model: attrs['gen_ai.request.model'] || null,
    tool: tool || null,
    args,
    output: attrs['agent_blackbox.step.output'] || null,
    patch: attrs['agent_blackbox.step.patch'] || null,
    files: Array.isArray(files) ? files : null,
    exitCode,
    tokens: { input: inputTokens, output: outputTokens },
    latencyMs: Math.round(latencyMs),
    meta
  };
}

/**
 * Imports an OpenTelemetry OTLP/JSON payload (string or object) into a hash-chained flight.
 * Preserves multi-branch fork lineage when exported by `agent-blackbox`, and cleanly maps
 * generic OpenTelemetry GenAI spans into a single-branch flight.
 *
 * @param {string|object} input
 * @param {object} [options]
 */
export function importOtlpJson(input, options = {}) {
  const payload = typeof input === 'string' ? JSON.parse(input) : input;
  if (!isOtlpPayload(payload)) {
    throw new Error('Invalid OTLP/JSON payload: expected resourceSpans[].scopeSpans[].spans[].');
  }

  const allSpans = [];
  let resourceAttrs = {};
  for (const rs of payload.resourceSpans) {
    resourceAttrs = { ...resourceAttrs, ...readAttrMap(rs?.resource?.attributes) };
    for (const ss of rs?.scopeSpans || []) {
      for (const span of ss?.spans || []) {
        if (span && typeof span === 'object') {
          allSpans.push({ span, attrs: readAttrMap(span.attributes) });
        }
      }
    }
  }

  if (allSpans.length === 0) {
    throw new Error('OTLP payload contains zero spans.');
  }

  const branchSpans = allSpans.filter((x) => x.attrs['agent_blackbox.span_role'] === 'branch');
  const stepSpans = allSpans.filter((x) => x.attrs['agent_blackbox.span_role'] === 'step');

  // Native agent-blackbox multi-branch lossless reconstruction
  if (branchSpans.length > 0 && stepSpans.length > 0) {
    const rootFirst = [...branchSpans].sort((a, b) => {
      const aHasParent = Boolean(a.attrs['agent_blackbox.branch.parent_id']);
      const bHasParent = Boolean(b.attrs['agent_blackbox.branch.parent_id']);
      if (aHasParent !== bHasParent) return aHasParent ? 1 : -1;
      const af = Number(a.attrs['agent_blackbox.branch.fork_point'] ?? -1);
      const bf = Number(b.attrs['agent_blackbox.branch.fork_point'] ?? -1);
      return af - bf;
    });

    const primaryAttrs = rootFirst[0].attrs;
    const stepsByBranch = new Map();
    for (const entry of stepSpans) {
      const bId = entry.attrs['agent_blackbox.branch.id'] || primaryAttrs['agent_blackbox.branch.id'] || 'main';
      if (!stepsByBranch.has(bId)) stepsByBranch.set(bId, []);
      stepsByBranch.get(bId).push(entry);
    }
    for (const list of stepsByBranch.values()) {
      list.sort((a, b) => {
        const ai = Number(a.attrs['agent_blackbox.step.index'] ?? 0);
        const bi = Number(b.attrs['agent_blackbox.step.index'] ?? 0);
        return ai - bi;
      });
    }

    const tags = safeJsonParse(primaryAttrs['agent_blackbox.flight.tags'], ['otlp']);
    const rootBranchId = primaryAttrs['agent_blackbox.branch.id'] || 'main';
    const rec = new FlightRecorder({
      id: options.id || primaryAttrs['agent_blackbox.flight.id'] || resourceAttrs['agent_blackbox.flight.id'],
      title: options.title || primaryAttrs['agent_blackbox.flight.title'] || resourceAttrs['agent_blackbox.flight.title'] || 'Imported OTLP Flight',
      description: primaryAttrs['agent_blackbox.flight.description'] || '',
      repo: options.repo || primaryAttrs['agent_blackbox.flight.repo'] || 'workspace/otlp',
      agent: options.agent || primaryAttrs['agent_blackbox.flight.agent'] || resourceAttrs['gen_ai.system'] || 'otel-agent',
      model: options.model || primaryAttrs['gen_ai.request.model'] || 'unknown-model',
      tags: Array.isArray(tags) ? tags : ['otlp'],
      branchId: rootBranchId,
      branchName: primaryAttrs['agent_blackbox.branch.name'] || 'Branch A · Main',
      createdAt: unixNanoToIso(rootFirst[0].span.startTimeUnixNano, new Date().toISOString())
    });
    rec.flight.branches[0].label = primaryAttrs['agent_blackbox.branch.label'] || 'Branch A';

    const rootSteps = stepsByBranch.get(rootBranchId) || [];
    for (let i = 0; i < rootSteps.length; i += 1) {
      rec.recordStep(mapGenericOtlpSpanToStep(rootSteps[i].span, rootSteps[i].attrs, i));
    }

    let flight = rec.snapshot();
    let activeBranchId = primaryAttrs['agent_blackbox.branch.is_active'] ? rootBranchId : null;

    // Order forked branches topologically so parent branches exist first
    const addedIds = new Set([rootBranchId]);
    const pending = rootFirst.slice(1);
    let safety = 0;
    while (pending.length > 0 && safety < pending.length * 4 + 4) {
      safety += 1;
      const item = pending.shift();
      const ba = item.attrs;
      const bId = ba['agent_blackbox.branch.id'];
      const parentId = ba['agent_blackbox.branch.parent_id'] || rootBranchId;
      if (!addedIds.has(parentId) && pending.some((p) => p.attrs['agent_blackbox.branch.id'] === parentId)) {
        pending.push(item);
        continue;
      }
      const rawFork = Number(ba['agent_blackbox.branch.fork_point'] ?? 0);
      const parentBranch = flight.branches.find((b) => b.id === parentId) || flight.branches[0];
      const forkPoint = Math.max(0, Math.min(rawFork >= 0 ? rawFork : 0, parentBranch.steps.length));
      const allBranchSteps = (stepsByBranch.get(bId) || []).map((e, idx) => mapGenericOtlpSpanToStep(e.span, e.attrs, idx));
      const suffix = allBranchSteps.slice(forkPoint);

      const forked = forkFlight(flight, {
        sourceBranchId: parentBranch.id,
        atStep: forkPoint,
        newBranchId: bId,
        name: ba['agent_blackbox.branch.name'] || bId,
        label: ba['agent_blackbox.branch.label'] || bId,
        model: ba['gen_ai.request.model'] || flight.model,
        note: ba['agent_blackbox.branch.fork_note'] || '',
        steps: suffix
      });
      flight = forked.flight;
      addedIds.add(bId);
      if (ba['agent_blackbox.branch.is_active']) {
        activeBranchId = bId;
      }
    }

    if (activeBranchId) {
      flight.activeBranchId = activeBranchId;
    }

    return {
      flight,
      format: 'otlp',
      importedSteps: stepSpans.length,
      importedBranches: flight.branches.length
    };
  }

  // Generic OpenTelemetry GenAI spans import
  const ordered = [...allSpans].sort((a, b) => {
    try {
      const an = BigInt(String(a.span.startTimeUnixNano || 0));
      const bn = BigInt(String(b.span.startTimeUnixNano || 0));
      return an < bn ? -1 : an > bn ? 1 : 0;
    } catch {
      return 0;
    }
  });

  const rec = new FlightRecorder({
    id: options.id || resourceAttrs['agent_blackbox.flight.id'],
    title: options.title || resourceAttrs['agent_blackbox.flight.title'] || resourceAttrs['service.name'] || 'Imported OTLP Trace',
    description: `Imported ${ordered.length} spans from OpenTelemetry OTLP/JSON`,
    repo: options.repo || 'workspace/otlp',
    agent: options.agent || resourceAttrs['gen_ai.system'] || resourceAttrs['service.name'] || 'otel-agent',
    model: options.model || ordered.find((x) => x.attrs['gen_ai.request.model'])?.attrs['gen_ai.request.model'] || 'unknown-model',
    tags: options.tags || ['imported', 'otlp']
  });

  for (let i = 0; i < ordered.length; i += 1) {
    rec.recordStep(mapGenericOtlpSpanToStep(ordered[i].span, ordered[i].attrs, i));
  }

  const flight = rec.snapshot();
  return {
    flight,
    format: 'otlp',
    importedSteps: ordered.length,
    importedBranches: 1
  };
}

/**
 * Writes a redacted OTLP/JSON export file atomically to disk.
 * @param {object} flight
 * @param {string} outPath
 * @param {object} [options]
 */
export function writeOtlpFile(flight, outPath, options = {}) {
  const result = exportOtlpJson(flight, options);
  const content = JSON.stringify(result.otlp, null, 2);
  const abs = atomicWriteFileSync(path.resolve(outPath), content);
  return { ...result, outPath: abs, bytes: Buffer.byteLength(content, 'utf8') };
}

/**
 * Reads an OTLP/JSON file from disk and imports it as a flight.
 * @param {string} filePath
 * @param {object} [options]
 */
export function readOtlpFile(filePath, options = {}) {
  const raw = fs.readFileSync(path.resolve(filePath), 'utf8');
  return importOtlpJson(raw, options);
}
