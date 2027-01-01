import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import {
  computeParetoFrontier,
  buildBranchScatterPoints,
  compareMultipleFlights,
  exportFlightReportHtml,
  importJsonlTranscript,
  importJsonlStream,
  getDemoFlights,
  scanSecrets,
  verifyFlightIntegrity
} from '../src/index.js';

function synthKey(prefix, suffix) {
  return [prefix, 'TEST', suffix].join('-');
}

test('computeParetoFrontier returns empty result for empty or invalid input', () => {
  const empty = computeParetoFrontier([]);
  assert.deepEqual(empty, { frontier: [], dominated: [], ids: [] });

  const bad = computeParetoFrontier([null, { id: 'x', totalLatencyMs: NaN, estimatedCostUsd: 0.1 }]);
  assert.deepEqual(bad, { frontier: [], dominated: [], ids: [] });
});

test('computeParetoFrontier separates non-dominated and dominated points accurately', () => {
  const pts = [
    { id: 'slow-expensive', totalLatencyMs: 9000, estimatedCostUsd: 0.08, outcome: 'fail' },
    { id: 'fast-expensive', totalLatencyMs: 1200, estimatedCostUsd: 0.05, outcome: 'pass' },
    { id: 'mid-mid', totalLatencyMs: 3000, estimatedCostUsd: 0.02, outcome: 'pass' },
    { id: 'slow-cheap', totalLatencyMs: 6000, estimatedCostUsd: 0.005, outcome: 'pass' },
    { id: 'dominated-by-mid', totalLatencyMs: 4000, estimatedCostUsd: 0.03, outcome: 'pass' }
  ];
  const res = computeParetoFrontier(pts, { xKey: 'totalLatencyMs', yKey: 'estimatedCostUsd' });
  assert.deepEqual(res.ids, ['fast-expensive', 'mid-mid', 'slow-cheap']);
  assert.deepEqual(res.dominated.map((p) => p.id).sort(), ['dominated-by-mid', 'slow-expensive']);
});

test('computeParetoFrontier supports passOnly and maximize modes', () => {
  const pts = [
    { id: 'fail-cheap', totalLatencyMs: 500, estimatedCostUsd: 0.001, outcome: 'fail' },
    { id: 'pass-a', totalLatencyMs: 2000, estimatedCostUsd: 0.01, outcome: 'pass' },
    { id: 'pass-b', totalLatencyMs: 1000, estimatedCostUsd: 0.02, outcome: 'pass' }
  ];
  const passOnly = computeParetoFrontier(pts, { passOnly: true });
  assert.deepEqual(passOnly.ids, ['pass-b', 'pass-a']);

  const maxMode = computeParetoFrontier(pts, { minimizeX: false, minimizeY: false });
  assert.deepEqual(maxMode.ids, ['pass-b', 'pass-a']);
});

test('computeParetoFrontier keeps true ties on the frontier', () => {
  const pts = [
    { id: 'tie-1', totalLatencyMs: 1000, estimatedCostUsd: 0.01, outcome: 'pass' },
    { id: 'tie-2', totalLatencyMs: 1000, estimatedCostUsd: 0.01, outcome: 'pass' },
    { id: 'worse', totalLatencyMs: 1200, estimatedCostUsd: 0.02, outcome: 'pass' }
  ];
  const res = computeParetoFrontier(pts);
  assert.equal(res.frontier.length, 2);
  assert.deepEqual(res.dominated.map((p) => p.id), ['worse']);
});

test('compareMultipleFlights includes branchPoints and Pareto metadata for demo flights', () => {
  const demos = getDemoFlights();
  const cmp = compareMultipleFlights(demos);
  assert.equal(cmp.schema, 'agent-blackbox.multi-compare/3.1');
  assert.equal(cmp.branchPoints.length, 4);
  assert.ok(Array.isArray(cmp.pareto.allBranchIds));
  assert.ok(cmp.pareto.allBranchIds.includes('sql-nplus1-refactor::branch-b-batched-any'));
  assert.equal(cmp.pareto.allBranchIds.length, 1);
  assert.deepEqual(cmp.pareto.activeBranchIds, ['sql-nplus1-refactor::branch-b-batched-any']);
  assert.deepEqual(cmp.pareto.passBranchIds, ['sql-nplus1-refactor::branch-b-batched-any']);

  const allPts = buildBranchScatterPoints(demos);
  assert.equal(allPts.filter((p) => p.isActive).length, 2);
});

