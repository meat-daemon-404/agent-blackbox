import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { FlightRecorder } from '../src/core/recorder.js';
import { forkFlight } from '../src/core/forker.js';
import { computeFlightStats, computeMaxForkDepth, buildWaterfallSpans, percentile } from '../src/core/stats.js';
import { exportAgentcastHtml } from '../src/core/exporter.js';
import { buildAuthRefreshDemo } from '../src/demo/flights.js';
import { createServer } from '../src/server.js';

test('percentile and computeMaxForkDepth handle edge cases and multi-level forks', () => {
  assert.equal(percentile([], 50), 0);
  assert.equal(percentile([10, 20, 30, 40, 100], 50), 30);
  assert.equal(percentile([10, 20, 30, 40, 100], 95), 100);

  const branches = [
    { id: 'root', parentBranchId: null },
    { id: 'b1', parentBranchId: 'root' },
    { id: 'b2', parentBranchId: 'b1' },
    { id: 'c1', parentBranchId: 'c2' },
    { id: 'c2', parentBranchId: 'c1' } // cycle guard
  ];
  assert.equal(computeMaxForkDepth(branches), 2);
});

test('computeFlightStats calculates P50/P95 latency, tool frequency, fork depth, and redactions', () => {
  const demo = buildAuthRefreshDemo();
  const { flight: deep } = forkFlight(demo, {
    sourceBranchId: 'branch-b-single-flight',
    atStep: 7,
    newBranchId: 'branch-c-epoch',
    name: 'Branch C · Epoch Guard',
    inject: { type: 'tool_call', tool: 'read_file', title: 'Re-read', content: 'check epoch', latencyMs: 5000 }
  });

  const stats = computeFlightStats(deep, { totalRedactions: 9, countsByRule: { openai_key: 1 } });
  assert.equal(stats.branchCount, 3);
  assert.equal(stats.maxForkDepth, 2);
  assert.ok(stats.p50LatencyMs > 0);
  assert.ok(stats.p95LatencyMs >= stats.p50LatencyMs);
  assert.equal(stats.maxLatencyMs, 5000);
  assert.ok(stats.toolCallsTotal >= 5);
  assert.equal(stats.redactionHits, 9);
  assert.equal(stats.toolFrequency[0].count >= stats.toolFrequency[stats.toolFrequency.length - 1].count, true);
});

test('buildWaterfallSpans produces contiguous proportional spans', () => {
  const wf = buildWaterfallSpans([
    { index: 0, type: 'prompt', title: 'Start', latencyMs: 100, tokens: { total: 50 } },
    { index: 1, type: 'tool_call', title: 'Search', tool: 'grep', latencyMs: 300, tokens: { total: 120 } },
    { index: 2, type: 'test_run', title: 'Test', latencyMs: 600, tokens: { total: 200 }, exitCode: 0 }
  ]);
  assert.equal(wf.totalMs, 1000);
  assert.equal(wf.spans[0].offsetPct, 0);
  assert.equal(wf.spans[1].startMs, 100);
  assert.equal(wf.spans[2].endMs, 1000);
  assert.equal(wf.spans[2].widthPct, 60);
});

test('exportAgentcastHtml v2.0 works for single-branch and multi-branch flights with Waterfall & SBS diff', () => {
  // Single branch compatibility
  const rec = new FlightRecorder({ id: 'single-v2', title: 'Single Branch Flight' });
  rec.recordStep({ type: 'prompt', title: 'Ask', content: 'Check bug', latencyMs: 100, tokens: { input: 50, output: 0 } });
  rec.recordStep({ type: 'test_run', title: 'Run', output: 'PASS', exitCode: 0, latencyMs: 400, tokens: { input: 80, output: 20 } });
  const single = exportAgentcastHtml(rec.snapshot());
  assert.ok(single.html.includes('id="waterfall-view"'));
  assert.ok(single.html.includes('id="waterfall-svg"'));
  assert.equal(single.comparison, null);
  assert.equal(single.flight_stats.maxForkDepth, 0);
  assert.ok(!/(?:src|href)=["']https?:\/\//i.test(single.html));

  // Multi-branch with patches
  const multi = exportAgentcastHtml(buildAuthRefreshDemo());
  assert.ok(multi.html.includes('id="patch-sbs-card"'));
  assert.ok(multi.html.includes('id="patch-sbs-grid"'));
  assert.ok(multi.flight_stats.maxForkDepth >= 1);
  assert.ok(multi.flight_stats.redactionHits >= 4);

  const script = [...multi.html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  assert.doesNotThrow(() => new vm.Script(script));
});

test('GET /api/flights/:id/stats and CLI stats return flight_stats JSON', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-v2-'));
  const server = createServer({ storeDir: tmpDir, seedDemos: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/flights/auth-refresh-race-debug/stats`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.flight_stats.p50LatencyMs > 0);
    assert.ok(data.flight_stats.p95LatencyMs >= data.flight_stats.p50LatencyMs);
    assert.equal(data.flight_stats.maxForkDepth, 1);
    assert.ok(data.waterfallByBranch['branch-b-single-flight'].spans.length > 0);

    const cliOut = execFileSync(
      process.execPath,
      ['src/cli.js', 'stats', 'auth-refresh-race-debug', '--store', tmpDir],
      { encoding: 'utf8' }
    );
    const parsed = JSON.parse(cliOut);
    assert.equal(parsed.flightId, 'auth-refresh-race-debug');
    assert.equal(parsed.branchCount, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
