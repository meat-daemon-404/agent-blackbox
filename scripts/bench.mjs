/**
 * Lightweight performance benchmark for agent-blackbox core pipeline.
 * Usage: node scripts/bench.mjs
 */

import { performance } from 'node:perf_hooks';
import { FlightRecorder, verifyFlightIntegrity } from '../src/core/recorder.js';
import { redactFlight } from '../src/core/redactor.js';
import { exportAgentcastHtml } from '../src/core/exporter.js';
import { buildAuthRefreshDemo } from '../src/demo/flights.js';

const STEPS = 500;
const t0 = performance.now();
const rec = new FlightRecorder({ id: 'bench-flight', title: 'Benchmark 500 steps' });
for (let i = 0; i < STEPS; i += 1) {
  rec.recordStep({
    type: i % 5 === 0 ? 'file_patch' : i % 3 === 0 ? 'tool_result' : 'thought',
    title: `Step #${i}`,
    content: `Reasoning trace for iteration ${i} with token=ghp_${'A'.repeat(24)}`,
    patch: i % 5 === 0 ? `--- a/file${i}.js\n+++ b/file${i}.js\n@@ -1 +1 @@\n-old\n+new${i}` : null,
    tokens: { input: 300 + i, output: 80 },
    latencyMs: 120 + (i % 7) * 50
  });
}
const flight = rec.snapshot();
const recordMs = performance.now() - t0;

const t1 = performance.now();
const integrity = verifyFlightIntegrity(flight);
const verifyMs = performance.now() - t1;

const t2 = performance.now();
const { report } = redactFlight(flight);
const redactMs = performance.now() - t2;

const demo = buildAuthRefreshDemo();
const t3 = performance.now();
const exp = exportAgentcastHtml(demo);
const exportMs = performance.now() - t3;

console.log(JSON.stringify({
  steps: STEPS,
  recordMs: Number(recordMs.toFixed(2)),
  recordStepsPerSec: Math.round((STEPS / recordMs) * 1000),
  verifyValid: integrity.valid,
  verifyMs: Number(verifyMs.toFixed(2)),
  redactCount: report.totalRedactions,
  redactMs: Number(redactMs.toFixed(2)),
  demoExportBytes: Buffer.byteLength(exp.html, 'utf8'),
  demoExportMs: Number(exportMs.toFixed(2))
}, null, 2));
