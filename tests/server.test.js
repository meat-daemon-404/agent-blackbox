import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { scanSecrets } from '../src/core/redactor.js';

async function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-blackbox-http-'));
  const server = createServer({ storeDir: tmpDir, seedDemos: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    cleanup: async () => {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

test('HTTP API supports full lifecycle: health, list, create, step, fork, compare, export, redact, delete', async () => {
  const ctx = await startTestServer();
  try {
    // Health & seeded demos
    const health = await (await fetch(`${ctx.baseUrl}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.flightCount, 2);

    // Static HTML served
    const home = await fetch(`${ctx.baseUrl}/`);
    assert.equal(home.status, 200);
    assert.ok((await home.text()).includes('agent-blackbox'));

    // Create flight
    const createdRes = await fetch(`${ctx.baseUrl}/api/flights`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'api-test-flight',
        title: 'API Lifecycle Test',
        model: 'claude-3.7-sonnet',
        steps: [{ type: 'prompt', title: 'Start', content: 'Fix bug', tokens: { input: 100, output: 0 }, latencyMs: 30 }]
      })
    });
    assert.equal(createdRes.status, 201);

    // Append step with synthetic secret
    const fakeKey = ['sk', 'proj', 'TEST9999888877776666555544443333'].join('-');
    const stepRes = await fetch(`${ctx.baseUrl}/api/flights/api-test-flight/steps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'test_run',
        title: 'Failing baseline',
        output: `KEY=${fakeKey} FAIL`,
        exitCode: 1,
        tokens: { input: 300, output: 100 },
        latencyMs: 900
      })
    });
    assert.equal(stepRes.status, 201);

    // Fork at step 1
    const forkRes = await fetch(`${ctx.baseUrl}/api/flights/api-test-flight/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        atStep: 1,
        newBranchId: 'fork-pass',
        name: 'Branch B · Fix',
        inject: { type: 'test_run', title: 'Passing fork', output: 'PASS', exitCode: 0, tokens: { input: 150, output: 40 }, latencyMs: 300 }
      })
    });
    assert.equal(forkRes.status, 201);

    // Compare branches
    const cmp = await (await fetch(`${ctx.baseUrl}/api/flights/api-test-flight/compare`)).json();
    assert.equal(cmp.outcomeShift.from, 'fail');
    assert.equal(cmp.outcomeShift.to, 'pass');
    assert.ok(cmp.deltas.tokens < 0);

    // Export redacted .agentcast.html
    const expRes = await fetch(`${ctx.baseUrl}/api/flights/api-test-flight/export`);
    assert.equal(expRes.status, 200);
    const html = await expRes.text();
    assert.ok(!html.includes(fakeKey), 'exported HTML leaked raw secret!');
    assert.ok(Number(expRes.headers.get('x-agent-blackbox-redactions')) >= 1);

    // Redact in store
    const redRes = await (await fetch(`${ctx.baseUrl}/api/flights/api-test-flight/redact`, { method: 'POST' })).json();
    assert.ok(redRes.report.totalRedactions >= 1);
    assert.equal(scanSecrets(JSON.stringify(redRes.flight)).clean, true);

    // Delete flight
    const delRes = await fetch(`${ctx.baseUrl}/api/flights/api-test-flight`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const afterDel = await fetch(`${ctx.baseUrl}/api/flights/api-test-flight`);
    assert.equal(afterDel.status, 404);
  } finally {
    await ctx.cleanup();
  }
});