test('exportFlightReportHtml embeds Pareto scatter SVG, controls, and zero secrets/CDNs (multi & single flight)', () => {
  const demos = getDemoFlights();
  const multi = exportFlightReportHtml(demos);
  assert.match(multi.html, /id="pareto-chart"/);
  assert.match(multi.html, /id="pareto-tabs"/);
  assert.match(multi.html, /id="pareto-tip"/);
  assert.match(multi.html, /agent-blackbox v3\.1/);
  assert.equal(/(?:src|href)=["']https?:\/\//i.test(multi.html), false);
  const dataMatch = multi.html.match(/<script id="report-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(dataMatch);
  const parsed = JSON.parse(dataMatch[1]);
  assert.equal(parsed.schema, 'agent-blackbox.report/3.1');
  assert.equal(parsed.comparison.branchPoints.length, 4);
  assert.equal(scanSecrets(JSON.stringify(parsed)).clean, true);

  // Single multi-branch flight should also emit Pareto data for Branch A vs Branch B
  const single = exportFlightReportHtml(demos[0]);
  assert.equal(single.comparison.branchPoints.length, 2);
  assert.ok(single.comparison.pareto.allBranchIds.length >= 1);
});

test('importJsonlStream streams generic JSONL with BOM, CRLF, and matches sync importer steps', async () => {
  const lines = [
    { type: 'prompt', title: 'Task', content: 'Fix auth race', tokens: { input: 100, output: 0 }, latencyMs: 10 },
    { type: 'tool_call', title: 'Read', tool: 'read_file', args: { path: 'auth.js' }, latencyMs: 25 },
    { type: 'test_run', title: 'Test', output: 'PASS', exitCode: 0, tokens: { input: 50, output: 30 }, latencyMs: 120 }
  ];
  const raw = '\uFEFF' + lines.map((l) => JSON.stringify(l)).join('\r\n') + '\r\n';
  // Split mid-line and mid-BOM to prove streaming chunk boundary safety
  const chunks = [];
  for (let i = 0; i < raw.length; i += 17) chunks.push(raw.slice(i, i + 17));

  const seen = [];
  const res = await importJsonlStream(Readable.from(chunks), {
    id: 'stream-parity',
    title: 'Parity Check',
    onStep: (step, idx) => seen.push({ idx, type: step.type })
  });

  const syncRes = importJsonlTranscript(raw, { title: 'Parity Check' });
  assert.equal(res.format, 'generic');
  assert.equal(res.importedSteps, syncRes.importedSteps);
  assert.equal(res.linesProcessed, 3);
  assert.equal(seen.length, 3);
  assert.deepEqual(seen.map((s) => s.type), ['prompt', 'tool_call', 'test_run']);
  assert.equal(verifyFlightIntegrity(res.flight).valid, true);
});

test('importJsonlStream auto-detects OpenAI format across chunk boundaries', async () => {
  const entries = [
    { role: 'user', content: 'Inspect server.js' },
    {
      role: 'assistant',
      content: 'Calling read_file',
      model: 'gpt-4.1-mini',
      usage: { prompt_tokens: 200, completion_tokens: 40 },
      tool_calls: [{ function: { name: 'read_file', arguments: '{"path":"server.js"}' } }]
    },
    { role: 'tool', name: 'read_file', content: 'PASS 12 tests', latency_ms: 45 }
  ];
  async function* gen() {
    for (const e of entries) yield JSON.stringify(e) + '\n';
  }
  const res = await importJsonlStream(gen(), { format: 'auto' });
  assert.equal(res.format, 'openai');
  assert.equal(res.importedSteps, 4);
  assert.equal(res.flight.model, 'gpt-4.1-mini');
  assert.equal(verifyFlightIntegrity(res.flight).valid, true);
});

test('importJsonlStream auto-detects Claude format with thinking/tool_use/tool_result blocks', async () => {
  const entries = [
    { role: 'user', content: [{ type: 'text', text: 'Optimize SQL' }] },
    {
      role: 'assistant',
      model: 'claude-3.7-sonnet',
      usage: { input_tokens: 300, output_tokens: 90 },
      content: [
        { type: 'thinking', thinking: 'Checking query plan' },
        { type: 'tool_use', name: 'grep_search', input: { pattern: 'SELECT' } }
      ]
    },
    {
      role: 'user',
      content: [{ type: 'tool_result', content: 'Found 2 call sites', is_error: false }]
    }
  ];
  const res = await importJsonlStream(Readable.from([entries.map((e) => JSON.stringify(e)).join('\n')]), {
    format: 'auto',
    sampleSize: 2
  });
  assert.equal(res.format, 'claude');
  assert.equal(res.importedSteps, 4);
  assert.equal(res.flight.model, 'claude-3.7-sonnet');
});

test('importJsonlStream supports skipInvalidLines and records skipped line metadata', async () => {
  const raw = [
    JSON.stringify({ type: 'prompt', content: 'Start' }),
    '{not valid json',
    JSON.stringify([1, 2, 3]),
    '',
    JSON.stringify({ type: 'decision', content: 'Done' })
  ].join('\n');
  const res = await importJsonlStream(Readable.from([raw]), { skipInvalidLines: true });
  assert.equal(res.importedSteps, 2);
  assert.equal(res.skippedLines.length, 2);
  assert.equal(res.skippedLines[0].line, 2);
  assert.equal(res.skippedLines[1].line, 3);
});

test('importJsonlStream rejects invalid lines when skipInvalidLines is false', async () => {
  const raw = `${JSON.stringify({ type: 'prompt', content: 'ok' })}\nbad-json\n`;
  await assert.rejects(() => importJsonlStream(Readable.from([raw])), /Invalid JSONL on line 2/);
});

test('importJsonlStream honors maxLines cap and rejects invalid inputs/empty stream', async () => {
  const raw = Array.from({ length: 10 }, (_, i) => JSON.stringify({ type: 'thought', content: `s${i}` })).join('\n');
  const capped = await importJsonlStream(Readable.from([raw]), { maxLines: 4 });
  assert.equal(capped.linesProcessed, 4);
  assert.equal(capped.importedSteps, 4);

  await assert.rejects(() => importJsonlStream(null), /Readable stream/);
  await assert.rejects(() => importJsonlStream(Readable.from(['   \n\n'])), /No valid transcript entries/);
  await assert.rejects(() => importJsonlStream(Readable.from([raw]), { maxLines: 0 }), /maxLines must be >= 1/);
});

test('importJsonlStream preserves secret redaction contract on downstream export', async () => {
  const fakeKey = synthKey('sk', 'STREAMING0123456789ABCDEF');
  const raw = JSON.stringify({ type: 'prompt', content: `Using key ${fakeKey}` }) + '\n';
  const res = await importJsonlStream(Readable.from([raw]));
  const report = exportFlightReportHtml(res.flight);
  assert.equal(report.redactionSummary.totalRedactions, 1);
  assert.equal(report.html.includes(fakeKey), false);
});

test('scripts/bench-trace.mjs CLI runs cleanly with --json output', () => {
  const stdout = execFileSync(process.execPath, ['scripts/bench-trace.mjs', '--lines', '120', '--format', 'generic', '--json'], {
    encoding: 'utf8'
  });
  const data = JSON.parse(stdout);
  assert.equal(data.schema, 'agent-blackbox.bench-trace/3.1');
  assert.equal(data.linesProcessed, 120);
  assert.equal(data.importedSteps, 120);
  assert.equal(data.verifyValid, true);
  assert.ok(data.ingestStepsPerSec > 0);
  assert.ok(data.redactionsScrubbed > 0);
  assert.equal(data.demoParetoBranchCount, 4);
});
