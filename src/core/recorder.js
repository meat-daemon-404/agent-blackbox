/**
 * Content-Addressed Flight Recorder & Step Store.
 * Records coding agent sessions as ordered, SHA-256 hash-chained step events.
 * Zero external dependencies — uses node:crypto and node:fs only.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const WINDOWS_RESERVED_ID_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

/**
 * Atomically writes text content to a target path via temp file + rename.
 * Ensures crashes or interrupts never leave truncated JSON files behind.
 * @param {string} targetPath
 * @param {string} content
 */
export function atomicWriteFileSync(targetPath, content) {
  const abs = path.resolve(targetPath);
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmpName = `.${path.basename(abs)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, abs);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
  return abs;
}

export const STEP_TYPES = Object.freeze([
  'prompt',
  'thought',
  'tool_call',
  'tool_result',
  'file_patch',
  'test_run',
  'error',
  'decision'
]);

const STEP_TYPE_SET = new Set(STEP_TYPES);

/**
 * Deterministic canonical JSON serialization with sorted object keys.
 * Ensures identical payloads always yield identical SHA-256 hashes.
 * @param {any} value
 * @returns {string}
 */
export function canonicalize(value, seen = new WeakSet()) {
  if (value === null || typeof value === 'bigint') {
    return typeof value === 'bigint' ? JSON.stringify(value.toString()) : 'null';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'null';
  }
  if (typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (seen.has(value)) {
    throw new TypeError('Cannot canonicalize circular structure.');
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return '[' + value.map((item) => (item === undefined ? 'null' : canonicalize(item, seen))).join(',') + ']';
    }
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k], seen)).join(',') + '}';
  } finally {
    seen.delete(value);
  }
}

/**
 * Computes SHA-256 hex digest of a string or canonicalized object.
 * @param {any} value
 * @returns {string}
 */
export function sha256(value) {
  const input = typeof value === 'string' ? value : canonicalize(value);
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

/**
 * Normalizes a step's token usage object.
 * @param {object} [tokens]
 */
export function normalizeTokens(tokens = {}) {
  const input = Math.max(0, Math.round(Number(tokens.input ?? tokens.prompt_tokens ?? 0) || 0));
  const output = Math.max(0, Math.round(Number(tokens.output ?? tokens.completion_tokens ?? 0) || 0));
  const totalRaw = Number(tokens.total ?? tokens.total_tokens);
  const total = Number.isFinite(totalRaw) && totalRaw >= input + output ? Math.round(totalRaw) : input + output;
  return { input, output, total };
}

/**
 * Parses a unified diff patch into basic file & line statistics.
 * @param {string} patch
 */
export function parsePatchStats(patch) {
  if (typeof patch !== 'string' || !patch.trim()) {
    return { files: [], additions: 0, deletions: 0 };
  }
  const files = new Set();
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith('+++ b/')) {
      files.add(line.slice(6).trim());
    } else if (line.startsWith('+++ ') && !line.startsWith('+++ /dev/null')) {
      files.add(line.slice(4).trim());
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      additions += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deletions += 1;
    }
  }
  return { files: [...files], additions, deletions };
}

/**
 * Computes aggregate metrics for an ordered list of steps.
 * @param {Array<object>} steps
 */
export function computeBranchMetrics(steps) {
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let totalLatencyMs = 0;
  let errorCount = 0;
  let patchCount = 0;
  let testRuns = 0;
  let testsPassed = 0;
  let testsFailed = 0;
  let additions = 0;
  let deletions = 0;
  const touchedFiles = new Set();
  const typeCounts = {};

  for (const step of steps) {
    const t = normalizeTokens(step.tokens);
    inputTokens += t.input;
    outputTokens += t.output;
    totalTokens += t.total;
    totalLatencyMs += Math.max(0, Number(step.latencyMs) || 0);
    typeCounts[step.type] = (typeCounts[step.type] || 0) + 1;

    if (step.type === 'error' || (step.exitCode !== undefined && step.exitCode !== null && step.exitCode !== 0 && step.type !== 'test_run')) {
      errorCount += 1;
    }
    if (step.type === 'file_patch' || step.patch) {
      patchCount += 1;
      const stats = parsePatchStats(step.patch || '');
      additions += stats.additions;
      deletions += stats.deletions;
      for (const f of stats.files) touchedFiles.add(f);
      if (Array.isArray(step.files)) {
        for (const f of step.files) touchedFiles.add(f);
      }
    }
    if (step.type === 'test_run') {
      testRuns += 1;
      if (step.exitCode === 0) testsPassed += 1;
      else testsFailed += 1;
    }
  }

  const lastTest = [...steps].reverse().find((s) => s.type === 'test_run');
  const outcome = lastTest
    ? (lastTest.exitCode === 0 ? 'pass' : 'fail')
    : (errorCount > 0 ? 'error' : 'completed');

  return {
    stepCount: steps.length,
    inputTokens,
    outputTokens,
    totalTokens,
    totalLatencyMs: Math.round(totalLatencyMs),
    errorCount,
    patchCount,
    additions,
    deletions,
    touchedFiles: [...touchedFiles],
    testRuns,
    testsPassed,
    testsFailed,
    outcome,
    typeCounts
  };
}

/**
 * Builds the canonical hashable payload for a step (excludes chain hashes).
 * @param {object} step
 */
export function stepContentPayload(step) {
  return {
    type: step.type,
    title: step.title || '',
    content: step.content ?? '',
    model: step.model ?? null,
    tool: step.tool ?? null,
    args: step.args ?? null,
    output: step.output ?? null,
    patch: step.patch ?? null,
    files: step.files ?? null,
    exitCode: step.exitCode ?? null,
    tokens: normalizeTokens(step.tokens),
    latencyMs: Math.max(0, Number(step.latencyMs) || 0),
    meta: step.meta ?? null
  };
}

/**
 * Creates a single hash-chained step object.
 * @param {object} input
 * @param {number} index
 * @param {string|null} prevHash
 */
export function createStepRecord(input, index, prevHash = null) {
  const type = STEP_TYPE_SET.has(input.type) ? input.type : 'thought';
  const payload = stepContentPayload({ ...input, type });
  const contentHash = sha256(payload);
  const stepHash = sha256({
    index,
    prevHash: prevHash || 'GENESIS',
    contentHash
  });

  const step = {
    index,
    id: input.id || `step-${String(index).padStart(3, '0')}-${contentHash.slice(0, 8)}`,
    type,
    title: input.title || `${type} #${index}`,
    timestamp: input.timestamp || new Date().toISOString(),
    content: payload.content,
    tokens: payload.tokens,
    latencyMs: payload.latencyMs,
    contentHash,
    prevHash: prevHash || null,
    stepHash
  };

  if (payload.model !== null) step.model = payload.model;
  if (payload.tool !== null) step.tool = payload.tool;
  if (payload.args !== null) step.args = payload.args;
  if (payload.output !== null) step.output = payload.output;
  if (payload.patch !== null) step.patch = payload.patch;
  if (payload.files !== null) step.files = payload.files;
  if (payload.exitCode !== null) step.exitCode = payload.exitCode;
  if (payload.meta !== null) step.meta = payload.meta;

  return step;
}

