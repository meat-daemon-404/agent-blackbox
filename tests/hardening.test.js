import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  atomicWriteFileSync,
  canonicalize,
  FlightRecorder,
  FlightStore
} from '../src/core/recorder.js';
import { compareBranches } from '../src/core/forker.js';
import { importJsonlTranscript } from '../src/core/importers.js';
import { exportAgentcastHtml } from '../src/core/exporter.js';
import { createServer } from '../src/server.js';
import { buildAuthRefreshDemo } from '../src/demo/flights.js';

test('atomicWriteFileSync replaces files cleanly without leaving temp files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-atomic-'));
  try {
    const file = path.join(dir, 'nested', 'flight.json');
    atomicWriteFileSync(file, '{"v":1}');
    atomicWriteFileSync(file, '{"v":2}');
    assert.equal(fs.readFileSync(file, 'utf8'), '{"v":2}');
    const leftovers = fs.readdirSync(path.dirname(file));
    assert.deepEqual(leftovers, ['flight.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('canonicalize handles NaN/Infinity/BigInt and rejects circular structures', () => {
  assert.equal(canonicalize({ a: NaN, b: Infinity, c: 42n }), '{"a":null,"b":null,"c":"42"}');
  const circ = {};
  circ.self = circ;
  assert.throws(() => canonicalize(circ), /circular/i);
});

test('FlightStore blocks path traversal, Windows reserved IDs, and bad object hashes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-sec-'));
  try {
    const store = new FlightStore(dir);
    assert.throws(() => store.flightPath('../escape'), /Invalid flight ID/);
    assert.throws(() => store.flightPath('a/b'), /Invalid flight ID/);
    assert.throws(() => store.flightPath('CON'), /Reserved/);
    assert.throws(() => store.flightPath('NUL.json'), /Reserved/);
    assert.throws(() => store.getObject('../../etc/passwd'), /Invalid SHA-256/);
    assert.throws(() => store.putObject('not-a-hash', {}), /Invalid SHA-256/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FlightStore listFlights skips truncated/corrupt JSON files and reports warnings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-corrupt-'));
  try {
    const store = new FlightStore(dir);
    const rec = new FlightRecorder({ id: 'healthy-flight', title: 'Healthy' });
    rec.recordStep({ type: 'prompt', title: 'Hi', content: 'ok' });
    store.saveFlight(rec.snapshot());

    fs.writeFileSync(path.join(store.flightsDir, 'truncated.json'), '{"id":"broken",', 'utf8');
    fs.writeFileSync(path.join(store.flightsDir, 'bad-schema.json'), '{"id":"no-branches"}', 'utf8');

    const { flights, warnings } = store.listFlights({ includeWarnings: true });
    assert.equal(flights.length, 1);
    assert.equal(flights[0].id, 'healthy-flight');
    assert.equal(warnings.length, 2);
    assert.throws(() => store.loadFlight('truncated'), /Corrupt flight file/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('compareBranches throws explicitly when requested branch ID does not exist', () => {
  const demo = buildAuthRefreshDemo();
  assert.throws(() => compareBranches(demo, 'missing-a', demo.branches[1].id), /Baseline branch not found/);
  assert.throws(() => compareBranches(demo, demo.branches[0].id, 'missing-b'), /Candidate branch not found/);
});

test('importJsonlTranscript supports UTF-8 BOM and skipInvalidLines for truncated logs', () => {
  const raw = '\uFEFF' + [
    JSON.stringify({ type: 'prompt', title: 'Start', content: 'Check logs' }),
    '{"type":"thought","title":"Truncated',
    JSON.stringify([1, 2, 3]),
    JSON.stringify({ type: 'test_run', title: 'Done', exitCode: 0, output: 'PASS' })
  ].join('\n');

  assert.throws(() => importJsonlTranscript(raw), /Invalid JSONL on line 2/);
  const res = importJsonlTranscript(raw, { skipInvalidLines: true, title: 'Recovered' });
  assert.equal(res.importedSteps, 2);
  assert.equal(res.skippedLines.length, 2);
  assert.equal(res.flight.branches[0].metrics.outcome, 'pass');
});

test('exportAgentcastHtml scrubs and strictly checks extraRedactPatterns', () => {
  const rec = new FlightRecorder({ id: 'extra-red', title: 'Extra' });
  rec.recordStep({ type: 'prompt', title: 'Custom', content: 'Internal token ACME_INTERNAL_98765' });
  const out = exportAgentcastHtml(rec.snapshot(), { extraRedactPatterns: ['ACME_INTERNAL_98765'] });
  assert.ok(!out.html.includes('ACME_INTERNAL_98765'));
  assert.equal(out.redactionReport.countsByRule.custom, 1);
});

test('HTTP server handles malformed URLs, missing fork atStep, and non-ASCII/oversized payloads', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-http-edge-'));
  const server = createServer({ storeDir: tmpDir, seedDemos: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const badUrl = await fetch(`${baseUrl}/%E0%A4%A`);
    assert.equal(badUrl.status, 400);

    const missingAt = await fetch(`${baseUrl}/api/flights/auth-refresh-race-debug/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Bad fork', atStep: true })
    });
    assert.equal(missingAt.status, 400);

    const emptyAt = await fetch(`${baseUrl}/api/flights/auth-refresh-race-debug/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Bad fork' })
    });
    assert.equal(emptyAt.status, 400);

    const badCmp = await fetch(`${baseUrl}/api/flights/auth-refresh-race-debug/compare?a=nope&b=also-nope`);
    assert.equal(badCmp.status, 400);

    const headRes = await fetch(`${baseUrl}/`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('x-content-type-options'), 'nosniff');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI fork rejects valueless --at flag instead of coercing true->1', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-cli-'));
  try {
    execFileSync(process.execPath, ['src/cli.js', 'demo', '--store', tmpDir], { stdio: 'pipe' });
    assert.throws(
      () => execFileSync(process.execPath, ['src/cli.js', 'fork', 'auth-refresh-race-debug', '--at', '--store', tmpDir], { stdio: 'pipe' }),
      /Command failed/
    );
    assert.throws(
      () => execFileSync(process.execPath, ['src/cli.js', 'serve', '--port', '99999', '--store', tmpDir], { stdio: 'pipe' }),
      /Command failed/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
