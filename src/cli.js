#!/usr/bin/env node
/**
 * agent-blackbox CLI
 * Commands:
 *   record  — Create a flight or append a step (supports --step-json or --from-jsonl)
 *   fork    — Fork a recorded flight at step N into a new branch
 *   export  — Export a flight to a redacted zero-CDN .agentcast.html file
 *   redact  — Scrub secrets from a JSON/JSONL/text file or flight in store
 *   serve   — Launch the local Cursor-styled workbench UI
 *   demo    — Seed demo flights (and optionally export .agentcast.html artifacts)
 *   list    — List recorded flights in the local store
 *   verify  — Verify SHA-256 hash chain integrity of a flight
 */

import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync, FlightRecorder, FlightStore, verifyFlightIntegrity } from './core/recorder.js';
import { forkFlight, compareBranches } from './core/forker.js';
import { redactFlight, redactText, scanSecrets } from './core/redactor.js';
import { importJsonlTranscript, getDemoFlights } from './core/importers.js';
import { writeAgentcastFile } from './core/exporter.js';
import { computeFlightStats } from './core/stats.js';
import { writeOtlpFile, readOtlpFile } from './core/otlp.js';
import { detectAnomalies } from './core/anomalies.js';
import {
  compareMultipleFlights,
  evaluateRegressionGate,
  formatCompareSummaryMarkdown
} from './core/multi_compare.js';
import { writeFlightReportFile } from './core/report_exporter.js';
import { createOtlpReceiver, DEFAULT_MAX_BODY_BYTES, isLoopbackHost } from './core/otlp_receiver.js';
import { createServer } from './server.js';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg === '-h') {
      flags.help = true;
    } else {
      positionals.push(arg);
    }
  }
  return { command: positionals[0] || 'help', positionals: positionals.slice(1), flags };
}

function getStore(flags) {
  const dir = typeof flags.store === 'string' ? path.resolve(flags.store) : path.resolve(process.cwd(), '.agent-blackbox');
  return new FlightStore(dir);
}

function loadFlightOrFile(target, store) {
  if (!target) throw new Error('Flight ID or JSON file path is required.');
  if (fs.existsSync(target) && fs.statSync(target).isFile()) {
    return JSON.parse(fs.readFileSync(target, 'utf8'));
  }
  const stored = store.loadFlight(target);
  if (stored) return stored;
  throw new Error(`Flight not found in store or filesystem: ${target}`);
}

function printHelp() {
  console.log(`agent-blackbox — Coding Agent Flight Recorder & Time-Forking Replay

Usage:
  node src/cli.js <command> [options]

Commands:
  record   --title <name> [--id <id>] [--repo <repo>] [--model <model>] [--from-jsonl <file>] [--step-json <json>] [--append <flightId>]
  fork     <flightId|file> --at <stepIndex> [--branch <sourceId>] [--name <label>] [--model <model>] [--note <reason>] [--inject-json <json>]
  export   <flightId|file> --out <file.agentcast.html> [--theme dark|light]
  redact   <file|flightId> [--out <file>] [--in-place]
  serve    [--port 4747] [--host 127.0.0.1] [--store .agent-blackbox]
  demo     [--export <dir>] [--store .agent-blackbox]
  list     [--store .agent-blackbox]
  verify        <flightId|file> [--store .agent-blackbox]
  stats         <flightId|file> [--store .agent-blackbox]
  export-otlp   <flightId|file> --out <file.otlp.json>
  import-otlp   <file.otlp.json> [--title <name>] [--store .agent-blackbox]
  anomalies     <flightId|file> [--json] [--store .agent-blackbox]
  compare-multi <id1> <id2> [...] [--baseline <id>] [--fail-on-cost-pct <N>] [--fail-on-latency-pct <N>] [--fail-on-health-drop <pts>] [--summary-md <file|->]
  report        <id1> [id2 ...] --out <report.html> [--theme dark|light] [--title <name>]
  otlp-serve    [--port 4318] [--host 127.0.0.1] [--max-bytes 5242880] [--persist --store .agent-blackbox] [--allow-non-loopback]

Global options:
  --store <dir>   Local step store directory (default: ./.agent-blackbox)
  -h, --help      Show help
`);
}