/**
 * Verifies the SHA-256 content address and hash chain of a branch's steps.
 * @param {object} branch
 * @returns {{ valid: boolean, branchId: string, stepCount: number, errors: Array<{ index: number, reason: string, expected: string, actual: string }> }}
 */
export function verifyBranchIntegrity(branch) {
  const errors = [];
  let prevHash = null;
  const steps = Array.isArray(branch?.steps) ? branch.steps : [];

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step.index !== i) {
      errors.push({ index: i, reason: 'index_mismatch', expected: String(i), actual: String(step.index) });
    }
    const expectedContentHash = sha256(stepContentPayload(step));
    if (step.contentHash !== expectedContentHash) {
      errors.push({
        index: i,
        reason: 'content_hash_mismatch',
        expected: expectedContentHash,
        actual: String(step.contentHash)
      });
    }
    if ((step.prevHash || null) !== (prevHash || null)) {
      errors.push({
        index: i,
        reason: 'prev_hash_mismatch',
        expected: String(prevHash),
        actual: String(step.prevHash)
      });
    }
    const expectedStepHash = sha256({
      index: i,
      prevHash: prevHash || 'GENESIS',
      contentHash: expectedContentHash
    });
    if (step.stepHash !== expectedStepHash) {
      errors.push({
        index: i,
        reason: 'step_hash_mismatch',
        expected: expectedStepHash,
        actual: String(step.stepHash)
      });
    }
    prevHash = step.stepHash;
  }

  return {
    valid: errors.length === 0,
    branchId: branch?.id || 'unknown',
    stepCount: steps.length,
    headHash: prevHash,
    errors
  };
}

