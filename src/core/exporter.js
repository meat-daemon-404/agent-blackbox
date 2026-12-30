/**
 * Self-contained .agentcast.html Exporter.
 * Always runs Secret Redactor + SHA-256 integrity validation before emitting HTML.
 * Zero external CDNs, zero runtime network calls.
 */

import path from 'node:path';
import { redactFlight, scanSecrets } from './redactor.js';
import { atomicWriteFileSync, computeBranchMetrics, verifyFlightIntegrity } from './recorder.js';
import { compareBranches } from './forker.js';
import { computeFlightStats, buildWaterfallSpans } from './stats.js';
import { renderPlayerHtml } from './player-template.js';

/**
 * Escapes serialized JSON so it can never prematurely terminate an inline <script> tag.
 * @param {any} data
 * @returns {string}
 */
export function safeJsonForScript(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Compiles a recorded flight (single or forked multi-branch) into a standalone
 * redacted .agentcast.html interactive replay string.
 *
 * @param {object} rawFlight
 * @param {object} [options]
 * @param {string} [options.defaultTheme='dark'] 'dark' | 'light'
 * @param {boolean} [options.strictVerify=true] Throw if unredacted secrets remain in payload JSON.
 * @param {string[]} [options.extraRedactPatterns] Additional literal strings to scrub.
 * @returns {{ html: string, flight: object, redactionReport: object, integrity: object, comparison: object|null }}
 */
export function exportAgentcastHtml(rawFlight, options = {}) {
  if (!rawFlight || !Array.isArray(rawFlight.branches) || rawFlight.branches.length === 0) {
    throw new Error('Cannot export flight with no branches.');
  }

  const integrityBefore = verifyFlightIntegrity(rawFlight);

  // ALWAYS scrub secrets before building any shareable bundle
  const { flight, report: redactionReport } = redactFlight(rawFlight, {
    extraPatterns: options.extraRedactPatterns
  });

  // Recompute metrics cleanly after redaction
  for (const branch of flight.branches) {
    branch.metrics = computeBranchMetrics(branch.steps || []);
  }

  // Build comparison diff automatically when 2+ branches exist
  let comparison = null;
  if (flight.branches.length >= 2) {
    comparison = compareBranches(flight, flight.branches[0].id, flight.branches[flight.branches.length - 1].id);
  }

  // v2.0 flight_stats & per-branch waterfall spans
  const flight_stats = computeFlightStats(flight, redactionReport);
  const waterfallByBranch = {};
  for (const branch of flight.branches) {
    waterfallByBranch[branch.id] = buildWaterfallSpans(branch.steps || []);
  }

  const bundle = {
    schema: 'agentcast/2.0',
    exportedAt: new Date().toISOString(),
    defaultTheme: options.defaultTheme === 'light' ? 'light' : 'dark',
    flight,
    integrity: integrityBefore,
    redactionReport,
    comparison,
    flight_stats,
    waterfallByBranch
  };

  const payloadJson = safeJsonForScript(bundle);
  if (options.strictVerify !== false) {
    const serialized = JSON.stringify(flight);
    const residual = scanSecrets(serialized);
    if (!residual.clean) {
      throw new Error(`Redaction verification failed — residual patterns detected: ${residual.matches.map((m) => m.ruleId).join(', ')}`);
    }
    if (Array.isArray(options.extraRedactPatterns)) {
      for (const secret of options.extraRedactPatterns) {
        if (typeof secret === 'string' && secret.length >= 4 && serialized.includes(secret)) {
          throw new Error('Redaction verification failed — custom pattern remained in exported payload.');
        }
      }
    }
  }

  const html = renderPlayerHtml({
    title: flight.title,
    payloadJson,
    defaultTheme: bundle.defaultTheme
  });

  return { html, flight, redactionReport, integrity: integrityBefore, comparison, flight_stats };
}

/**
 * Exports a flight directly to disk as a `.agentcast.html` file.
 * @param {object} flight
 * @param {string} outPath
 * @param {object} [options]
 */
export function writeAgentcastFile(flight, outPath, options = {}) {
  const result = exportAgentcastHtml(flight, options);
  const abs = atomicWriteFileSync(outPath, result.html);
  return { ...result, outPath: abs, bytes: Buffer.byteLength(result.html, 'utf8') };
}
