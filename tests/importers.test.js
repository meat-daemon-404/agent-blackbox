import test from 'node:test';
import assert from 'node:assert/strict';
import { importJsonlTranscript, detectTraceFormat, getDemoFlights } from '../src/core/importers.js';
import { verifyFlightIntegrity } from '../src/core/recorder.js';

test('imports generic JSONL transcript', () => {
  const jsonl = [
    JSON.stringify({ type: 'prompt', title: 'Fix crash', content: 'Stack trace...', tokens: { input: 120, output: 0 } }),
    JSON.stringify({ type: 'tool_call', tool: 'read_file', args: { path: 'index.js' }, latencyMs: 80 }),
    JSON.stringify({ type: 'test_run', title: 'Verify', exitCode: 0, output: 'PASS', latencyMs: 250 })
  ].join('\n');

  const res = importJsonlTranscript(jsonl, { title: 'Generic Test' });
  assert.equal(res.format, 'generic');
  assert.equal(res.importedSteps, 3);
  assert.equal(res.flight.branches[0].metrics.outcome, 'pass');
  assert.equal(verifyFlightIntegrity(res.flight).valid, true);
});

test('auto-detects and imports OpenAI tool_calls JSONL', () => {
  const lines = [
    { role: 'user', content: 'Check auth bug', usage: { prompt_tokens: 100 } },
    {
      role: 'assistant',
      content: 'Let me search.',
      tool_calls: [{ function: { name: 'grep', arguments: '{"q":"refresh"}' } }],
      usage: { prompt_tokens: 150, completion_tokens: 40 }
    },
    { role: 'tool', name: 'grep', content: 'PASS 2 tests' }
  ];
  assert.equal(detectTraceFormat(lines), 'openai');
  const res = importJsonlTranscript(lines.map((x) => JSON.stringify(x)).join('\n'));
  assert.equal(res.format, 'openai');
  assert.equal(res.importedSteps, 4);
  assert.equal(verifyFlightIntegrity(res.flight).valid, true);
});

test('auto-detects and imports Claude tool_use/tool_result JSONL', () => {
  const lines = [
    {
      role: 'assistant',
      model: 'claude-3.7-sonnet',
      usage: { input_tokens: 300, output_tokens: 90 },
      content: [
        { type: 'thinking', thinking: 'Analyze race' },
        { type: 'tool_use', name: 'edit_patch', input: { patch: '+++ b/a.ts\n+lock()' } }
      ]
    },
    {
      role: 'user',
      content: [{ type: 'tool_result', content: 'PASS: 1 passed', is_error: false }]
    }
  ];
  assert.equal(detectTraceFormat(lines), 'claude');
  const res = importJsonlTranscript(lines.map((x) => JSON.stringify(x)).join('\n'));
  assert.equal(res.format, 'claude');
  assert.equal(res.flight.branches[0].steps[1].type, 'file_patch');
  assert.equal(res.flight.branches[0].steps[2].type, 'test_run');
  assert.equal(verifyFlightIntegrity(res.flight).valid, true);
});

test('getDemoFlights returns two distinct multi-branch flights', () => {
  const demos = getDemoFlights();
  assert.equal(demos.length, 2);
  assert.notEqual(demos[0].id, demos[1].id);
});
