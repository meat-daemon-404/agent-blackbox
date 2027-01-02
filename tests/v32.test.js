import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  FlightRecorder,
  FlightStore,
  compareMultipleFlights,
  evaluateRegressionGate,
  formatCompareSummaryMarkdown,
  exportOtlpJson,
  createOtlpReceiver,
  isLoopbackHost,
  getDemoFlights,
  scanSecrets
} from '../src/index.js';

function synthKey(prefix, suffix) {
  return [prefix, 'TEST', suffix].join('-');
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFlight({ id, title, model = 'claude-3.7-sonnet', inputTokens, outputTokens, latencyMs, outcome = 'pass' }) {
  const rec = new FlightRecorder({ id, title, model });
  rec.recordStep({
    type: 'prompt',
    title: 'Prompt',
    content: 'Fix issue',
    tokens: { input: inputTokens, output: 0 },
    latencyMs: 50
  });
  rec.recordStep({
    type: 'test_run',
    title: 'Tests',
    output: outcome === 'pass' ? 'PASS' : 'FAIL',
    exitCode: outcome === 'pass' ? 0 : 1,
    tokens: { input: 0, output: outputTokens },
    latencyMs
  });
  return rec.snapshot();
}

function postRaw(urlStr, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: 'POST',
        headers: {
          'Content-Length': buf.length,
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // keep text
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    req.end(buf);
  });
}

function getJson(urlStr) {
  return new Promise((resolve, reject) => {
    http.get(urlStr, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, headers: res.headers, json: JSON.parse(text) });
      });
    }).on('error', reject);
  });
}

test('compareMultipleFlights computes costDeltaPct including zero-cost baseline edge case', () => {
  const f1 = makeFlight({ id: 'base', title: 'Base', inputTokens: 0, outputTokens: 0, latencyMs: 100 });
  const f2 = makeFlight({ id: 'cand', title: 'Cand', inputTokens: 1000, outputTokens: 500, latencyMs: 200 });
  const cmp = compareMultipleFlights([f1, f2], { baselineId: 'base' });
  const baseRow = cmp.rows.find((r) => r.flightId === 'base');
  const candRow = cmp.rows.find((r) => r.flightId === 'cand');
  assert.equal(baseRow.deltasVsBaseline.costDeltaPct, 0);
  assert.equal(candRow.deltasVsBaseline.costDeltaPct, 100);
  assert.equal(candRow.deltasVsBaseline.latencyDeltaPct, 66.7);
});

test('evaluateRegressionGate passes when all thresholds are respected', () => {
  const demos = getDemoFlights();
  const cmp = compareMultipleFlights(demos, { baselineId: 'auth-refresh-race-debug' });
  const gate = evaluateRegressionGate(cmp, {
    maxCostPct: 10,
    maxLatencyPct: 10,
    maxHealthDrop: 5
  });
  assert.equal(gate.schema, 'agent-blackbox.regression-gate/3.2');
  assert.equal(gate.evaluated, true);
  assert.equal(gate.passed, true);
  assert.equal(gate.breaches.length, 0);
});

test('evaluateRegressionGate reports breaches on cost, latency, and health regressions', () => {
  const base = makeFlight({
    id: 'baseline-fast',
    title: 'Baseline',
    model: 'o3-mini',
    inputTokens: 1000,
    outputTokens: 200,
    latencyMs: 200,
    outcome: 'pass'
  });
  const bad = makeFlight({
    id: 'candidate-regressed',
    title: 'Regressed',
    model: 'claude-3.7-opus',
    inputTokens: 4000,
    outputTokens: 2000,
    latencyMs: 2000,
    outcome: 'fail'
  });
  // Add an error cascade + empty stalled step so healthScore drops clearly below baseline
  bad.branches[0].steps.push(
    { index: 2, type: 'error', title: 'Crash 1', content: 'Unhandled error', latencyMs: 100, tokens: { input: 0, output: 0, total: 0 } },
    { index: 3, type: 'error', title: 'Crash 2', content: 'Timeout error', latencyMs: 100, tokens: { input: 0, output: 0, total: 0 } },
    { index: 4, type: 'thought', title: 'Stall', content: '', latencyMs: 0, tokens: { input: 0, output: 0, total: 0 } }
  );
  const cmp = compareMultipleFlights([base, bad], { baselineId: 'baseline-fast' });
  const gate = evaluateRegressionGate(cmp, {
    maxCostPct: 20,
    maxLatencyPct: 25,
    maxHealthDrop: 5
  });
  assert.equal(gate.passed, false);
  const metrics = gate.breaches.map((b) => b.metric).sort();
  assert.deepEqual(metrics, ['costPct', 'healthDrop', 'latencyPct']);
});