/**
 * Verifies all branches inside a flight document.
 * @param {object} flight
 */
export function verifyFlightIntegrity(flight) {
  const branches = Array.isArray(flight?.branches) ? flight.branches : [];
  const results = branches.map((b) => verifyBranchIntegrity(b));
  return {
    valid: results.length > 0 && results.every((r) => r.valid),
    flightId: flight?.id || 'unknown',
    branchCount: branches.length,
    branches: results
  };
}

/**
 * FlightRecorder manages creating flights and appending content-addressed steps.
 */
export class FlightRecorder {
  /**
   * @param {object} options
   * @param {string} [options.id]
   * @param {string} options.title
   * @param {string} [options.repo]
   * @param {string} [options.description]
   * @param {string} [options.agent]
   * @param {string} [options.model]
   * @param {string[]} [options.tags]
   * @param {string} [options.branchId]
   * @param {string} [options.branchName]
   * @param {string} [options.createdAt]
   */
  constructor(options = {}) {
    const createdAt = options.createdAt || new Date().toISOString();
    const slug = (options.title || 'flight')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'flight';
    const shortId = sha256(`${slug}:${createdAt}:${Math.random()}`).slice(0, 6);

    const branchId = options.branchId || 'main';
    this.flight = {
      schemaVersion: '1.0.0',
      id: options.id || `${slug}-${shortId}`,
      title: options.title || 'Untitled Agent Flight',
      description: options.description || '',
      repo: options.repo || 'workspace/local',
      agent: options.agent || 'coding-agent',
      model: options.model || 'unknown-model',
      tags: Array.isArray(options.tags) ? [...options.tags] : [],
      createdAt,
      updatedAt: createdAt,
      activeBranchId: branchId,
      branches: [
        {
          id: branchId,
          name: options.branchName || 'Branch A · Main',
          label: 'Branch A',
          model: options.model || 'unknown-model',
          parentBranchId: null,
          forkPoint: null,
          forkBaseHash: null,
          forkNote: null,
          createdAt,
          steps: [],
          metrics: computeBranchMetrics([])
        }
      ],
      redaction: {
        redacted: false,
        totalRedactions: 0,
        countsByRule: {}
      }
    };
  }

  getBranch(branchId = this.flight.activeBranchId) {
    const branch = this.flight.branches.find((b) => b.id === branchId);
    if (!branch) {
      throw new Error(`Branch not found: ${branchId}`);
    }
    return branch;
  }

  /**
   * Appends a step to a branch and updates its SHA-256 chain and metrics.
   * @param {object} stepInput
   * @param {string} [branchId]
   */
  recordStep(stepInput, branchId = this.flight.activeBranchId) {
    const branch = this.getBranch(branchId);
    const index = branch.steps.length;
    const prevHash = index > 0 ? branch.steps[index - 1].stepHash : null;
    const step = createStepRecord(
      {
        ...stepInput,
        model: stepInput.model ?? branch.model ?? this.flight.model
      },
      index,
      prevHash
    );
    branch.steps.push(step);
    branch.metrics = computeBranchMetrics(branch.steps);
    this.flight.updatedAt = step.timestamp;
    return step;
  }

  /**
   * Finalizes and returns a deep-cloned flight snapshot.
   */
  snapshot() {
    return structuredClone(this.flight);
  }

  /**
   * Creates a FlightRecorder from an existing flight object.
   * @param {object} flight
   */
  static fromJSON(flight) {
    const rec = new FlightRecorder({ title: flight.title, id: flight.id });
    rec.flight = structuredClone(flight);
    for (const branch of rec.flight.branches) {
      branch.metrics = computeBranchMetrics(branch.steps || []);
    }
    return rec;
  }
}

/**
 * Local file-backed StepStore storing flights as JSON + content-addressed object blobs.
 */
export class FlightStore {
  /**
   * @param {string} [rootDir]
   */
  constructor(rootDir = path.resolve(process.cwd(), '.agent-blackbox')) {
    this.rootDir = rootDir;
    this.flightsDir = path.join(rootDir, 'flights');
    this.objectsDir = path.join(rootDir, 'objects');
  }

  ensureDirs() {
    fs.mkdirSync(this.flightsDir, { recursive: true });
    fs.mkdirSync(this.objectsDir, { recursive: true });
  }

