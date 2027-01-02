/**
 * Zero-dependency OTLP/HTTP Loopback Receiver (v3.2).
 * Accepts OpenTelemetry `POST /v1/traces` JSON payloads strictly on loopback
 * by default, enforces request body caps, scrubs all secrets before accepting
 * or persisting, and runs in dry-run mode unless `dryRun: false` is explicit.
 */

import http from 'node:http';
import path from 'node:path';
import { FlightStore } from './recorder.js';
import { isOtlpPayload, importOtlpJson } from './otlp.js';
import { redactFlight, scanSecrets } from './redactor.js';

export const DEFAULT_MAX_BODY_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_RECENT = 50;

/**
 * Checks whether a bind host resolves strictly to loopback.
 * @param {string} host
 */
export function isLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function countOtlpSpans(payload) {
  let total = 0;
  for (const rs of payload?.resourceSpans || []) {
    for (const ss of rs?.scopeSpans || []) {
      if (Array.isArray(ss?.spans)) total += ss.spans.length;
    }
  }
  return total;
}

function readRawBody(req, maxBodyBytes) {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    if (contentLengthHeader !== undefined) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > maxBodyBytes) {
        const err = new Error(`Request body exceeds ${maxBodyBytes} byte limit.`);
        err.statusCode = 413;
        req.resume();
        reject(err);
        return;
      }
    }

    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBodyBytes) {
        const err = new Error(`Request body exceeds ${maxBodyBytes} byte limit.`);
        err.statusCode = 413;
        fail(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve({ raw: Buffer.concat(chunks).toString('utf8'), bytes: total });
    });

    req.on('error', fail);
  });
}

/**
 * Creates a standalone OTLP/HTTP loopback receiver server.
 *
 * @param {object} [options]
 * @param {boolean} [options.dryRun=true] When true, validates & redacts without touching disk.
 * @param {string} [options.storeDir] Store directory used only when `dryRun === false`.
 * @param {number} [options.maxBodyBytes=5242880] Hard request body limit (bytes).
 * @param {string[]} [options.extraRedactPatterns] Additional custom literal secret strings to scrub.
 * @param {boolean} [options.strictVerify=true] Reject payloads with residual secret matches after scrub.
 * @param {(receipt: object) => void} [options.onTrace] Optional hook called on each accepted trace.
 */
export function createOtlpReceiver(options = {}) {
  const dryRun = options.dryRun !== false;
  const maxBodyBytes =
    options.maxBodyBytes !== undefined ? Number(options.maxBodyBytes) : DEFAULT_MAX_BODY_BYTES;
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1) {
    throw new Error(`Invalid maxBodyBytes: ${options.maxBodyBytes}. Expected positive integer.`);
  }

  const strictVerify = options.strictVerify !== false;
  const store = dryRun
    ? null
    : new FlightStore(options.storeDir || path.resolve(process.cwd(), '.agent-blackbox'));

  const stats = {
    acceptedTraces: 0,
    rejectedTraces: 0,
    totalSpans: 0,
    totalRedactions: 0,
    totalBytes: 0,
    recent: []
  };

  function recordRejection() {
    stats.rejectedTraces += 1;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        recordRejection();
        return sendJson(res, 400, { error: 'Malformed URL encoding.' });
      }
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'GET' && (pathname === '/health' || pathname === '/api/health')) {
        return sendJson(res, 200, {
          ok: true,
          service: 'agent-blackbox-otlp-receiver',
          version: '3.2.0',
          mode: dryRun ? 'dry-run' : 'persist',
          maxBodyBytes,
          acceptedTraces: stats.acceptedTraces,
          rejectedTraces: stats.rejectedTraces,
          totalSpans: stats.totalSpans,
          totalRedactions: stats.totalRedactions,
          totalBytes: stats.totalBytes,
          recentCount: stats.recent.length
        });
      }

      if (method === 'GET' && pathname === '/v1/receipts') {
        return sendJson(res, 200, {
          mode: dryRun ? 'dry-run' : 'persist',
          receipts: stats.recent
        });
      }

      if (pathname === '/v1/traces' || pathname === '/v1/traces/') {
        if (method !== 'POST') {
          res.setHeader('Allow', 'POST');
          recordRejection();
          return sendJson(res, 405, { error: `Method ${method} not allowed. Use POST /v1/traces.` });
        }

        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        if (!contentType.includes('application/json')) {
          req.resume();
          recordRejection();
          return sendJson(res, 415, {
            error: 'Unsupported Content-Type. Expected application/json (OTLP/HTTP JSON).'
          });
        }

        const { raw, bytes } = await readRawBody(req, maxBodyBytes);
        if (!raw.trim()) {
          recordRejection();
          return sendJson(res, 400, { error: 'Empty request body.' });
        }

        let payload;
        try {
          payload = JSON.parse(raw);
        } catch (err) {
          recordRejection();
          return sendJson(res, 400, { error: `Invalid JSON body: ${err.message}` });
        }

        if (!isOtlpPayload(payload)) {
          recordRejection();
          return sendJson(res, 400, {
            error: 'Invalid OTLP trace payload. Expected resourceSpans[].scopeSpans[].spans[].'
          });
        }

        const spanCount = countOtlpSpans(payload);
        let imported;
        try {
          imported = importOtlpJson(payload, {
            title: url.searchParams.get('title') || undefined
          });
        } catch (err) {
          recordRejection();
          return sendJson(res, 400, { error: `OTLP import failed: ${err.message}` });
        }

        const { flight: scrubbed, report } = redactFlight(imported.flight, {
          extraPatterns: options.extraRedactPatterns
        });

        const residual = scanSecrets(JSON.stringify(scrubbed));
        if (strictVerify && !residual.clean) {
          recordRejection();
          return sendJson(res, 422, {
            error: 'Residual secret detected after redaction.',
            rules: [...new Set(residual.matches.map((m) => m.ruleId))]
          });
        }

        let persisted = false;
        let savedPath = null;
        if (!dryRun && store) {
          savedPath = store.saveFlight(scrubbed);
          persisted = true;
        }

        const receipt = {
          receivedAt: new Date().toISOString(),
          dryRun,
          persisted,
          ...(savedPath ? { savedPath } : {}),
          flightId: scrubbed.id,
          title: scrubbed.title,
          spanCount,
          importedSteps: imported.importedSteps,
          importedBranches: imported.importedBranches,
          bytes,
          redactionsScrubbed: report.totalRedactions,
          countsByRule: report.countsByRule,
          clean: residual.clean
        };

        stats.acceptedTraces += 1;
        stats.totalSpans += spanCount;
        stats.totalRedactions += report.totalRedactions;
        stats.totalBytes += bytes;
        stats.recent.unshift(receipt);
        if (stats.recent.length > DEFAULT_MAX_RECENT) {
          stats.recent.length = DEFAULT_MAX_RECENT;
        }

        if (typeof options.onTrace === 'function') {
          options.onTrace(receipt);
        }

        return sendJson(res, 200, {
          partialSuccess: {},
          agentBlackbox: receipt
        });
      }

      return sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
    } catch (err) {
      recordRejection();
      const status = err?.statusCode || 500;
      return sendJson(res, status, { error: err?.message || 'Internal receiver error' });
    }
  });

  server.getStats = () => ({
    mode: dryRun ? 'dry-run' : 'persist',
    acceptedTraces: stats.acceptedTraces,
    rejectedTraces: stats.rejectedTraces,
    totalSpans: stats.totalSpans,
    totalRedactions: stats.totalRedactions,
    totalBytes: stats.totalBytes,
    recent: [...stats.recent]
  });

  return server;
}