test('evaluateRegressionGate handles unevaluated mode and rejects invalid thresholds', () => {
  const cmp = compareMultipleFlights(getDemoFlights());
  const emptyGate = evaluateRegressionGate(cmp, {});
  assert.equal(emptyGate.evaluated, false);
  assert.equal(emptyGate.passed, true);

  assert.throws(() => evaluateRegressionGate(cmp, { maxCostPct: -1 }), /Invalid maxCostPct/);
  assert.throws(() => evaluateRegressionGate(cmp, { maxLatencyPct: NaN }), /Invalid maxLatencyPct/);
  assert.throws(() => evaluateRegressionGate(null, {}), /requires a valid compareMultipleFlights/);
});

test('formatCompareSummaryMarkdown renders table, Pareto frontier, and gate breaches', () => {
  const cmp = compareMultipleFlights(getDemoFlights(), { baselineId: 'sql-nplus1-refactor' });
  const gate = evaluateRegressionGate(cmp, { maxCostPct: 10, maxLatencyPct: 10 });
  const md = formatCompareSummaryMarkdown(cmp, gate);
  assert.match(md, /## agent-blackbox Multi-Trace Comparison/);
  assert.match(md, /\*\*Regression Gate\*\*: \*\*FAIL\*\*/);
  assert.match(md, /\*\*Pareto Frontier \(cost vs latency\)\*\*:/);
  assert.match(md, /\[FAIL\]/);
  assert.match(md, /auth-refresh-race-debug/);
});

test('CLI compare-multi enforces regression gate exit codes and writes --summary-md', () => {
  const dir = makeTempDir('ab-v32-cli-');
  try {
    const base = makeFlight({ id: 'cli-base', title: 'Base', inputTokens: 1000, outputTokens: 200, latencyMs: 150 });
    const cand = makeFlight({ id: 'cli-cand', title: 'Cand', inputTokens: 5000, outputTokens: 1000, latencyMs: 900 });
    const fBase = path.join(dir, 'base.json');
    const fCand = path.join(dir, 'cand.json');
    const fMd = path.join(dir, 'summary.md');
    fs.writeFileSync(fBase, JSON.stringify(base), 'utf8');
    fs.writeFileSync(fCand, JSON.stringify(cand), 'utf8');

    // Breach case -> exits 1 and writes summary markdown
    const failRun = spawnSync(
      process.execPath,
      ['src/cli.js', 'compare-multi', fBase, fCand, '--baseline', 'cli-base', '--fail-on-cost-pct', '15', '--summary-md', fMd],
      { encoding: 'utf8' }
    );
    assert.equal(failRun.status, 1);
    const parsedFail = JSON.parse(failRun.stdout);
    assert.equal(parsedFail.gate.passed, false);
    assert.ok(fs.existsSync(fMd));
    assert.match(fs.readFileSync(fMd, 'utf8'), /\*\*FAIL\*\*/);

    // Passing case with stdout markdown (`--summary-md -`)
    const passRun = spawnSync(
      process.execPath,
      ['src/cli.js', 'compare-multi', fBase, fCand, '--baseline', 'cli-base', '--fail-on-cost-pct', '500', '--summary-md', '-'],
      { encoding: 'utf8' }
    );
    assert.equal(passRun.status, 0);
    assert.match(passRun.stdout, /\*\*PASS\*\*/);

    // Invalid flag -> exits 1
    const badFlag = spawnSync(
      process.execPath,
      ['src/cli.js', 'compare-multi', fBase, fCand, '--fail-on-cost-pct'],
      { encoding: 'utf8' }
    );
    assert.equal(badFlag.status, 1);
    assert.match(badFlag.stderr, /Missing or invalid numeric value/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('isLoopbackHost allows loopback addresses and rejects wildcard/external hosts', () => {
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('127.0.0.42'), true);
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('::1'), true);
  assert.equal(isLoopbackHost('[::1]'), true);
  assert.equal(isLoopbackHost('0.0.0.0'), false);
  assert.equal(isLoopbackHost('::'), false);
  assert.equal(isLoopbackHost('192.168.1.10'), false);
  assert.equal(isLoopbackHost('example.com'), false);
});

test('createOtlpReceiver dry-run mode validates, scrubs secrets, and never writes to disk', async () => {
  const dir = makeTempDir('ab-v32-otlp-dry-');
  const fakeKey = synthKey('sk', 'OTLPDRYRUN0123456789ABCDEF');
  const rec = new FlightRecorder({ id: 'otlp-dry-flight', title: 'Dry Run Secret Trace' });
  rec.recordStep({ type: 'prompt', title: 'Prompt', content: `Use api key ${fakeKey}`, latencyMs: 20 });
  rec.recordStep({ type: 'test_run', title: 'Test', output: 'PASS', exitCode: 0, latencyMs: 80 });
  // Export WITHOUT prior redaction so receiver itself must scrub it!
  const { otlp } = exportOtlpJson(rec.snapshot(), { redact: false, strictVerify: false });

  const server = createOtlpReceiver({ dryRun: true, storeDir: dir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const h0 = await getJson(`${base}/health`);
    assert.equal(h0.status, 200);
    assert.equal(h0.headers['x-content-type-options'], 'nosniff');
    assert.equal(h0.json.mode, 'dry-run');
    assert.equal(h0.json.acceptedTraces, 0);

    const res = await postRaw(`${base}/v1/traces`, JSON.stringify(otlp), {
      'Content-Type': 'application/json'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.agentBlackbox.dryRun, true);
    assert.equal(res.json.agentBlackbox.persisted, false);
    assert.equal(res.json.agentBlackbox.clean, true);
    assert.ok(res.json.agentBlackbox.redactionsScrubbed >= 1);
    assert.equal(res.text.includes(fakeKey), false);

    // Ensure disk store remained untouched
    assert.deepEqual(fs.readdirSync(dir), []);

    const receipts = await getJson(`${base}/v1/receipts`);
    assert.equal(receipts.status, 200);
    assert.equal(receipts.json.receipts.length, 1);
    assert.equal(server.getStats().acceptedTraces, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createOtlpReceiver enforces Content-Type, body size limit, JSON/OTLP schema, and HTTP methods', async () => {
  const server = createOtlpReceiver({ dryRun: true, maxBodyBytes: 256 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    // 405 Method Not Allowed on GET /v1/traces
    const m405 = await getJson(`${base}/v1/traces`);
    assert.equal(m405.status, 405);

    // 415 Unsupported Media Type on protobuf
    const m415 = await postRaw(`${base}/v1/traces`, 'binary', { 'Content-Type': 'application/x-protobuf' });
    assert.equal(m415.status, 415);

    // 413 Payload Too Large
    const m413 = await postRaw(`${base}/v1/traces`, JSON.stringify({ pad: 'a'.repeat(400) }), {
      'Content-Type': 'application/json'
    });
    assert.equal(m413.status, 413);

    // 400 Invalid JSON
    const m400Json = await postRaw(`${base}/v1/traces`, '{bad-json', {
      'Content-Type': 'application/json'
    });
    assert.equal(m400Json.status, 400);

    // 400 Non-OTLP JSON
    const m400Otlp = await postRaw(`${base}/v1/traces`, JSON.stringify({ hello: 'world' }), {
      'Content-Type': 'application/json'
    });
    assert.equal(m400Otlp.status, 400);

    // 404 unknown route
    const m404 = await getJson(`${base}/v1/unknown`);
    assert.equal(m404.status, 404);

    assert.equal(server.getStats().rejectedTraces, 5);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('createOtlpReceiver persist mode scrubs custom extraRedactPatterns and saves clean flight', async () => {
  const dir = makeTempDir('ab-v32-otlp-persist-');
  const customToken = ['CORP', 'SECRET', '987654'].join('_');
  const rec = new FlightRecorder({ id: 'otlp-persist-demo', title: 'Persist Mode' });
  rec.recordStep({ type: 'prompt', title: 'Init', content: `token=${customToken}`, latencyMs: 10 });
  const { otlp } = exportOtlpJson(rec.snapshot(), { redact: false, strictVerify: false });

  const server = createOtlpReceiver({
    dryRun: false,
    storeDir: dir,
    extraRedactPatterns: [customToken]
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await postRaw(`http://127.0.0.1:${port}/v1/traces`, JSON.stringify(otlp), {
      'Content-Type': 'application/json'
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.agentBlackbox.dryRun, false);
    assert.equal(res.json.agentBlackbox.persisted, true);
    assert.ok(res.json.agentBlackbox.redactionsScrubbed >= 1);

    const store = new FlightStore(dir);
    const loaded = store.loadFlight(res.json.agentBlackbox.flightId);
    assert.ok(loaded);
    const serialized = JSON.stringify(loaded);
    assert.equal(serialized.includes(customToken), false);
    assert.equal(scanSecrets(serialized).clean, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createOtlpReceiver rejects invalid maxBodyBytes', () => {
  assert.throws(() => createOtlpReceiver({ maxBodyBytes: 0 }), /Invalid maxBodyBytes/);
  assert.throws(() => createOtlpReceiver({ maxBodyBytes: -5 }), /Invalid maxBodyBytes/);
});

test('CLI otlp-serve refuses non-loopback host by default and validates --max-bytes', () => {
  const nonLoopback = spawnSync(
    process.execPath,
    ['src/cli.js', 'otlp-serve', '--host', '0.0.0.0'],
    { encoding: 'utf8' }
  );
  assert.equal(nonLoopback.status, 1);
  assert.match(nonLoopback.stderr, /Refusing non-loopback bind host/);

  const badMax = spawnSync(
    process.execPath,
    ['src/cli.js', 'otlp-serve', '--max-bytes', 'abc'],
    { encoding: 'utf8' }
  );
  assert.equal(badMax.status, 1);
  assert.match(badMax.stderr, /Invalid --max-bytes/);

  const helpOut = execFileSync(process.execPath, ['src/cli.js', '--help'], { encoding: 'utf8' });
  assert.match(helpOut, /otlp-serve/);
  assert.match(helpOut, /--fail-on-cost-pct/);
});
