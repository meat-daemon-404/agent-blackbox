/**
 * JSONL Streaming Trace Importer & Throughput Benchmark for agent-blackbox v3.1.
 * Generates a synthetic multi-megabyte JSONL stream (generic, OpenAI, or Claude format)
 * and benchmarks end-to-end streaming ingest, SHA-256 verification, secret redaction,
 * and Pareto frontier computation.
 *
 * Usage:
 *   node scripts/bench-trace.mjs
 *   node scripts/bench-trace.mjs --lines 10000 --format openai --json
 */

import { performance } from 'node:perf_hooks';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { importJsonlStream, getDemoFlights } from '../src/core/importers.js';
import { verifyFlightIntegrity } from '../src/core/recorder.js';
import { redactFlight } from '../src/core/redactor.js';
import { compareMultipleFlights } from '../src/core/multi_compare.js';

function parseArgs(argv) {
  const opts = { lines: 5000, format: 'generic', json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--lines' && argv[i + 1]) opts.lines = Number(argv[++i]);
    else if (arg.startsWith('--lines=')) opts.lines = Number(arg.slice(8));
    else if (arg === '--format' && argv[i + 1]) opts.format = String(argv[++i]).toLowerCase();
    else if (arg.startsWith('--format=')) opts.format = String(arg.slice(9)).toLowerCase();
  }
  if (!Number.isInteger(opts.lines) || opts.lines < 1 || opts.lines > 500000) {
    throw new Error(`Invalid --lines value: ${opts.lines} (expected integer 1..500000)`);
  }
  if (!['generic', 'openai', 'claude'].includes(opts.format)) {
    throw new Error(`Invalid --format value: ${opts.format} (expected generic|openai|claude)`);
  }
  return opts;
}

// Built dynamically so secret scanners never flag synthetic benchmark fixtures
function syntheticSecret() {
  return ['ghp', 'BENCHFIXTURE' + 'X'.repeat(16)].join('_');
}

function makeLine(index, format, secret) {
  const ts = new Date(1767225600000 + index * 250).toISOString();
  const includeSecret = index % 25 === 0;
  const note = includeSecret ? ` token=${secret}` : '';

  if (format === 'openai') {
    if (index === 0) {
      return JSON.stringify({ role: 'user', content: 'Fix concurrency bug in refresh queue', timestamp: ts });
    }
    if (index % 3 === 1) {
      return JSON.stringify({
        role: 'assistant',
        content: `Inspecting module #${index}${note}`,
        tool_calls: [{ function: { name: 'read_file', arguments: JSON.stringify({ path: `src/mod_${index % 40}.js` }) } }],
        usage: { prompt_tokens: 320 + (index % 90), completion_tokens: 64 },
        latency_ms: 95 + (index % 7) * 40,
        model: 'gpt-4.1-mini',
        timestamp: ts
      });
    }
    return JSON.stringify({
      role: 'tool',
      name: 'read_file',
      content: `Loaded ${120 + (index % 80)} lines from src/mod_${index % 40}.js`,
      latency_ms: 18 + (index % 15),
      timestamp: ts
    });
  }

  if (format === 'claude') {
    if (index === 0) {
      return JSON.stringify({ role: 'user', content: [{ type: 'text', text: 'Audit SQL N+1 queries' }] });
    }
    if (index % 3 === 1) {
      return JSON.stringify({
        role: 'assistant',
        model: 'claude-3.7-sonnet',
        usage: { input_tokens: 410 + (index % 70), output_tokens: 72 },
        latency_ms: 110 + (index % 5) * 45,
        content: [
          { type: 'thinking', thinking: `Checking query batch #${index}${note}` },
          { type: 'tool_use', name: 'grep_search', input: { pattern: 'SELECT .* FROM orders' } }
        ]
      });
    }
    return JSON.stringify({
      role: 'user',
      content: [{ type: 'tool_result', content: `Matched 3 call sites in batch #${index}`, is_error: false }],
      latency_ms: 22 + (index % 11)
    });
  }

  const types = ['thought', 'tool_call', 'tool_result', 'file_patch', 'test_run'];
  const type = index === 0 ? 'prompt' : types[index % types.length];
  return JSON.stringify({
    type,
    title: `Step #${index} (${type})`,
    timestamp: ts,
    content: `Trace payload for step ${index}.${note}`,
    tool: type === 'tool_call' || type === 'tool_result' ? 'read_file' : null,
    patch: type === 'file_patch' ? `--- a/f${index % 20}.js\n+++ b/f${index % 20}.js\n@@ -1 +1 @@\n-old\n+new${index}` : null,
    exitCode: type === 'test_run' ? 0 : null,
    tokens: { input: 280 + (index % 120), output: 55 + (index % 30) },
    latencyMs: 60 + (index % 9) * 35,
    model: 'claude-3.7-sonnet'
  });
}