  flightPath(flightId) {
    const raw = String(flightId ?? '').trim();
    if (!raw || raw === '.' || raw === '..' || raw.includes('..') || raw.includes('/') || raw.includes('\\')) {
      throw new Error(`Invalid flight ID: "${flightId}"`);
    }
    const safeId = raw.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.+$/, '');
    if (!safeId || WINDOWS_RESERVED_ID_RE.test(safeId)) {
      throw new Error(`Reserved or empty flight ID: "${flightId}"`);
    }
    const resolved = path.resolve(this.flightsDir, `${safeId}.json`);
    const root = path.resolve(this.flightsDir);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      throw new Error(`Invalid flight path for ID: "${flightId}"`);
    }
    return resolved;
  }

  objectPath(contentHash) {
    const hash = String(contentHash ?? '').toLowerCase();
    if (!SHA256_HEX_RE.test(hash)) {
      throw new Error(`Invalid SHA-256 content hash: "${contentHash}"`);
    }
    const prefix = hash.slice(0, 2);
    return path.join(this.objectsDir, prefix, `${hash}.json`);
  }

  putObject(contentHash, payload) {
    this.ensureDirs();
    const file = this.objectPath(contentHash);
    if (!fs.existsSync(file)) {
      atomicWriteFileSync(file, canonicalize(payload));
    }
    return file;
  }

  getObject(contentHash) {
    const file = this.objectPath(contentHash);
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }

  saveFlight(flight) {
    if (!flight || typeof flight !== 'object' || !flight.id) {
      throw new Error('Cannot save flight without an id.');
    }
    this.ensureDirs();
    for (const branch of flight.branches || []) {
      branch.metrics = computeBranchMetrics(branch.steps || []);
      for (const step of branch.steps || []) {
        if (step.contentHash && SHA256_HEX_RE.test(String(step.contentHash))) {
          this.putObject(step.contentHash, stepContentPayload(step));
        }
      }
    }
    const target = this.flightPath(flight.id);
    atomicWriteFileSync(target, JSON.stringify(flight, null, 2));
    return target;
  }

  loadFlight(flightId) {
    let target;
    try {
      target = this.flightPath(flightId);
    } catch {
      return null;
    }
    if (!fs.existsSync(target)) {
      return null;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.branches)) {
        throw new Error('Malformed flight document (missing branches array).');
      }
      return parsed;
    } catch (err) {
      throw new Error(`Corrupt flight file for "${flightId}": ${err.message}`);
    }
  }

  deleteFlight(flightId) {
    let target;
    try {
      target = this.flightPath(flightId);
    } catch {
      return false;
    }
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
      return true;
    }
    return false;
  }

  listFlights(options = {}) {
    this.ensureDirs();
    const entries = fs.readdirSync(this.flightsDir).filter((f) => f.endsWith('.json'));
    const flights = [];
    const warnings = [];
    for (const file of entries) {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(this.flightsDir, file), 'utf8'));
        if (!data || typeof data !== 'object' || !data.id || !Array.isArray(data.branches)) {
          warnings.push({ file, error: 'Malformed flight schema' });
          continue;
        }
        const primary = data.branches[0];
        flights.push({
          id: data.id,
          title: data.title,
          description: data.description || '',
          repo: data.repo || '',
          agent: data.agent || '',
          model: data.model || '',
          tags: Array.isArray(data.tags) ? data.tags : [],
          createdAt: data.createdAt,
          updatedAt: data.updatedAt,
          branchCount: data.branches.length,
          activeBranchId: data.activeBranchId,
          redacted: Boolean(data.redaction?.redacted),
          totalRedactions: data.redaction?.totalRedactions || 0,
          branches: data.branches.map((b) => ({
            id: b.id,
            name: b.name,
            label: b.label || b.name,
            model: b.model || data.model,
            parentBranchId: b.parentBranchId ?? null,
            forkPoint: b.forkPoint ?? null,
            metrics: b.metrics || computeBranchMetrics(Array.isArray(b.steps) ? b.steps : [])
          })),
          primaryOutcome: primary?.metrics?.outcome || 'unknown'
        });
      } catch (err) {
        warnings.push({ file, error: err.message });
      }
    }
    flights.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    if (options.includeWarnings) {
      return { flights, warnings };
    }
    return flights;
  }
}
