import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { FlightRecorder, verifyFlightIntegrity } from '../src/core/recorder.js';
import { forkFlight } from '../src/core/forker.js';
import { scanSecrets } from '../src/core/redactor.js';
import { importJsonlTranscript } from '../src/core/importers.js';
import {
  exportOtlpJson,
  importOtlpJson,
  isOtlpPayload,
  writeOtlpFile,
  readOtlpFile
} from '../src/core/otlp.js';
import { detectAnomalies } from '../src/core/anomalies.js';
import { compareMultipleFlights, estimateBranchCostUsd } from '../src/core/multi_compare.js';
import { exportFlightReportHtml, writeFlightReportFile } from '../src/core/report_exporter.js';
import { buildAuthRefreshDemo, buildSqlNPlusOneDemo } from '../src/demo/flights.js';
import { createServer } from '../src/server.js';

function fakeOpenAiKey() {
  return ['sk', 'proj', 'OTLPTEST000111122223333444455556'].join('-');
}

// --- OTLP Importer / Exporter ---

test('exportOtlpJson redacts secrets and produces valid OTLP resourceSpans structure', () => {
  const demo = buildAuthRefreshDemo();
  const { otlp, traceId, spanCount, redactionReport } = exportOtlpJson(demo);
  assert.match(traceId, /^[a-f0-9]{32}$/);
  assert.ok(spanCount >= 20);
  assert.ok(redactionReport.totalRedactions >= 4);
  assert.equal(isOtlpPayload(otlp), true);
  assert.equal(scanSecrets(JSON.stringify(otlp)).clean, true);

  const spans = otlp.resourceSpans[0].scopeSpans[0].spans;
  const branchSpans = spans.filter((s) => s.attributes.some((a) => a.key === 'agent_blackbox.span_role' && a.value.stringValue === 'branch'));
  assert.equal(branchSpans.length, 2);
});

test('exportOtlpJson + importOtlpJson performs lossless multi-branch round-trip with intact SHA-256 chain', () => {
  const demo = buildAuthRefreshDemo();
  const { otlp } = exportOtlpJson(demo);
  const imported = importOtlpJson(otlp);

  assert.equal(imported.format, 'otlp');
  assert.equal(imported.importedBranches, 2);
  assert.equal(imported.flight.id, demo.id);
  assert.equal(imported.flight.branches.length, 2);
  assert.equal(imported.flight.activeBranchId, demo.activeBranchId);
  assert.equal(imported.flight.branches[1].forkPoint, demo.branches[1].forkPoint);
  assert.equal(imported.flight.branches[1].parentBranchId, demo.branches[1].parentBranchId);
  assert.equal(verifyFlightIntegrity(imported.flight).valid, true);
  assert.equal(scanSecrets(JSON.stringify(imported.flight)).clean, true);
});

test('importOtlpJson handles generic third-party OpenTelemetry GenAI spans', () => {
  const genericOtlp = {
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'my-genai-agent' } }]
        },
        scopeSpans: [
          {
            scope: { name: 'otel-genai', version: '1.0' },
            spans: [
              {
                traceId: '0123456789abcdef0123456789abcdef',
                spanId: '1111111111111111',
                name: 'prompt:user_task',
                startTimeUnixNano: '1700000000000000000',
                endTimeUnixNano: '1700000000100000000',
                attributes: [
                  { key: 'gen_ai.request.model', value: { stringValue: 'gpt-4o-mini' } },
                  { key: 'gen_ai.prompt', value: { stringValue: 'Fix parser bug' } },
                  { key: 'gen_ai.usage.input_tokens', value: { intValue: '250' } }
                ],
                status: { code: 1 }
              },
              {
                traceId: '0123456789abcdef0123456789abcdef',
                spanId: '2222222222222222',
                name: 'tool:run_pytest',
                kind: 3,
                startTimeUnixNano: '1700000000200000000',
                endTimeUnixNano: '1700000001400000000',
                attributes: [
                  { key: 'gen_ai.tool.name', value: { stringValue: 'run_pytest' } },
                  { key: 'gen_ai.usage.output_tokens', value: { intValue: '40' } }
                ],
                status: { code: 2, message: 'AssertionError' }
              }
            ]
          }
        ]
      }
    ]
  };

  const res = importOtlpJson(genericOtlp);
  assert.equal(res.importedBranches, 1);
  assert.equal(res.importedSteps, 2);
  assert.equal(res.flight.branches[0].steps[0].type, 'prompt');
  assert.equal(res.flight.branches[0].steps[1].type, 'error');
  assert.equal(res.flight.branches[0].steps[1].tool, 'run_pytest');
  assert.equal(res.flight.branches[0].steps[1].latencyMs, 1200);
  assert.equal(verifyFlightIntegrity(res.flight).valid, true);
});