async function* generateJsonlStream(lines, format, chunkSize = 64) {
  const secret = syntheticSecret();
  let buf = '';
  for (let i = 0; i < lines; i += 1) {
    buf += makeLine(i, format, secret) + '\n';
    if ((i + 1) % chunkSize === 0) {
      yield buf;
      buf = '';
    }
  }
  if (buf) yield buf;
}

export async function runTraceBenchmark(options = {}) {
  const lines = options.lines || 5000;
  const format = options.format || 'generic';
  const heapBefore = process.memoryUsage().heapUsed;

  const t0 = performance.now();
  const imported = await importJsonlStream(Readable.from(generateJsonlStream(lines, format)), {
    id: `bench-stream-${format}`,
    title: `Stream Benchmark (${lines} lines, ${format})`,
    format
  });
  const ingestMs = performance.now() - t0;
  const heapAfter = process.memoryUsage().heapUsed;
  const rssMb = process.memoryUsage().rss / (1024 * 1024);

  const t1 = performance.now();
  const integrity = verifyFlightIntegrity(imported.flight);
  const verifyMs = performance.now() - t1;

  const t2 = performance.now();
  const { report } = redactFlight(imported.flight);
  const redactMs = performance.now() - t2;

  const demos = getDemoFlights();
  const t3 = performance.now();
  const cmp = compareMultipleFlights(demos);
  const compareMs = performance.now() - t3;

  return {
    schema: 'agent-blackbox.bench-trace/3.1',
    format: imported.format,
    linesRequested: lines,
    linesProcessed: imported.linesProcessed,
    importedSteps: imported.importedSteps,
    bytesRead: imported.bytesRead,
    throughputMbPerSec: Number(((imported.bytesRead / (1024 * 1024)) / Math.max(0.0001, ingestMs / 1000)).toFixed(2)),
    ingestMs: Number(ingestMs.toFixed(2)),
    ingestLinesPerSec: Math.round((imported.linesProcessed / Math.max(0.0001, ingestMs)) * 1000),
    ingestStepsPerSec: Math.round((imported.importedSteps / Math.max(0.0001, ingestMs)) * 1000),
    heapDeltaMb: Number(((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2)),
    rssMb: Number(rssMb.toFixed(2)),
    verifyValid: integrity.valid,
    verifyMs: Number(verifyMs.toFixed(2)),
    verifyStepsPerSec: Math.round((imported.importedSteps / Math.max(0.0001, verifyMs)) * 1000),
    redactionsScrubbed: report.totalRedactions,
    redactMs: Number(redactMs.toFixed(2)),
    demoParetoBranchCount: cmp.branchPoints.length,
    demoParetoFrontierIds: cmp.pareto.allBranchIds,
    compareMs: Number(compareMs.toFixed(2))
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const result = await runTraceBenchmark(opts);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`agent-blackbox v3.1 JSONL streaming trace benchmark (${result.format}, ${result.linesProcessed} lines)`);
    console.log(`  Ingest : ${result.ingestLinesPerSec.toLocaleString()} lines/s · ${result.ingestStepsPerSec.toLocaleString()} steps/s · ${result.throughputMbPerSec} MB/s (${result.ingestMs} ms)`);
    console.log(`  Memory : heap delta ${result.heapDeltaMb} MB · RSS ${result.rssMb} MB`);
    console.log(`  Verify : valid=${result.verifyValid} · ${result.verifyStepsPerSec.toLocaleString()} steps/s (${result.verifyMs} ms)`);
    console.log(`  Redact : ${result.redactionsScrubbed} secrets scrubbed (${result.redactMs} ms)`);
    console.log(`  Pareto : ${result.demoParetoBranchCount} demo branches -> frontier [${result.demoParetoFrontierIds.join(', ')}] (${result.compareMs} ms)`);
  }
}
