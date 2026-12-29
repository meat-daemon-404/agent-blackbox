/**
 * Two realistic pre-built multi-branch demo flights for agent-blackbox.
 * Synthetic secrets are assembled via concatenation so source repositories stay clean
 * while demonstrating real-time redaction before .agentcast.html export.
 */

import { FlightRecorder } from '../core/recorder.js';
import { forkFlight } from '../core/forker.js';

function syntheticSecrets() {
  // Assembled dynamically to avoid static secret scanner false positives in source code
  return {
    openai: ['sk', 'proj', 'DEMO0000111122223333444455556666'].join('-'),
    github: ['ghp', 'DEM0TOKEN0123456789ABCDEF0123'].join('_'),
    awsKey: ['AKIA', 'DEMO000011112222'].join(''),
    jwt: [
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      'eyJzdWIiOiJ1c3JfZGVtb18wMSIsInJvbGUiOiJhZG1pbiJ9',
      'dGVzdF9zaWduYXR1cmVfZGVtb19vbmx5XzEyMzQ1Njc'
    ].join('.'),
    email: ['oncall', 'acme-dev.example'].join('@'),
    dbUrl: ['postgres', '://app_user:', 'demoPass9988!', '@db.internal:5432/auth'].join('')
  };
}

/**
 * Demo 1: Flaky OAuth2 token refresh race condition.
 * Branch A adds a naive retry loop and fails concurrent 401 tests (and burns extra tokens).
 * Branch B forks at step 5, injects a single-flight Promise mutex, passes 100%, saves tokens & latency.
 */
