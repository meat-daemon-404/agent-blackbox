import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { scanSecrets } from '../src/core/redactor.js';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('Usage: node scripts/verify_export.mjs <file1.agentcast.html> [...]');
  process.exit(1);
}

let allOk = true;
for (const file of files) {
  const abs = path.resolve(file);
  const html = fs.readFileSync(abs, 'utf8');
  const issues = [];

  if (/(?:src|href)=["']https?:\/\//i.test(html)) {
    issues.push('Contains external http(s) src/href reference');
  }

  const dataMatch = html.match(/<script id="(agentcast-data|report-data)" type="application\/json">([\s\S]*?)<\/script>/);
  if (!dataMatch) {
    issues.push('Missing embedded agentcast-data / report-data JSON block');
  } else {
    const parsed = JSON.parse(dataMatch[2]);
    const targetPayload = dataMatch[1] === 'agentcast-data' ? parsed.flight : parsed;
    const scan = scanSecrets(JSON.stringify(targetPayload));
    if (!scan.clean) {
      issues.push(`Residual secrets found: ${scan.matches.map((m) => m.ruleId).join(', ')}`);
    }
  }

  const jsMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  if (!jsMatches.length) {
    issues.push('Missing inline player <script>');
  } else {
    const tmpFile = path.join(os.tmpdir(), `agentcast-check-${Date.now()}-${Math.random().toString(16).slice(2)}.js`);
    try {
      fs.writeFileSync(tmpFile, jsMatches[0][1], 'utf8');
      execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'pipe' });
    } catch (err) {
      issues.push(`node --check failed: ${err.stderr?.toString() || err.message}`);
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  }

  if (issues.length) {
    allOk = false;
    console.error(`[FAIL] ${file}: ${issues.join(' | ')}`);
  } else {
    console.log(`[PASS] ${file} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB | 0 CDN | 0 secrets | node --check ok)`);
  }
}

if (!allOk) process.exit(1);
