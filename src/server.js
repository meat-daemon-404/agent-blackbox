/**
 * Zero-dependency Local Workbench Server for agent-blackbox.
 * Serves the static Cursor-styled UI in public/ plus a full JSON REST API
 * for recording, appending steps, time-forking, comparing branches, importing JSONL,
 * scrubbing secrets, and downloading standalone .agentcast.html replays.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlightRecorder, FlightStore, verifyFlightIntegrity } from './core/recorder.js';
import { forkFlight, compareBranches } from './core/forker.js';
import { redactFlight, redactText, scanSecrets } from './core/redactor.js';
import { importJsonlTranscript, getDemoFlights } from './core/importers.js';
import { exportAgentcastHtml } from './core/exporter.js';
import { computeFlightStats, buildWaterfallSpans } from './core/stats.js';
import { exportOtlpJson, importOtlpJson } from './core/otlp.js';
import { detectAnomalies } from './core/anomalies.js';
import { compareMultipleFlights } from './core/multi_compare.js';
import { exportFlightReportHtml } from './core/report_exporter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function readBody(req, limitBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        const err = new Error('Request body too large');
        err.statusCode = 413;
        fail(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        settled = true;
        resolve({});
        return;
      }
      try {
        settled = true;
        resolve(JSON.parse(raw));
      } catch (err) {
        fail(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on('error', fail);
  });
}

function seedDemosIfEmpty(store) {
  const existing = store.listFlights();
  if (existing.length === 0) {
    for (const demo of getDemoFlights()) {
      store.saveFlight(demo);
    }
  }
}

export function createServer(options = {}) {
  const store = new FlightStore(options.storeDir || path.resolve(process.cwd(), '.agent-blackbox'));
  const publicDir = options.publicDir || DEFAULT_PUBLIC_DIR;
  if (options.seedDemos !== false) {
    seedDemosIfEmpty(store);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return sendError(res, 400, 'Malformed URL encoding.');
      }
      const method = (req.method || 'GET').toUpperCase();

      // Health
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'agent-blackbox',
          version: '3.0.0',
          flightCount: store.listFlights().length
        });
      }

      // List flights
      if (method === 'GET' && pathname === '/api/flights') {
        return sendJson(res, 200, { flights: store.listFlights() });
      }

      // Create new flight
      if (method === 'POST' && pathname === '/api/flights') {
        const body = await readBody(req);
        const rec = new FlightRecorder({
          id: body.id,
          title: body.title || 'New Agent Flight',
          description: body.description || '',
          repo: body.repo || 'workspace/local',
          agent: body.agent || 'coding-agent',
          model: body.model || 'claude-3.7-sonnet',
          tags: Array.isArray(body.tags) ? body.tags : []
        });
        if (Array.isArray(body.steps)) {
          for (const s of body.steps) {
            rec.recordStep(s);
          }
        }
        const flight = rec.snapshot();
        store.saveFlight(flight);
        return sendJson(res, 201, { flight });
      }

      // Import JSONL / OpenAI / Claude transcript
      if (method === 'POST' && pathname === '/api/import') {
        const body = await readBody(req);
        const imported = importJsonlTranscript(body.raw || '', {
          format: body.format || 'auto',
          title: body.title,
          repo: body.repo,
          agent: body.agent,
          model: body.model,
          tags: body.tags
        });
        store.saveFlight(imported.flight);
        return sendJson(res, 201, imported);
      }

      // Import OTLP/JSON trace
      if (method === 'POST' && pathname === '/api/import/otlp') {
        const body = await readBody(req);
        const payload = body.otlp !== undefined ? body.otlp : body;
        const imported = importOtlpJson(payload, {
          id: body.id,
          title: body.title,
          repo: body.repo,
          agent: body.agent,
          model: body.model
        });
        store.saveFlight(imported.flight);
        return sendJson(res, 201, imported);
      }

      // Multi-trace comparison (2..N flights)
      if (method === 'POST' && pathname === '/api/compare-multi') {
        const body = await readBody(req);
        const ids = Array.isArray(body.flightIds) ? body.flightIds : [];
        const flights = ids.length
          ? ids.map((id) => {
              const f = store.loadFlight(id);
              if (!f) {
                const err = new Error(`Flight not found: ${id}`);
                err.statusCode = 404;
                throw err;
              }
              return f;
            })
          : Array.isArray(body.flights)
            ? body.flights
            : [];
        const result = compareMultipleFlights(flights, {
          baselineId: body.baselineId,
          branchByFlight: body.branchByFlight,
          anomalyThresholds: body.anomalyThresholds
        });
        return sendJson(res, 200, result);
      }

      // Multi-flight HTML observability report
      if (method === 'POST' && pathname === '/api/report') {
        const body = await readBody(req);
        const ids = Array.isArray(body.flightIds) ? body.flightIds : [];
        const flights = ids.length
          ? ids.map((id) => {
              const f = store.loadFlight(id);
              if (!f) {
                const err = new Error(`Flight not found: ${id}`);
                err.statusCode = 404;
                throw err;
              }
              return f;
            })
          : Array.isArray(body.flights)
            ? body.flights
            : store.listFlights().map((meta) => store.loadFlight(meta.id)).filter(Boolean);
        const result = exportFlightReportHtml(flights, {
          title: body.title,
          defaultTheme: body.theme === 'light' ? 'light' : 'dark',
          baselineId: body.baselineId,
          anomalyThresholds: body.anomalyThresholds
        });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Agent-Blackbox-Redactions': String(result.redactionSummary.totalRedactions)
        });
        res.end(result.html);
        return;
      }

      // Standalone text redaction check
      if (method === 'POST' && pathname === '/api/redact') {
        const body = await readBody(req);
        const redacted = redactText(String(body.text || ''), {
          extraPatterns: Array.isArray(body.extraPatterns) ? body.extraPatterns : undefined
        });
        const residual = scanSecrets(redacted.text);
        return sendJson(res, 200, { ...redacted, clean: residual.clean, residual: residual.matches });
      }

      // Reset / reload built-in demos
      if (method === 'POST' && pathname === '/api/demos/seed') {
        const demos = getDemoFlights();
        for (const demo of demos) {
          store.saveFlight(demo);
        }
        return sendJson(res, 200, { seeded: demos.map((d) => d.id) });
      }

      // /api/flights/:id...
      const flightMatch = pathname.match(/^\/api\/flights\/([^/]+)(?:\/(.*))?$/);
      if (flightMatch) {
        const flightId = flightMatch[1];
        const sub = flightMatch[2] || '';

        if (method === 'GET' && sub === '') {
          const flight = store.loadFlight(flightId);
          if (!flight) return sendError(res, 404, `Flight not found: ${flightId}`);
          const integrity = verifyFlightIntegrity(flight);
          const scan = scanSecrets(JSON.stringify(flight));
          return sendJson(res, 200, { flight, integrity, secretScan: scan });
        }

        if (method === 'DELETE' && sub === '') {
          const deleted = store.deleteFlight(flightId);
          if (!deleted) return sendError(res, 404, `Flight not found: ${flightId}`);
          return sendJson(res, 200, { deleted: true, id: flightId });
        }

        if (method === 'POST' && sub === 'steps') {
          const flight = store.loadFlight(flightId);
          if (!flight) return sendError(res, 404, `Flight not found: ${flightId}`);
          const body = await readBody(req);
          const rec = FlightRecorder.fromJSON(flight);
          const step = rec.recordStep(body, body.branchId || flight.activeBranchId);
          const updated = rec.snapshot();
          store.saveFlight(updated);
          return sendJson(res, 201, { step, flight: updated });
        }

        if (method === 'POST' && sub === 'fork') {
          const flight = store.loadFlight(flightId);
          if (!flight) return sendError(res, 404, `Flight not found: ${flightId}`);
          const body = await readBody(req);
          if (typeof body.atStep === 'boolean' || body.atStep === '' || body.atStep === null || body.atStep === undefined) {
            return sendError(res, 400, 'atStep must be an integer step index.');
          }
          const { flight: updated, branch } = forkFlight(flight, {
            sourceBranchId: body.sourceBranchId,
            atStep: body.atStep,
            includeStep: Boolean(body.includeStep),
            newBranchId: body.newBranchId,
            name: body.name,
            label: body.label,
            model: body.model,
            note: body.note,
            inject: body.inject,
            steps: body.steps
          });
          store.saveFlight(updated);
          return sendJson(res, 201, { branch, flight: updated });
        }

        if (method === 'GET' && sub === 'stats') {
          const flight = store.loadFlight(flightId);
          if (!flight) return sendError(res, 404, `Flight not found: ${flightId}`);
          const stats = computeFlightStats(flight);
          const waterfall = {};
          for (const b of flight.branches || []) {
            waterfall[b.id] = buildWaterfallSpans(b.steps || []);
          }
          return sendJson(res, 200, { flight_stats: stats, waterfallByBranch: waterfall });
        }

        if (method === 'GET' && sub === 'anomalies') {
          const flight = store.loadFlight(flightId);
          if (!flight) return sendError(res, 404, `Flight not found: ${flightId}`);
          return sendJson(res, 200, detectAnomalies(flight));
        }

        if (method === 'GET' && sub === 'otlp') {
          const flight = store.loadFlight(flightId);
          if (!flight) return sendError(res, 404, `Flight not found: ${flightId}`);
          const result = exportOtlpJson(flight);
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Agent-Blackbox-Redactions': String(result.redactionReport.totalRedactions)
          });
          res.end(JSON.stringify(result.otlp, null, 2));
          return;
        }

        if (method === 'GET' && sub === 'report') {
          const flight = store.loadFlight(flightId);
          if (!flight) return sendError(res, 404, `Flight not found: ${flightId}`);
          const theme = url.searchParams.get('theme') === 'light' ? 'light' : 'dark';
          const result = exportFlightReportHtml(flight, { defaultTheme: theme });
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Agent-Blackbox-Redactions': String(result.redactionSummary.totalRedactions)
          });
          res.end(result.html);
          return;
        }

        if (method === 'GET' && sub === 'compare') {
          const flight = store.loadFlight(flightId);
          if (!flight) return sendError(res, 404, `Flight not found: ${flightId}`);
          const branchA = url.searchParams.get('a') || flight.branches[0]?.id;
          const branchB = url.searchParams.get('b') || flight.branches[flight.branches.length - 1]?.id;
          const diff = compareBranches(flight, branchA, branchB);
          return sendJson(res, 200, diff);
        }

        if (method === 'POST' && sub === 'redact') {
          const flight = store.loadFlight(flightId);
          if (!flight) return sendError(res, 404, `Flight not found: ${flightId}`);
          const { flight: redacted, report } = redactFlight(flight);
          store.saveFlight(redacted);
          return sendJson(res, 200, { flight: redacted, report });
        }

        if (method === 'GET' && sub === 'export') {
          const flight = store.loadFlight(flightId);
          if (!flight) return sendError(res, 404, `Flight not found: ${flightId}`);
          const theme = url.searchParams.get('theme') === 'light' ? 'light' : 'dark';
          const result = exportAgentcastHtml(flight, { defaultTheme: theme });
          const download = url.searchParams.get('download') === '1';
          const headers = {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Agent-Blackbox-Redactions': String(result.redactionReport.totalRedactions)
          };
          if (download) {
            headers['Content-Disposition'] = `attachment; filename="${flightId.replace(/[^a-zA-Z0-9._-]/g, '_')}.agentcast.html"`;
          }
          res.writeHead(200, headers);
          res.end(result.html);
          return;
        }
      }

      // Static files from public/
      if (method === 'GET' || method === 'HEAD') {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const publicRoot = path.resolve(publicDir);
        const resolved = path.resolve(publicRoot, relPath);
        if (resolved !== publicRoot && !resolved.startsWith(publicRoot + path.sep)) {
          return sendError(res, 403, 'Forbidden');
        }
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          const ext = path.extname(resolved).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'X-Content-Type-Options': 'nosniff'
          });
          if (method === 'HEAD') return res.end();
          return fs.createReadStream(resolved).pipe(res);
        }
        // Fallback to index.html for SPA routes
        const indexPath = path.join(publicRoot, 'index.html');
        if (fs.existsSync(indexPath)) {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff'
          });
          if (method === 'HEAD') return res.end();
          return fs.createReadStream(indexPath).pipe(res);
        }
      }

      return sendError(res, 404, `Not found: ${method} ${pathname}`);
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
      return sendError(res, status, err.message || String(err));
    }
  });

  server.store = store;
  return server;
}