async function main() {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2));
  if (flags.help || command === 'help') {
    printHelp();
    return;
  }

  const store = getStore(flags);

  if (command === 'demo') {
    const demos = getDemoFlights();
    for (const demo of demos) {
      store.saveFlight(demo);
      console.log(`[demo] Saved flight ${demo.id} (${demo.branches.length} branches)`);
    }
    if (flags.export) {
      const outDir = typeof flags.export === 'string' ? flags.export : 'artifacts';
      const mapping = [
        ['auth-refresh-race-debug', 'auth-refresh-demo.agentcast.html'],
        ['sql-nplus1-refactor', 'sql-nplus1-demo.agentcast.html']
      ];
      for (const [id, fileName] of mapping) {
        const flight = demos.find((d) => d.id === id);
        if (!flight) continue;
        const outPath = path.join(outDir, fileName);
        const res = writeAgentcastFile(flight, outPath, {
          defaultTheme: flags.theme === 'light' ? 'light' : 'dark'
        });
        console.log(
          `[export] ${res.outPath} (${(res.bytes / 1024).toFixed(1)} KB, ${res.redactionReport.totalRedactions} secrets scrubbed, integrity=${res.integrity.valid})`
        );
      }
      const authDemo = demos.find((d) => d.id === 'auth-refresh-race-debug');
      if (authDemo) {
        const otlpRes = writeOtlpFile(authDemo, path.join(outDir, 'auth-refresh-demo.otlp.json'));
        console.log(
          `[otlp] ${otlpRes.outPath} (${(otlpRes.bytes / 1024).toFixed(1)} KB, ${otlpRes.spanCount} spans, ${otlpRes.redactionReport.totalRedactions} secrets scrubbed)`
        );
      }
      const repRes = writeFlightReportFile(demos, path.join(outDir, 'multi-flight-report.html'));
      console.log(
        `[report] ${repRes.outPath} (${(repRes.bytes / 1024).toFixed(1)} KB, ${repRes.comparison.flightCount} flights, ${repRes.findings.length} anomalies, ${repRes.redactionSummary.totalRedactions} secrets scrubbed)`
      );
    }
    return;
  }

  if (command === 'list') {
    const flights = store.listFlights();
    if (!flights.length) {
      console.log('No flights recorded. Run `node src/cli.js demo` to seed sample flights.');
      return;
    }
    for (const f of flights) {
      console.log(`${f.id} | ${f.title} | branches=${f.branchCount} | outcome=${f.primaryOutcome} | updated=${f.updatedAt}`);
    }
    return;
  }

  if (command === 'record') {
    if (flags['from-jsonl']) {
      const raw = fs.readFileSync(path.resolve(flags['from-jsonl']), 'utf8');
      const res = importJsonlTranscript(raw, {
        format: flags.format || 'auto',
        title: flags.title,
        repo: flags.repo,
        agent: flags.agent,
        model: flags.model
      });
      store.saveFlight(res.flight);
      console.log(`[record] Imported ${res.importedSteps} steps (${res.format}) -> ${res.flight.id}`);
      return;
    }

    if (flags.append) {
      const flight = store.loadFlight(flags.append);
      if (!flight) throw new Error(`Flight not found: ${flags.append}`);
      const stepData = flags['step-json']
        ? JSON.parse(flags['step-json'])
        : {
            type: typeof flags.type === 'string' ? flags.type : 'thought',
            title: typeof flags.title === 'string' ? flags.title : 'Recorded step',
            content: typeof flags.content === 'string' ? flags.content : '',
            exitCode: typeof flags['exit-code'] === 'string' ? Number(flags['exit-code']) : null,
            latencyMs: typeof flags.latency === 'string' ? Number(flags.latency) : 0
          };
      const rec = FlightRecorder.fromJSON(flight);
      const step = rec.recordStep(stepData, flags.branch || flight.activeBranchId);
      store.saveFlight(rec.snapshot());
      console.log(`[record] Appended #${step.index} (${step.type}) hash=${step.stepHash.slice(0, 12)} -> ${flight.id}`);
      return;
    }

    const rec = new FlightRecorder({
      id: typeof flags.id === 'string' ? flags.id : undefined,
      title: flags.title || positionals[0] || 'Untitled Agent Flight',
      description: flags.description || '',
      repo: flags.repo || 'workspace/local',
      agent: flags.agent || 'coding-agent',
      model: flags.model || 'claude-3.7-sonnet'
    });
    if (flags['step-json']) {
      rec.recordStep(JSON.parse(flags['step-json']));
    }
    const flight = rec.snapshot();
    const file = store.saveFlight(flight);
    console.log(`[record] Created flight ${flight.id} -> ${file}`);
    return;
  }

  if (command === 'fork') {
    const target = positionals[0];
    const flight = loadFlightOrFile(target, store);
    if (typeof flags.at !== 'string' || !flags.at.trim()) {
      throw new Error('Missing or invalid --at <stepIndex>.');
    }
    const atStep = Number(flags.at);
    if (!Number.isInteger(atStep)) {
      throw new Error('Missing or invalid --at <stepIndex>.');
    }
    const inject = flags['inject-json'] ? JSON.parse(flags['inject-json']) : undefined;
    const { flight: updated, branch } = forkFlight(flight, {
      sourceBranchId: typeof flags.branch === 'string' ? flags.branch : undefined,
      atStep,
      name: typeof flags.name === 'string' ? flags.name : undefined,
      model: typeof flags.model === 'string' ? flags.model : undefined,
      note: typeof flags.note === 'string' ? flags.note : undefined,
      inject
    });
    if (typeof flags.out === 'string') {
      atomicWriteFileSync(path.resolve(flags.out), JSON.stringify(updated, null, 2));
    } else {
      store.saveFlight(updated);
    }
    const diff = compareBranches(updated, branch.parentBranchId, branch.id);
    console.log(
      `[fork] Created ${branch.id} @ step #${atStep} (diverged=${diff.divergenceIndex}, tokenDelta=${diff.deltas.tokens}, latencyDeltaMs=${diff.deltas.latencyMs})`
    );
    return;
  }

  if (command === 'export') {
    const target = positionals[0];
    const flight = loadFlightOrFile(target, store);
    const outPath = flags.out || `${flight.id}.agentcast.html`;
    const res = writeAgentcastFile(flight, outPath, {
      defaultTheme: flags.theme === 'light' ? 'light' : 'dark'
    });
    console.log(
      `[export] Wrote ${res.outPath} (${(res.bytes / 1024).toFixed(1)} KB | redactions=${res.redactionReport.totalRedactions} | integrity=${res.integrity.valid})`
    );
    return;
  }

  if (command === 'redact') {
    const target = positionals[0];
    if (!target) throw new Error('Target file or flightId required.');

    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      const raw = fs.readFileSync(target, 'utf8');
      if (target.endsWith('.json')) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.branches)) {
          const { flight, report } = redactFlight(parsed);
          const out = flags['in-place'] ? target : (typeof flags.out === 'string' ? flags.out : null);
          if (out) atomicWriteFileSync(path.resolve(out), JSON.stringify(flight, null, 2));
          else console.log(JSON.stringify(flight, null, 2));
          console.error(`[redact] Scrubbed ${report.totalRedactions} secret(s): ${JSON.stringify(report.countsByRule)}`);
          return;
        }
      }
      const res = redactText(raw);
      const residual = scanSecrets(res.text);
      const out = flags['in-place'] ? target : (typeof flags.out === 'string' ? flags.out : null);
      if (out) atomicWriteFileSync(path.resolve(out), res.text);
      else process.stdout.write(res.text);
      console.error(`[redact] Scrubbed ${res.count} secret(s) | clean=${residual.clean}`);
      return;
    }

    const flight = store.loadFlight(target);
    if (!flight) throw new Error(`Target not found: ${target}`);
    const { flight: redacted, report } = redactFlight(flight);
    store.saveFlight(redacted);
    console.log(`[redact] Scrubbed ${report.totalRedactions} secret(s) in flight ${target}`);
    return;
  }

  if (command === 'stats') {
    const target = positionals[0];
    const flight = loadFlightOrFile(target, store);
    console.log(JSON.stringify(computeFlightStats(flight), null, 2));
    return;
  }

  if (command === 'export-otlp') {
    const target = positionals[0];
    const flight = loadFlightOrFile(target, store);
    const outPath = typeof flags.out === 'string' ? flags.out : `${flight.id}.otlp.json`;
    const res = writeOtlpFile(flight, outPath);
    console.log(
      `[export-otlp] Wrote ${res.outPath} (${(res.bytes / 1024).toFixed(1)} KB | spans=${res.spanCount} | redactions=${res.redactionReport.totalRedactions})`
    );
    return;
  }

  if (command === 'import-otlp') {
    const target = positionals[0];
    if (!target) throw new Error('OTLP/JSON file path is required.');
    const res = readOtlpFile(target, {
      id: typeof flags.id === 'string' ? flags.id : undefined,
      title: typeof flags.title === 'string' ? flags.title : undefined,
      repo: typeof flags.repo === 'string' ? flags.repo : undefined
    });
    const file = store.saveFlight(res.flight);
    console.log(
      `[import-otlp] Imported ${res.importedSteps} step(s) across ${res.importedBranches} branch(es) -> ${res.flight.id} (${file})`
    );
    return;
  }

  if (command === 'anomalies' || command === 'detect') {
    const target = positionals[0];
    const flight = loadFlightOrFile(target, store);
    const report = detectAnomalies(flight);
    console.log(JSON.stringify(report, null, 2));
    if (flags['fail-on-critical'] && report.bySeverity.critical > 0) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'compare-multi' || command === 'compare') {
    if (positionals.length < 2) {
      throw new Error('compare-multi requires at least 2 flight IDs or JSON paths.');
    }
    const parseThresholdFlag = (flagName) => {
      if (!(flagName in flags)) return undefined;
      const raw = flags[flagName];
      if (typeof raw !== 'string' || !raw.trim()) {
        throw new Error(`Missing or invalid numeric value for --${flagName}.`);
      }
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0) {
        throw new Error(`Invalid --${flagName} "${raw}". Expected non-negative number.`);
      }
      return num;
    };

    const maxCostPct = parseThresholdFlag('fail-on-cost-pct');
    const maxLatencyPct = parseThresholdFlag('fail-on-latency-pct');
    const maxHealthDrop = parseThresholdFlag('fail-on-health-drop');
    const hasGate = maxCostPct !== undefined || maxLatencyPct !== undefined || maxHealthDrop !== undefined;

    const flights = positionals.map((t) => loadFlightOrFile(t, store));
    const result = compareMultipleFlights(flights, {
      baselineId: typeof flags.baseline === 'string' ? flags.baseline : undefined
    });
    const gate = hasGate
      ? evaluateRegressionGate(result, { maxCostPct, maxLatencyPct, maxHealthDrop })
      : null;

    if (typeof flags['summary-md'] === 'string') {
      const md = formatCompareSummaryMarkdown(result, gate);
      if (flags['summary-md'] === '-') {
        process.stdout.write(md);
      } else {
        const outAbs = atomicWriteFileSync(path.resolve(flags['summary-md']), md);
        console.error(`[compare-multi] Wrote Markdown summary -> ${outAbs}`);
      }
    } else if (flags['summary-md'] === true) {
      throw new Error('Missing output path for --summary-md <file|->.');
    }

    if (flags['summary-md'] !== '-') {
      console.log(JSON.stringify(gate ? { ...result, gate } : result, null, 2));
    }
    if (gate && !gate.passed) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'otlp-serve') {
    const rawPort = typeof flags.port === 'string' ? flags.port : '4318';
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid port "${rawPort}". Expected integer in 1..65535.`);
    }
    const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1';
    if (!isLoopbackHost(host) && !flags['allow-non-loopback']) {
      throw new Error(
        `Refusing non-loopback bind host "${host}". Use 127.0.0.1/localhost/::1 or pass --allow-non-loopback explicitly.`
      );
    }
    const rawMaxBytes = typeof flags['max-bytes'] === 'string' ? flags['max-bytes'] : String(DEFAULT_MAX_BODY_BYTES);
    const maxBodyBytes = Number(rawMaxBytes);
    if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1) {
      throw new Error(`Invalid --max-bytes "${rawMaxBytes}". Expected positive integer.`);
    }
    const dryRun = !flags.persist;
    const server = createOtlpReceiver({
      dryRun,
      storeDir: store.rootDir,
      maxBodyBytes
    });
    server.listen(port, host, () => {
      console.log(
        `agent-blackbox OTLP/HTTP receiver (${dryRun ? 'dry-run' : 'persist'}) listening on http://${host}:${port}/v1/traces`
      );
      console.log(`Health: http://${host}:${port}/health | Max body: ${maxBodyBytes} bytes`);
    });
    return;
  }

  if (command === 'report') {
    const targets = positionals.length > 0 ? positionals : store.listFlights().map((f) => f.id);
    if (targets.length === 0) {
      throw new Error('No flights available for report generation.');
    }
    const flights = targets.map((t) => loadFlightOrFile(t, store));
    const outPath = typeof flags.out === 'string' ? flags.out : 'flight-report.html';
    const res = writeFlightReportFile(flights, outPath, {
      title: typeof flags.title === 'string' ? flags.title : undefined,
      defaultTheme: flags.theme === 'light' ? 'light' : 'dark',
      baselineId: typeof flags.baseline === 'string' ? flags.baseline : undefined
    });
    console.log(
      `[report] Wrote ${res.outPath} (${(res.bytes / 1024).toFixed(1)} KB | flights=${res.comparison.flightCount} | anomalies=${res.findings.length} | redactions=${res.redactionSummary.totalRedactions})`
    );
    return;
  }

  if (command === 'verify') {
    const target = positionals[0];
    const flight = loadFlightOrFile(target, store);
    const result = verifyFlightIntegrity(flight);
    console.log(JSON.stringify(result, null, 2));
    if (!result.valid) process.exitCode = 1;
    return;
  }

  if (command === 'serve') {
    const rawPort = typeof flags.port === 'string' ? flags.port : (process.env.PORT || '4747');
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid port "${rawPort}". Expected integer in 1..65535.`);
    }
    const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1';
    const server = createServer({ storeDir: store.rootDir });
    server.listen(port, host, () => {
      console.log(`agent-blackbox workbench running at http://${host}:${port}`);
      console.log(`Store: ${store.rootDir} | Flights: ${store.listFlights().length}`);
    });
    return;
  }

  throw new Error(`Unknown command: ${command}. Run with --help for usage.`);
}

main().catch((err) => {
  console.error(`[agent-blackbox] Error: ${err.message}`);
  process.exit(1);
});
