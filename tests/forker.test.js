import test from 'node:test';
import assert from 'node:assert/strict';
import { FlightRecorder, verifyFlightIntegrity } from '../src/core/recorder.js';
import { forkFlight, compareBranches } from '../src/core/forker.js';
import { buildAuthRefreshDemo, buildSqlNPlusOneDemo } from '../src/demo/flights.js';

test('forkFlight copies prefix hash lineage and creates valid alternate branch', () => {
  const rec = new FlightRecorder({ id: 'fork-unit', title: 'Fork test', model: 'claude-3.7-sonnet' });
  rec.recordStep({ type: 'prompt', title: 'P0', content: 'Fix race', tokens: { input: 200, output: 0 }, latencyMs: 50 });
  rec.recordStep({ type: 'thought', title: 'T1', content: 'Inspect', tokens: { input: 300, output: 100 }, latencyMs: 300 });
  rec.recordStep({ type: 'file_patch', title: 'Bad patch', files: ['x.js'], patch: '+++ b/x.js\n+retry()', tokens: { input: 500, output: 200 }, latencyMs: 900 });
  rec.recordStep({ type: 'test_run', title: 'Fail test', exitCode: 1, output: 'FAIL', tokens: { input: 600, output: 100 }, latencyMs: 1200 });

  const base = rec.snapshot();
  const { flight, branch } = forkFlight(base, {
    atStep: 2,
    newBranchId: 'branch-b',
    name: 'Branch B · Mutex',
    model: 'o3-mini',
    inject: { type: 'file_patch', title: 'Good patch', files: ['x.js'], patch: '+++ b/x.js\n+mutex()', tokens: { input: 350, output: 120 }, latencyMs: 400 },
    steps: [{ type: 'test_run', title: 'Pass test', exitCode: 0, output: 'PASS', tokens: { input: 380, output: 30 }, latencyMs: 250 }]
  });

  assert.equal(branch.forkPoint, 2);
  assert.equal(branch.forkBaseHash, base.branches[0].steps[1].stepHash);
  assert.equal(verifyFlightIntegrity(flight).valid, true);

  const diff = compareBranches(flight, flight.branches[0].id, branch.id);
  assert.equal(diff.divergenceIndex, 2);
  assert.equal(diff.sharedPrefixSteps, 2);
  assert.equal(diff.outcomeShift.from, 'fail');
  assert.equal(diff.outcomeShift.to, 'pass');
  assert.equal(diff.outcomeShift.improved, true);
  assert.ok(diff.deltas.tokens < 0, 'expected token savings on Branch B');
  assert.ok(diff.deltas.latencyMs < 0, 'expected latency savings on Branch B');
  assert.equal(diff.verdict, 'fork_fixed_failure');
});

test('forkFlight rejects out-of-range step index', () => {
  const demo = buildSqlNPlusOneDemo();
  assert.throws(() => forkFlight(demo, { atStep: 999 }), /Invalid fork step index/);
  assert.throws(() => forkFlight(demo, { atStep: -1 }), /Invalid fork step index/);
});

test('built-in demo flights pass hash integrity and show positive fork outcomes', () => {
  for (const demo of [buildAuthRefreshDemo(), buildSqlNPlusOneDemo()]) {
    const integrity = verifyFlightIntegrity(demo);
    assert.equal(integrity.valid, true, `${demo.id} failed integrity check`);
    assert.equal(demo.branches.length, 2);
    const diff = compareBranches(demo, demo.branches[0].id, demo.branches[1].id);
    assert.equal(diff.outcomeShift.from, 'fail');
    assert.equal(diff.outcomeShift.to, 'pass');
    assert.ok(diff.deltas.tokens < 0, `${demo.id} Branch B should save tokens`);
    assert.ok(diff.deltas.latencyMs < 0, `${demo.id} Branch B should save latency`);
  }
});