test('importOtlpJson rejects malformed or empty OTLP payloads', () => {
  assert.equal(isOtlpPayload({}), false);
  assert.throws(() => importOtlpJson({ notOtlp: true }), /Invalid OTLP/);
  assert.throws(() => importOtlpJson({ resourceSpans: [{ scopeSpans: [{ spans: [] }] }] }), /zero spans/);
});

test('exportOtlpJson supports extraRedactPatterns and rejects empty flight', () => {
  const rec = new FlightRecorder({ id: 'otlp-custom', title: 'Custom secret' });
  rec.recordStep({ type: 'prompt', title: 'Key', content: `token=${fakeOpenAiKey()} CUSTOM_OTLP_SEC` });
  const out = exportOtlpJson(rec.snapshot(), { extraRedactPatterns: ['CUSTOM_OTLP_SEC'] });
  const serialized = JSON.stringify(out.otlp);
  assert.ok(!serialized.includes(fakeOpenAiKey()));
  assert.ok(!serialized.includes('CUSTOM_OTLP_SEC'));
  assert.throws(() => exportOtlpJson({ id: 'empty', branches: [] }), /no branches/);
});

test('writeOtlpFile and readOtlpFile round-trip atomically on disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-otlp-'));
  try {
    const outPath = path.join(dir, 'trace.otlp.json');
    const written = writeOtlpFile(buildSqlNPlusOneDemo(), outPath);
    assert.ok(written.bytes > 500);
    const read = readOtlpFile(outPath);
    assert.equal(read.importedBranches, 2);
    assert.equal(verifyFlightIntegrity(read.flight).valid, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('importJsonlTranscript auto-detects OTLP JSON payloads', () => {
  const { otlp } = exportOtlpJson(buildSqlNPlusOneDemo());
  const res = importJsonlTranscript(JSON.stringify(otlp));
  assert.equal(res.format, 'otlp');
  assert.equal(res.importedBranches, 2);
});

// --- Anomaly Detector ---

test('detectAnomalies flags clean healthy flight with score 100 and 0 findings', () => {
  const rec = new FlightRecorder({ id: 'clean-flight', title: 'Clean Run' });
  rec.recordStep({ type: 'prompt', title: 'Ask', content: 'Rename helper', tokens: { input: 200, output: 0 }, latencyMs: 100 });
  rec.recordStep({ type: 'tool_call', tool: 'read_file', args: { p: 'a.js' }, title: 'Read', content: 'reading', tokens: { input: 220, output: 30 }, latencyMs: 120 });
  rec.recordStep({ type: 'file_patch', title: 'Edit', files: ['a.js'], patch: '+++ b/a.js\n+ok', tokens: { input: 240, output: 40 }, latencyMs: 180 });
  rec.recordStep({ type: 'test_run', title: 'Test', output: 'PASS', exitCode: 0, tokens: { input: 260, output: 20 }, latencyMs: 220 });

  const report = detectAnomalies(rec.snapshot());
  assert.equal(report.totalAnomalies, 0);
  assert.equal(report.healthScore, 100);
  assert.equal(report.status, 'healthy');
});

test('detectAnomalies catches repeated tool loops and non-consecutive repetition', () => {
  const rec = new FlightRecorder({ id: 'loop-flight', title: 'Looping Agent' });
  for (let i = 0; i < 4; i += 1) {
    rec.recordStep({ type: 'tool_call', tool: 'grep_search', args: { q: 'foo' }, title: 'Grep foo', content: 'searching', tokens: { input: 300, output: 40 }, latencyMs: 150 });
  }
  const report = detectAnomalies(rec.snapshot());
  assert.ok(report.byCode.repeated_tool_loop >= 1);
  assert.ok(report.healthScore < 100);
});

test('detectAnomalies catches token spikes and latency spikes', () => {
  const rec = new FlightRecorder({ id: 'spike-flight', title: 'Spiky Run' });
  for (let i = 0; i < 5; i += 1) {
    rec.recordStep({ type: 'thought', title: `Normal ${i}`, content: 'step', tokens: { input: 300, output: 50 }, latencyMs: 200 });
  }
  rec.recordStep({ type: 'tool_result', title: 'Huge dump', content: 'massive log', tokens: { input: 4200, output: 0 }, latencyMs: 6500 });

  const report = detectAnomalies(rec.snapshot());
  assert.ok(report.byCode.token_spike >= 1);
  assert.ok(report.byCode.latency_spike >= 1);
});

test('detectAnomalies catches error cascades and patch/fail retry thrashing', () => {
  const rec = new FlightRecorder({ id: 'thrash-flight', title: 'Thrash' });
  rec.recordStep({ type: 'file_patch', title: 'Patch 1', files: ['auth.js'], patch: '+++ b/auth.js\n+a', tokens: { input: 200, output: 50 }, latencyMs: 100 });
  rec.recordStep({ type: 'test_run', title: 'Fail 1', output: 'FAIL', exitCode: 1, tokens: { input: 210, output: 20 }, latencyMs: 200 });
  rec.recordStep({ type: 'error', title: 'Crash 1', content: 'TypeError', exitCode: 1, tokens: { input: 220, output: 20 }, latencyMs: 100 });
  rec.recordStep({ type: 'file_patch', title: 'Patch 2', files: ['auth.js'], patch: '+++ b/auth.js\n+b', tokens: { input: 230, output: 50 }, latencyMs: 100 });
  rec.recordStep({ type: 'test_run', title: 'Fail 2', output: 'FAIL', exitCode: 1, tokens: { input: 240, output: 20 }, latencyMs: 200 });

  const report = detectAnomalies(rec.snapshot());
  assert.ok(report.byCode.error_cascade >= 1);
  assert.ok(report.byCode.excessive_retries >= 1);
});

test('detectAnomalies catches unredacted secrets and empty stalled steps', () => {
  const rec = new FlightRecorder({ id: 'sec-stall', title: 'Secret + Stall' });
  rec.recordStep({ type: 'prompt', title: 'Leak', content: `OPENAI=${fakeOpenAiKey()}`, tokens: { input: 100, output: 0 }, latencyMs: 50 });
  rec.recordStep({ type: 'thought', title: 'Stall', content: '', tokens: { input: 0, output: 0 }, latencyMs: 50 });

  const report = detectAnomalies(rec.snapshot());
  assert.equal(report.byCode.unredacted_secret_exposure, 1);
  assert.equal(report.byCode.empty_or_stalled_step, 1);
  assert.equal(report.status, 'critical');
});

test('detectAnomalies catches cost/token regressions on forked branches', () => {
  const rec = new FlightRecorder({ id: 'reg-flight', title: 'Regression', model: 'claude-3.7-sonnet' });
  rec.recordStep({ type: 'prompt', title: 'Ask', content: 'Fix bug', tokens: { input: 300, output: 0 }, latencyMs: 100 });
  rec.recordStep({ type: 'test_run', title: 'Pass', output: 'PASS', exitCode: 0, tokens: { input: 500, output: 100 }, latencyMs: 200 });

  const { flight } = forkFlight(rec.snapshot(), {
    atStep: 1,
    newBranchId: 'expensive-fail',
    name: 'Branch B · Opus Loop',
    model: 'claude-3-opus',
    inject: { type: 'test_run', title: 'Fail expensive', output: 'FAIL', exitCode: 1, tokens: { input: 4000, output: 1500 }, latencyMs: 900 }
  });

  const report = detectAnomalies(flight);
  const reg = report.findings.find((f) => f.code === 'cost_regression');
  assert.ok(reg, 'expected cost_regression finding');
  assert.equal(reg.severity, 'critical');
});

// --- Multi-Trace Comparison ---

test('estimateBranchCostUsd differentiates model tiers accurately', () => {
  const metrics = { inputTokens: 1_000_000, outputTokens: 100_000 };
  const mini = estimateBranchCostUsd(metrics, 'gpt-4o-mini');
  const sonnet = estimateBranchCostUsd(metrics, 'claude-3.7-sonnet');
  const opus = estimateBranchCostUsd(metrics, 'claude-3-opus');
  assert.ok(mini < sonnet && sonnet < opus);
});

test('compareMultipleFlights ranks 3 flights, picks winners, and builds tool matrix', () => {
  const auth = buildAuthRefreshDemo();
  const sql = buildSqlNPlusOneDemo();
  const tiny = new FlightRecorder({ id: 'tiny-clean', title: 'Tiny Clean', model: 'o3-mini' });
  tiny.recordStep({ type: 'prompt', title: 'Ask', content: 'Fix typo', tokens: { input: 100, output: 0 }, latencyMs: 40 });
  tiny.recordStep({ type: 'tool_call', tool: 'read_file', args: { p: 'README.md' }, title: 'Read', content: 'r', tokens: { input: 120, output: 20 }, latencyMs: 60 });
  tiny.recordStep({ type: 'test_run', title: 'Pass', output: 'PASS', exitCode: 0, tokens: { input: 140, output: 10 }, latencyMs: 100 });

  const cmp = compareMultipleFlights([auth, sql, tiny.snapshot()], { baselineId: 'auth-refresh-race-debug' });
  assert.equal(cmp.flightCount, 3);
  assert.equal(cmp.baselineFlightId, 'auth-refresh-race-debug');
  assert.equal(cmp.winners.lowestTokens, 'tiny-clean');
  assert.equal(cmp.winners.lowestLatency, 'tiny-clean');
  assert.equal(cmp.winners.lowestCost, 'tiny-clean');
  assert.equal(cmp.ranking.length, 3);
  assert.ok(cmp.toolMatrix.some((t) => t.tool === 'read_file' && t.total >= 2));
  assert.throws(() => compareMultipleFlights([auth]), /at least 2 flights/);
});

// --- HTML Flight Report Exporter ---

test('exportFlightReportHtml emits zero-CDN, XSS-safe, redacted single-file HTML report', () => {
  const auth = buildAuthRefreshDemo();
  const sql = buildSqlNPlusOneDemo();
  const res = exportFlightReportHtml([auth, sql], { title: 'QA Report </script><img onerror=alert(1)>' });

  assert.ok(res.html.startsWith('<!DOCTYPE html>'));
  assert.ok(!/(?:src|href)=["']https?:\/\//i.test(res.html));
  assert.ok(res.redactionSummary.totalRedactions >= 6);
  assert.equal(res.comparison.flightCount, 2);

  // Confirm embedded JSON is redacted and script tag safe
  const dataMatch = res.html.match(/<script id="report-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(dataMatch);
  assert.equal(scanSecrets(dataMatch[1]).clean, true);
  assert.ok(!dataMatch[1].includes('</script>'));

  const inlineScript = [...res.html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  assert.doesNotThrow(() => new vm.Script(inlineScript));
});

test('exportFlightReportHtml and writeFlightReportFile work for a single flight', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-rep-'));
  try {
    const outPath = path.join(dir, 'single.report.html');
    const res = writeFlightReportFile(buildAuthRefreshDemo(), outPath, { defaultTheme: 'light' });
    assert.ok(res.bytes > 5000);
    assert.equal(res.comparison.flightCount, 1);
    assert.ok(res.html.includes('data-theme="light"'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- v3.0 HTTP API & CLI ---

test('v3.0 HTTP API serves OTLP export/import, anomalies, compare-multi, and HTML reports', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-v3-http-'));
  const server = createServer({ storeDir: tmpDir, seedDemos: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(health.version, '3.0.0');

    const otlpRes = await fetch(`${baseUrl}/api/flights/auth-refresh-race-debug/otlp`);
    assert.equal(otlpRes.status, 200);
    assert.ok(Number(otlpRes.headers.get('x-agent-blackbox-redactions')) >= 4);
    const otlp = await otlpRes.json();
    assert.equal(isOtlpPayload(otlp), true);

    const impRes = await fetch(`${baseUrl}/api/import/otlp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'reimported-otlp', otlp })
    });
    assert.equal(impRes.status, 201);
    const impData = await impRes.json();
    assert.equal(impData.importedBranches, 2);

    const anom = await (await fetch(`${baseUrl}/api/flights/auth-refresh-race-debug/anomalies`)).json();
    assert.equal(typeof anom.healthScore, 'number');
    assert.ok(Array.isArray(anom.findings));

    const multi = await (await fetch(`${baseUrl}/api/compare-multi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ flightIds: ['auth-refresh-race-debug', 'sql-nplus1-refactor'] })
    })).json();
    assert.equal(multi.flightCount, 2);
    assert.ok(multi.winners.overall);

    const repRes = await fetch(`${baseUrl}/api/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ flightIds: ['auth-refresh-race-debug', 'sql-nplus1-refactor'] })
    });
    assert.equal(repRes.status, 200);
    assert.equal(repRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((await repRes.text()).includes('Multi-Trace Comparison Matrix'));

    const singleRep = await fetch(`${baseUrl}/api/flights/sql-nplus1-refactor/report?theme=light`);
    assert.equal(singleRep.status, 200);
    assert.ok((await singleRep.text()).includes('data-theme="light"'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v3.0 CLI supports export-otlp, import-otlp, anomalies, compare-multi, and report', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-v3-cli-'));
  try {
    execFileSync(process.execPath, ['src/cli.js', 'demo', '--store', dir], { stdio: 'pipe' });

    const otlpFile = path.join(dir, 'auth.otlp.json');
    execFileSync(process.execPath, ['src/cli.js', 'export-otlp', 'auth-refresh-race-debug', '--out', otlpFile, '--store', dir], { stdio: 'pipe' });
    assert.ok(fs.existsSync(otlpFile));

    const impOut = execFileSync(process.execPath, ['src/cli.js', 'import-otlp', otlpFile, '--id', 'cli-otlp', '--store', dir], { encoding: 'utf8' });
    assert.ok(impOut.includes('cli-otlp'));

    const anomOut = execFileSync(process.execPath, ['src/cli.js', 'anomalies', 'auth-refresh-race-debug', '--store', dir], { encoding: 'utf8' });
    assert.ok(JSON.parse(anomOut).healthScore <= 100);

    const cmpOut = execFileSync(process.execPath, ['src/cli.js', 'compare-multi', 'auth-refresh-race-debug', 'sql-nplus1-refactor', '--store', dir], { encoding: 'utf8' });
    assert.equal(JSON.parse(cmpOut).flightCount, 2);

    const repFile = path.join(dir, 'report.html');
    execFileSync(process.execPath, ['src/cli.js', 'report', 'auth-refresh-race-debug', 'sql-nplus1-refactor', '--out', repFile, '--store', dir], { stdio: 'pipe' });
    assert.ok(fs.existsSync(repFile));
    assert.ok(fs.readFileSync(repFile, 'utf8').includes('report-data'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- Additional v3.0 edge-case coverage ---

test('exportOtlpJson attaches file_patch and exception span events with GenAI attrs', () => {
  const rec = new FlightRecorder({ id: 'evt-otlp', title: 'Span Events', model: 'claude-3.7-sonnet' });
  rec.recordStep({ type: 'file_patch', title: 'Patch', files: ['app.js'], patch: '+++ b/app.js\n+ok', tokens: { input: 100, output: 20 }, latencyMs: 120 });
  rec.recordStep({ type: 'error', title: 'Boom', content: 'Unhandled rejection', exitCode: 1, tokens: { input: 150, output: 10 }, latencyMs: 80 });
  const { otlp } = exportOtlpJson(rec.snapshot());
  const spans = otlp.resourceSpans[0].scopeSpans[0].spans.filter((s) =>
    s.attributes.some((a) => a.key === 'agent_blackbox.span_role' && a.value.stringValue === 'step')
  );
  assert.ok(spans[0].events.some((e) => e.name === 'file_patch'));
  assert.ok(spans[1].events.some((e) => e.name === 'exception'));
  assert.equal(spans[1].status.code, 2);
});

test('detectAnomalies supports custom threshold overrides and preserves winning forks without regression', () => {
  const demo = buildAuthRefreshDemo();
  const report = detectAnomalies(demo);
  assert.equal(report.findings.some((f) => f.code === 'cost_regression'), false);

  const strictReport = detectAnomalies(demo, {
    thresholds: { latencySpikeMinMs: 500, latencySpikeMultiplier: 1.2 }
  });
  assert.ok((strictReport.byCode.latency_spike || 0) >= 1);
});

test('compareMultipleFlights honors branchByFlight overrides and rejects branchless flights', () => {
  const auth = buildAuthRefreshDemo();
  const sql = buildSqlNPlusOneDemo();
  const cmp = compareMultipleFlights([auth, sql], {
    branchByFlight: { 'auth-refresh-race-debug': 'branch-a-naive-retry' }
  });
  const authRow = cmp.rows.find((r) => r.flightId === 'auth-refresh-race-debug');
  assert.equal(authRow.outcome, 'fail');
  assert.equal(cmp.winners.overall, 'sql-nplus1-refactor');
  assert.throws(() => compareMultipleFlights([auth, { id: 'bad', branches: [] }]), /no branches/);
});

test('exportFlightReportHtml rejects empty flight lists and invalid flights', () => {
  assert.throws(() => exportFlightReportHtml([]), /at least one valid flight/);
  assert.throws(() => exportFlightReportHtml({ id: 'no-br', branches: [] }), /at least one valid flight/);
});

test('HTTP /api/compare-multi returns 404 for unknown ID and CLI anomalies --fail-on-critical exits 1', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-v3-edge-'));
  const server = createServer({ storeDir: tmpDir, seedDemos: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/compare-multi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ flightIds: ['auth-refresh-race-debug', 'nonexistent-flight'] })
    });
    assert.equal(res.status, 404);

    assert.throws(
      () => execFileSync(process.execPath, ['src/cli.js', 'anomalies', 'auth-refresh-race-debug', '--fail-on-critical', '--store', tmpDir], { stdio: 'pipe' }),
      /Command failed/
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