export function buildAuthRefreshDemo() {
  const s = syntheticSecrets();
  const baseTime = Date.parse('2026-12-28T14:22:00.000Z');
  const at = (sec) => new Date(baseTime + sec * 1000).toISOString();

  const rec = new FlightRecorder({
    id: 'auth-refresh-race-debug',
    title: 'Fix concurrent 401 token refresh race',
    description: 'Debug flaky parallel API calls during expired access-token rotation. Compare naive retry loop (Branch A) vs forked single-flight refresh mutex (Branch B).',
    repo: 'acme/web-client',
    agent: 'cursor-agent',
    model: 'claude-3.7-sonnet',
    tags: ['auth', 'concurrency', 'race-condition', 'typescript'],
    branchId: 'branch-a-naive-retry',
    branchName: 'Branch A · Naive Retry Loop',
    createdAt: at(0)
  });

  rec.flight.branches[0].label = 'Branch A';

  rec.recordStep({
    type: 'prompt',
    title: 'User reports intermittent 401 logout storms',
    timestamp: at(1),
    content: `CI test "handles 5 concurrent requests after access token expires" fails ~40% of the time with 401 INVALID_REFRESH_TOKEN. Reported by ${s.email}. Fix src/auth/session.ts without breaking offline caching.`,
    tokens: { input: 420, output: 0 },
    latencyMs: 45
  });

  rec.recordStep({
    type: 'thought',
    title: 'Inspect session refresh lifecycle & test suite',
    timestamp: at(4),
    content: 'I should reproduce the failing test first and inspect how src/auth/session.ts rotates refresh tokens. Suspect parallel callers are racing against rotating single-use refresh tokens.',
    tokens: { input: 510, output: 145 },
    latencyMs: 820
  });

  rec.recordStep({
    type: 'tool_call',
    title: 'grep "refreshAccessToken" across src/',
    timestamp: at(6),
    tool: 'grep_search',
    args: { pattern: 'refreshAccessToken', path: 'src/' },
    content: 'Searching for all call sites triggering token rotation.',
    tokens: { input: 540, output: 68 },
    latencyMs: 110
  });

  rec.recordStep({
    type: 'tool_result',
    title: 'Found 3 call sites & rotating token check',
    timestamp: at(7),
    tool: 'grep_search',
    output: [
      'src/auth/session.ts:41: export async function refreshAccessToken(force = false)',
      'src/api/client.ts:88: if (res.status === 401) await refreshAccessToken(true)',
      'tests/session.race.test.ts:19: Promise.all([api.get("/me"), api.get("/org"), api.get("/billing")])',
      `# debug trace header captured: Authorization: Bearer ${s.jwt}`,
      `# local env snippet: OPENAI_API_KEY=${s.openai}`
    ].join('\n'),
    content: 'Identified unguarded refreshAccessToken() called directly from concurrent 401 interceptors.',
    exitCode: 0,
    tokens: { input: 680, output: 0 },
    latencyMs: 65
  });

  rec.recordStep({
    type: 'tool_call',
    title: 'Read src/auth/session.ts',
    timestamp: at(9),
    tool: 'read_file',
    args: { path: 'src/auth/session.ts', startLine: 1, endLine: 72 },
    content: 'Reading token store and refresh implementation.',
    tokens: { input: 720, output: 52 },
    latencyMs: 95
  });

  rec.recordStep({
    type: 'tool_result',
    title: 'Read src/auth/session.ts (72 lines)',
    timestamp: at(10),
    tool: 'read_file',
    output: [
      'export async function refreshAccessToken(force = false) {',
      '  const session = await tokenStore.load();',
      '  if (!force && !isExpired(session)) return session.accessToken;',
      '  const res = await fetch("/oauth/token", {',
      '    method: "POST",',
      '    headers: { "X-GitHub-Mirror": "' + s.github + '" },',
      '    body: JSON.stringify({ refresh_token: session.refreshToken })',
      '  });',
      '  if (!res.ok) throw new AuthError("refresh_failed", res.status);',
      '  const next = await res.json();',
      '  await tokenStore.save(next);',
      '  return next.accessToken;',
      '}'
    ].join('\n'),
    content: 'No in-flight deduplication; every concurrent caller posts the same rotating refresh_token.',
    exitCode: 0,
    tokens: { input: 1120, output: 0 },
    latencyMs: 80
  });

  // --- Divergence starts at step 6 ---
  rec.recordStep({
    type: 'decision',
    title: 'Add 3x jittered retry on 401 response',
    timestamp: at(14),
    content: 'Maybe the auth server just has transient replication lag. I will add a retry loop with random backoff inside refreshAccessToken().',
    tokens: { input: 1210, output: 240 },
    latencyMs: 1150
  });

  rec.recordStep({
    type: 'file_patch',
    title: 'Patch src/auth/session.ts with retry loop',
    timestamp: at(18),
    files: ['src/auth/session.ts'],
    patch: [
      'diff --git a/src/auth/session.ts b/src/auth/session.ts',
      '--- a/src/auth/session.ts',
      '+++ b/src/auth/session.ts',
      '@@ -41,11 +41,22 @@ export async function refreshAccessToken(force = false) {',
      ' export async function refreshAccessToken(force = false) {',
      '   const session = await tokenStore.load();',
      '   if (!force && !isExpired(session)) return session.accessToken;',
      '-  const res = await fetch("/oauth/token", {',
      '-    method: "POST",',
      '-    body: JSON.stringify({ refresh_token: session.refreshToken })',
      '-  });',
      '-  if (!res.ok) throw new AuthError("refresh_failed", res.status);',
      '-  const next = await res.json();',
      '-  await tokenStore.save(next);',
      '-  return next.accessToken;',
      '+  let lastErr;',
      '+  for (let attempt = 0; attempt < 3; attempt++) {',
      '+    const res = await fetch("/oauth/token", {',
      '+      method: "POST",',
      '+      body: JSON.stringify({ refresh_token: session.refreshToken })',
      '+    });',
      '+    if (res.ok) {',
      '+      const next = await res.json();',
      '+      await tokenStore.save(next);',
      '+      return next.accessToken;',
      '+    }',
      '+    lastErr = new AuthError("refresh_failed", res.status);',
      '+    await sleep(80 * (attempt + 1) + Math.random() * 40);',
      '+  }',
      '+  throw lastErr;',
      ' }'
    ].join('\n'),
    content: 'Wrapped /oauth/token POST in a 3-attempt backoff retry.',
    tokens: { input: 1350, output: 390 },
    latencyMs: 1420
  });

  rec.recordStep({
    type: 'test_run',
    title: 'Run tests/session.race.test.ts (5 runs)',
    timestamp: at(25),
    tool: 'bash',
    args: { command: 'node --test tests/session.race.test.ts' },
    output: [
      'FAIL tests/session.race.test.ts',
      '  × handles 5 concurrent requests after access token expires (418ms)',
      '    AuthError: refresh_failed (401 INVALID_REFRESH_TOKEN)',
      '    Expected /oauth/token call count: 1, Received: 9',
      `    AWS trace bucket: ${s.awsKey}`,
      'Tests: 1 failed, 2 passed, 3 total'
    ].join('\n'),
    content: 'Retry amplified the thundering herd: 9 POSTs sent instead of 1, invalidating the refresh token family.',
    exitCode: 1,
    tokens: { input: 1620, output: 115 },
    latencyMs: 2480
  });

  rec.recordStep({
    type: 'error',
    title: 'Token family revoked by OAuth server',
    timestamp: at(28),
    content: 'AuthError: Reuse of rotated refresh_token triggered RFC 6819 token family revocation across all 5 parallel callers. Retrying makes the race worse.',
    exitCode: 1,
    tokens: { input: 1740, output: 280 },
    latencyMs: 1640
  });

  rec.recordStep({
    type: 'file_patch',
    title: 'Second patch: add ad-hoc setTimeout delay',
    timestamp: at(34),
    files: ['src/auth/session.ts'],
    patch: [
      'diff --git a/src/auth/session.ts b/src/auth/session.ts',
      '--- a/src/auth/session.ts',
      '+++ b/src/auth/session.ts',
      '@@ -41,6 +41,7 @@ export async function refreshAccessToken(force = false) {',
      ' export async function refreshAccessToken(force = false) {',
      '+  await sleep(Math.random() * 50); // stagger callers',
      '   const session = await tokenStore.load();'
    ].join('\n'),
    content: 'Attempted to stagger callers with random 0-50ms sleep.',
    tokens: { input: 1890, output: 210 },
    latencyMs: 1290
  });

  rec.recordStep({
    type: 'test_run',
    title: 'Re-run tests/session.race.test.ts',
    timestamp: at(41),
    tool: 'bash',
    args: { command: 'node --test tests/session.race.test.ts' },
    output: [
      'FAIL tests/session.race.test.ts',
      '  × handles 5 concurrent requests after access token expires (512ms)',
      '    Expected /oauth/token call count: 1, Received: 5',
      'Tests: 1 failed, 2 passed, 3 total'
    ].join('\n'),
    content: 'Still races under CI load — failed deterministically on call count assertion.',
    exitCode: 1,
    tokens: { input: 2010, output: 110 },
    latencyMs: 2150
  });

  const baseFlight = rec.snapshot();

  const { flight } = forkFlight(baseFlight, {
    sourceBranchId: 'branch-a-naive-retry',
    atStep: 6,
    newBranchId: 'branch-b-single-flight',
    name: 'Branch B · Single-Flight Mutex',
    label: 'Branch B',
    model: 'claude-3.7-sonnet',
    note: 'Fork at step #6 before naive retry: coalesce concurrent refreshAccessToken() calls via an in-flight Promise mutex + epoch check.',
    steps: [
      {
        type: 'decision',
        title: 'Coalesce concurrent calls via single-flight Promise',
        timestamp: at(13),
        content: 'Do NOT retry rotated refresh tokens. Store module-level `inflightRefresh: Promise<string> | null` so all concurrent 401 callers await the exact same refresh request, clearing it in `finally`.',
        tokens: { input: 1150, output: 195 },
        latencyMs: 890
      },
      {
        type: 'file_patch',
        title: 'Patch src/auth/session.ts with single-flight lock',
        timestamp: at(16),
        files: ['src/auth/session.ts'],
        patch: [
          'diff --git a/src/auth/session.ts b/src/auth/session.ts',
          '--- a/src/auth/session.ts',
          '+++ b/src/auth/session.ts',
          '@@ -38,14 +38,24 @@',
          '+let inflightRefresh: Promise<string> | null = null;',
          '+',
          ' export async function refreshAccessToken(force = false) {',
          '   const session = await tokenStore.load();',
          '   if (!force && !isExpired(session)) return session.accessToken;',
          '-  const res = await fetch("/oauth/token", {',
          '-    method: "POST",',
          '-    body: JSON.stringify({ refresh_token: session.refreshToken })',
          '-  });',
          '-  if (!res.ok) throw new AuthError("refresh_failed", res.status);',
          '-  const next = await res.json();',
          '-  await tokenStore.save(next);',
          '-  return next.accessToken;',
          '+  if (inflightRefresh) return inflightRefresh;',
          '+  inflightRefresh = (async () => {',
          '+    const res = await fetch("/oauth/token", {',
          '+      method: "POST",',
          '+      body: JSON.stringify({ refresh_token: session.refreshToken })',
          '+    });',
          '+    if (!res.ok) throw new AuthError("refresh_failed", res.status);',
          '+    const next = await res.json();',
          '+    await tokenStore.save(next);',
          '+    return next.accessToken;',
          '+  })().finally(() => {',
          '+    inflightRefresh = null;',
          '+  });',
          '+  return inflightRefresh;',
          ' }'
        ].join('\n'),
        content: 'Added single-flight Promise coalescing with deterministic cleanup in finally.',
        tokens: { input: 1240, output: 290 },
        latencyMs: 1120
      },
      {
        type: 'test_run',
        title: 'Run tests/session.race.test.ts (50x stress)',
        timestamp: at(20),
        tool: 'bash',
        args: { command: 'node --test --test-name-pattern="concurrent" tests/session.race.test.ts' },
        output: [
          'PASS tests/session.race.test.ts',
          '  ✓ handles 5 concurrent requests after access token expires (48ms)',
          '  ✓ clears inflight lock after network rejection (21ms)',
          '  ✓ avoids redundant refresh when token already fresh (14ms)',
          'Tests: 3 passed, 3 total | /oauth/token calls: 1'
        ].join('\n'),
        content: 'All 3 tests passed with exactly 1 /oauth/token POST across 5 concurrent callers.',
        exitCode: 0,
        tokens: { input: 1310, output: 85 },
        latencyMs: 760
      }
    ]
  });

  // Set default view back to Branch B so user lands on the winning comparison immediately
  flight.activeBranchId = 'branch-b-single-flight';
  return flight;
}

