import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FlightRecorder,
  FlightStore,
  canonicalize,
  sha256,
  parsePatchStats,
  verifyFlightIntegrity
} from '../src/core/recorder.js';

test('canonicalize produces deterministic SHA-256 hashes regardless of key order', () => {
  const a = { z: 1, a: { c: 3, b: 2 } };
  const b = { a: { b: 2, c: 3 }, z: 1 };
  assert.equal(canonicalize(a), canonicalize(b));
  assert.equal(sha256(a), sha256(b));
});

test('FlightRecorder chains SHA-256 step hashes and detects tampering', () => {
  const rec = new FlightRecorder({
    id: 'unit-chain-test',
    title: 'Hash chain test',
    model: 'claude-3.7-sonnet'
  });

  const s0 = rec.recordStep({ type: 'prompt', title: 'Ask', content: 'Fix bug', tokens: { input: 100, output: 0 }, latencyMs: 20 });
  const s1 = rec.recordStep({ type: 'file_patch', title: 'Patch', files: ['a.js'], patch: '--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-old\n+new', tokens: { input: 150, output: 80 }, latencyMs: 400 });
  const s2 = rec.recordStep({ type: 'test_run', title: 'Tests', exitCode: 0, output: 'PASS', tokens: { input: 180, output: 20 }, latencyMs: 300 });

  assert.equal(s0.prevHash, null);
  assert.equal(s1.prevHash, s0.stepHash);
  assert.equal(s2.prevHash, s1.stepHash);

  const flight = rec.snapshot();
  const ok = verifyFlightIntegrity(flight);
  assert.equal(ok.valid, true);
  assert.equal(flight.branches[0].metrics.outcome, 'pass');
  assert.equal(flight.branches[0].metrics.totalTokens, 530);
  assert.equal(flight.branches[0].metrics.additions, 1);
  assert.equal(flight.branches[0].metrics.deletions, 1);

  // Tamper with step 1 content
  flight.branches[0].steps[1].content = 'TAMPERED';
  const bad = verifyFlightIntegrity(flight);
  assert.equal(bad.valid, false);
  assert.equal(bad.branches[0].errors[0].reason, 'content_hash_mismatch');
});

test('parsePatchStats counts files, additions, and deletions', () => {
  const patch = [
    'diff --git a/foo.ts b/foo.ts',
    '--- a/foo.ts',
    '+++ b/foo.ts',
    '@@ -1,3 +1,4 @@',
    ' line',
    '-old1',
    '+new1',
    '+new2'
  ].join('\n');
  const stats = parsePatchStats(patch);
  assert.deepEqual(stats.files, ['foo.ts']);
  assert.equal(stats.additions, 2);
  assert.equal(stats.deletions, 1);
});

test('FlightStore persists flights and content-addressed objects on disk', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-blackbox-store-'));
  try {
    const store = new FlightStore(tmpDir);
    const rec = new FlightRecorder({ id: 'persist-1', title: 'Persist Test' });
    const step = rec.recordStep({ type: 'thought', title: 'Plan', content: 'Check logs', tokens: { input: 50, output: 20 } });
    store.saveFlight(rec.snapshot());

    const loaded = store.loadFlight('persist-1');
    assert.ok(loaded);
    assert.equal(loaded.title, 'Persist Test');
    const obj = store.getObject(step.contentHash);
    assert.equal(obj.content, 'Check logs');
    assert.equal(store.listFlights().length, 1);
    assert.equal(store.deleteFlight('persist-1'), true);
    assert.equal(store.listFlights().length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
