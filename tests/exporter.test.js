import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { exportAgentcastHtml, safeJsonForScript } from '../src/core/exporter.js';
import { scanSecrets } from '../src/core/redactor.js';
import { buildAuthRefreshDemo } from '../src/demo/flights.js';

test('safeJsonForScript neutralizes closing script tags', () => {
  const out = safeJsonForScript({ x: '</script><img onerror=alert(1)>' });
  assert.ok(!out.includes('</script>'));
  assert.ok(out.includes('\\u003c/script\\u003e'));
});

test('exportAgentcastHtml generates valid zero-CDN redacted HTML with parseable inline JS', () => {
  const demo = buildAuthRefreshDemo();
  const result = exportAgentcastHtml(demo, { defaultTheme: 'dark' });

  assert.ok(result.html.startsWith('<!DOCTYPE html>'));
  assert.ok(result.redactionReport.totalRedactions >= 4);
  assert.equal(result.integrity.valid, true);
  assert.ok(result.comparison);

  // Zero external CDN references
  assert.ok(!/(?:src|href)=["']https?:\/\//i.test(result.html), 'must have zero external CDN URLs');

  // Verify embedded JSON payload has zero residual secrets
  const dataMatch = result.html.match(/<script id="agentcast-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(dataMatch, 'missing agentcast-data JSON block');
  const parsed = JSON.parse(dataMatch[1]);
  assert.equal(parsed.schema, 'agentcast/2.0');
  assert.equal(scanSecrets(JSON.stringify(parsed.flight)).clean, true);

  // Verify player script parses cleanly with vm.Script
  const scriptMatches = [...result.html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scriptMatches.length, 1);
  assert.doesNotThrow(() => new vm.Script(scriptMatches[0][1]));
});