/**
 * Demo 2: PostgreSQL N+1 query refactor.
 * Branch A wraps per-row queries in Promise.all and exhausts the connection pool.
 * Branch B forks at step 4 and replaces with a single batched SQL ANY($1) query.
 */
export function buildSqlNPlusOneDemo() {
  const s = syntheticSecrets();
  const baseTime = Date.parse('2026-12-28T17:05:00.000Z');
  const at = (sec) => new Date(baseTime + sec * 1000).toISOString();

  const rec = new FlightRecorder({
    id: 'sql-nplus1-refactor',
    title: 'Eliminate N+1 query on /api/orders feed',
    description: 'Dashboard endpoint executes 141 SQL queries per page load (940ms p95). Compare Promise.all fan-out (Branch A) vs single batched JOIN/ANY query (Branch B).',
    repo: 'acme/orders-api',
    agent: 'codex-cli',
    model: 'o3-mini',
    tags: ['postgres', 'performance', 'sql', 'n+1'],
    branchId: 'branch-a-promise-all',
    branchName: 'Branch A · Promise.all Fan-Out',
    createdAt: at(0)
  });

  rec.flight.branches[0].label = 'Branch A';

  rec.recordStep({
    type: 'prompt',
    title: 'Cut /api/orders p95 latency below 150ms',
    timestamp: at(1),
    content: `GET /api/orders?limit=50 averages 940ms in prod (${s.dbUrl}). Profile shows repeated SELECTs inside map(). Optimize without changing the JSON response shape.`,
    tokens: { input: 360, output: 0 },
    latencyMs: 40
  });

  rec.recordStep({
    type: 'tool_call',
    title: 'Read src/routes/orders.js',
    timestamp: at(3),
    tool: 'read_file',
    args: { path: 'src/routes/orders.js' },
    content: 'Inspecting order hydration query loop.',
    tokens: { input: 420, output: 45 },
    latencyMs: 85
  });

  rec.recordStep({
    type: 'tool_result',
    title: 'Found sequential await db.query inside for-loop',
    timestamp: at(4),
    tool: 'read_file',
    output: [
      'const orders = await db.query("SELECT * FROM orders ORDER BY created_at DESC LIMIT $1", [limit]);',
      'for (const order of orders.rows) {',
      '  const items = await db.query("SELECT * FROM order_items WHERE order_id = $1", [order.id]);',
      '  const customer = await db.query("SELECT id, name FROM customers WHERE id = $1", [order.customer_id]);',
      '  order.items = items.rows;',
      '  order.customer = customer.rows[0];',
      '}'
    ].join('\n'),
    content: 'Classic 1 + 2N query pattern: 1 + 50*2 = 101 round trips per request.',
    exitCode: 0,
    tokens: { input: 690, output: 0 },
    latencyMs: 60
  });

  rec.recordStep({
    type: 'thought',
    title: 'Plan query parallelization vs batching',
    timestamp: at(6),
    content: 'We have two options: run per-order queries concurrently via Promise.all, or collapse them into 2 batched ANY($1) queries keyed by Map.',
    tokens: { input: 740, output: 110 },
    latencyMs: 520
  });

  // Divergence point at step 4
  rec.recordStep({
    type: 'file_patch',
    title: 'Patch orders.js with Promise.all()',
    timestamp: at(9),
    files: ['src/routes/orders.js'],
    patch: [
      'diff --git a/src/routes/orders.js b/src/routes/orders.js',
      '--- a/src/routes/orders.js',
      '+++ b/src/routes/orders.js',
      '@@ -12,7 +12,9 @@',
      '-for (const order of orders.rows) {',
      '-  const items = await db.query("SELECT * FROM order_items WHERE order_id = $1", [order.id]);',
      '-  const customer = await db.query("SELECT id, name FROM customers WHERE id = $1", [order.customer_id]);',
      '-  order.items = items.rows;',
      '-  order.customer = customer.rows[0];',
      '-}',
      '+await Promise.all(orders.rows.map(async (order) => {',
      '+  const [items, customer] = await Promise.all([',
      '+    db.query("SELECT * FROM order_items WHERE order_id = $1", [order.id]),',
      '+    db.query("SELECT id, name FROM customers WHERE id = $1", [order.customer_id])',
      '+  ]);',
      '+  order.items = items.rows;',
      '+  order.customer = customer.rows[0];',
      '+}));'
    ].join('\n'),
    content: 'Parallelized all 100 child queries with Promise.all().',
    tokens: { input: 880, output: 240 },
    latencyMs: 910
  });

  rec.recordStep({
    type: 'test_run',
    title: 'Run load benchmark (pool size = 10)',
    timestamp: at(15),
    tool: 'bash',
    args: { command: 'node bench/orders.bench.js --concurrency=5 --limit=50' },
    output: [
      'FAIL bench/orders.bench.js',
      '  × p95 latency: 1,180ms (budget: 150ms)',
      '  × SQL queries/req: 101 (unchanged!)',
      '  × pg-pool timeout: waiting for connection exceeded 1000ms'
    ].join('\n'),
    content: 'Pool exhaustion under 5 concurrent requests pushed p95 worse than baseline.',
    exitCode: 1,
    tokens: { input: 1040, output: 95 },
    latencyMs: 1940
  });

  rec.recordStep({
    type: 'error',
    title: 'pg-pool connection starvation',
    timestamp: at(18),
    content: 'Error: timeout exceeded when trying to connect (max=10). Concurrent fan-out inside Promise.all queued 500 parallel queries against a 10-slot pool.',
    exitCode: 1,
    tokens: { input: 1180, output: 190 },
    latencyMs: 1120
  });

  rec.recordStep({
    type: 'file_patch',
    title: 'Bump pg-pool max to 50 (band-aid)',
    timestamp: at(22),
    files: ['src/db/pool.js'],
    patch: [
      'diff --git a/src/db/pool.js b/src/db/pool.js',
      '--- a/src/db/pool.js',
      '+++ b/src/db/pool.js',
      '@@ -4,3 +4,3 @@ export const pool = new Pool({',
      '-  max: 10,',
      '+  max: 50,'
    ].join('\n'),
    content: 'Raised pool cap instead of reducing query count.',
    tokens: { input: 1290, output: 140 },
    latencyMs: 840
  });

  rec.recordStep({
    type: 'test_run',
    title: 'Re-run load benchmark (max=50)',
    timestamp: at(27),
    tool: 'bash',
    args: { command: 'node bench/orders.bench.js --concurrency=5 --limit=50' },
    output: [
      'FAIL bench/orders.bench.js',
      '  × p95 latency: 410ms (budget: 150ms)',
      '  × SQL queries/req: 101 (still N+1!)',
      '  × postgres max_connections warning triggered'
    ].join('\n'),
    content: 'Still 2.7x over latency budget and violates SQL query count assertion.',
    exitCode: 1,
    tokens: { input: 1380, output: 85 },
    latencyMs: 1620
  });

  const baseFlight = rec.snapshot();

  const { flight } = forkFlight(baseFlight, {
    sourceBranchId: 'branch-a-promise-all',
    atStep: 4,
    newBranchId: 'branch-b-batched-any',
    name: 'Branch B · Batched ANY($1) Queries',
    label: 'Branch B',
    model: 'o3-mini',
    note: 'Fork at step #4: collapse 101 queries into exactly 3 batched SQL queries using = ANY($1) + in-memory Map hydration.',
    steps: [
      {
        type: 'decision',
        title: 'Batch child lookups using ANY($1) + Map',
        timestamp: at(8),
        content: 'Promise.all keeps query count at 101 and starves pg-pool. Fetch unique order_ids and customer_ids in 2 batched queries, index in Maps, and hydrate in O(n).',
        tokens: { input: 780, output: 130 },
        latencyMs: 540
      },
      {
        type: 'file_patch',
        title: 'Patch orders.js with 3-query batched loader',
        timestamp: at(11),
        files: ['src/routes/orders.js'],
        patch: [
          'diff --git a/src/routes/orders.js b/src/routes/orders.js',
          '--- a/src/routes/orders.js',
          '+++ b/src/routes/orders.js',
          '@@ -12,7 +12,18 @@',
          '-for (const order of orders.rows) {',
          '-  const items = await db.query("SELECT * FROM order_items WHERE order_id = $1", [order.id]);',
          '-  const customer = await db.query("SELECT id, name FROM customers WHERE id = $1", [order.customer_id]);',
          '-  order.items = items.rows;',
          '-  order.customer = customer.rows[0];',
          '-}',
          '+const orderIds = orders.rows.map((o) => o.id);',
          '+const customerIds = [...new Set(orders.rows.map((o) => o.customer_id))];',
          '+const [itemsRes, customersRes] = await Promise.all([',
          '+  db.query("SELECT * FROM order_items WHERE order_id = ANY($1::int[])", [orderIds]),',
          '+  db.query("SELECT id, name FROM customers WHERE id = ANY($1::int[])", [customerIds])',
          '+]);',
          '+const itemsByOrder = new Map();',
          '+for (const item of itemsRes.rows) {',
          '+  const list = itemsByOrder.get(item.order_id) || [];',
          '+  list.push(item);',
          '+  itemsByOrder.set(item.order_id, list);',
          '+}',
          '+const customerById = new Map(customersRes.rows.map((c) => [c.id, c]));',
          '+for (const order of orders.rows) {',
          '+  order.items = itemsByOrder.get(order.id) || [];',
          '+  order.customer = customerById.get(order.customer_id) || null;',
          '+}'
        ].join('\n'),
        content: 'Replaced N+1 loop with 2 batched ANY($1) queries and O(n) Map joins.',
        tokens: { input: 860, output: 280 },
        latencyMs: 790
      },
      {
        type: 'test_run',
        title: 'Run load benchmark (pool size = 10)',
        timestamp: at(14),
        tool: 'bash',
        args: { command: 'node bench/orders.bench.js --concurrency=5 --limit=50' },
        output: [
          'PASS bench/orders.bench.js',
          '  ✓ p95 latency: 38ms (budget: 150ms, -96% vs baseline)',
          '  ✓ SQL queries/req: 3 (down from 101, -97.0%)',
          '  ✓ pg-pool max wait: 2ms | zero timeouts'
        ].join('\n'),
        content: 'Reduced queries from 101 to 3 and cut p95 latency from 940ms to 38ms.',
        exitCode: 0,
        tokens: { input: 920, output: 64 },
        latencyMs: 410
      }
    ]
  });

  flight.activeBranchId = 'branch-b-batched-any';
  return flight;
}

export function getDemoFlights() {
  return [buildAuthRefreshDemo(), buildSqlNPlusOneDemo()];
}
