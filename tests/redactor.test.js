import test from 'node:test';
import assert from 'node:assert/strict';
import { redactText, redactObject, redactFlight, scanSecrets } from '../src/core/redactor.js';
import { buildAuthRefreshDemo } from '../src/demo/flights.js';

function fakeSecrets() {
  return {
    openai: ['sk', 'proj', 'TEST0000111122223333444455556666'].join('-'),
    anthropic: ['sk', 'ant', 'api03', 'TEST00001111222233334444'].join('-'),
    github: ['ghp', 'TEST0123456789ABCDEF01234567'].join('_'),
    githubOauth: ['gho', 'TEST0123456789ABCDEF01234567'].join('_'),
    awsKey: ['AKIA', 'TEST112233445566'].join(''),
    jwt: ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ1c2VyXzEyMyJ9', 'c2lnbmF0dXJlX3Rlc3RfMTIzNDU2Nzg'].join('.'),
    bearer: ['Bearer ', 'abc123def456ghi789jkl012mno345'].join(''),
    email: ['engineer', 'example-corp.dev'].join('@'),
    envLine: ['DATABASE_URL=', 'postgres', '://admin:superSecret1@db.local:5432/prod'].join('')
  };
}

test('redacts major API keys, tokens, JWTs, emails, and .env secrets', () => {
  const s = fakeSecrets();
  const sample = [
    `OPENAI=${s.openai}`,
    `ANTHROPIC=${s.anthropic}`,
    `GH=${s.github}`,
    `GHO=${s.githubOauth}`,
    `AWS=${s.awsKey}`,
    `JWT=${s.jwt}`,
    `Auth: ${s.bearer}`,
    `Contact: ${s.email}`,
    s.envLine
  ].join('\n');

  const res = redactText(sample);
  assert.ok(res.count >= 8, `expected >=8 redactions, got ${res.count}`);
  for (const [key, val] of Object.entries(s)) {
    if (key === 'bearer') {
      assert.ok(!res.text.includes('abc123def456ghi789jkl012mno345'), 'bearer value leaked');
    } else if (key === 'envLine') {
      assert.ok(!res.text.includes('superSecret1'), 'env password leaked');
    } else {
      assert.ok(!res.text.includes(val), `${key} leaked`);
    }
  }
  const scan = scanSecrets(res.text);
  assert.equal(scan.clean, true, `unexpected residual secrets: ${JSON.stringify(scan.matches)}`);
});

test('redacts already-scrubbed text idempotently without inflating count', () => {
  const s = fakeSecrets();
  const first = redactText(`token=${s.github} email=${s.email}`);
  const second = redactText(first.text);
  assert.equal(second.count, 0);
  assert.equal(second.text, first.text);
});

test('redactObject scrubs sensitive keys and nested arrays without mutating input', () => {
  const s = fakeSecrets();
  const original = {
    api_key: 'verysecretvalue123',
    nested: [{ note: `contact ${s.email}`, password: 'myPassword99!' }]
  };
  const { value, report } = redactObject(original);
  assert.equal(original.api_key, 'verysecretvalue123');
  assert.equal(value.api_key, '[REDACTED:SECRET_FIELD]');
  assert.equal(value.nested[0].password, '[REDACTED:SECRET_FIELD]');
  assert.ok(!value.nested[0].note.includes(s.email));
  assert.ok(report.totalRedactions >= 3);
});

test('redactFlight scrubs all synthetic secrets from auth-refresh demo', () => {
  const demo = buildAuthRefreshDemo();
  const before = scanSecrets(JSON.stringify(demo));
  assert.equal(before.clean, false, 'demo should contain synthetic secrets before redaction');

  const { flight, report } = redactFlight(demo);
  assert.ok(report.totalRedactions >= 4);
  assert.equal(flight.redaction.redacted, true);

  const after = scanSecrets(JSON.stringify(flight));
  assert.equal(after.clean, true, `residual secrets found: ${JSON.stringify(after.matches)}`);
});

test('supports extraPatterns custom secret scrubbing', () => {
  const res = redactText('internal key = MY_CORP_INTERNAL_XYZ', {
    extraPatterns: ['MY_CORP_INTERNAL_XYZ']
  });
  assert.equal(res.count, 1);
  assert.ok(res.text.includes('[REDACTED:CUSTOM]'));
  assert.ok(!res.text.includes('MY_CORP_INTERNAL_XYZ'));
});
