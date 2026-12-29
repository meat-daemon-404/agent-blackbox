(function () {
  const state = {
    flights: [],
    flight: null,
    integrity: null,
    secretScan: null,
    comparison: null,
    branchId: null,
    compareA: null,
    compareB: null,
    stepIndex: 0,
    view: 'replay',
    playing: false,
    speed: 1,
    timer: null,
    search: ''
  };

  function $(id) { return document.getElementById(id); }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtNum(n) { return Number(n || 0).toLocaleString('en-US'); }
  function fmtMs(ms) {
    const v = Number(ms || 0);
    return v >= 1000 ? (v / 1000).toFixed(2) + 's' : Math.round(v) + 'ms';
  }

  function stepLabel(type) {
    const m = {
      prompt: 'PROMPT',
      thought: 'THINK',
      decision: 'DECISION',
      tool_call: 'CALL',
      tool_result: 'RESULT',
      file_patch: 'PATCH',
      test_run: 'TEST',
      error: 'ERROR'
    };
    return m[type] || String(type || 'STEP').toUpperCase();
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function activeBranch() {
    if (!state.flight || !state.flight.branches.length) return null;
    return state.flight.branches.find((b) => b.id === state.branchId) || state.flight.branches[0];
  }

  function stopPlay() {
    state.playing = false;
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    $('btn-play').textContent = 'Play';
  }

  function tickPlay() {
    if (!state.playing) return;
    const b = activeBranch();
    const steps = b ? b.steps : [];
    if (state.stepIndex >= steps.length - 1) {
      stopPlay();
      return;
    }
    const delay = Math.max(180, Math.min(1800, ((steps[state.stepIndex + 1].latencyMs || 700) * 0.85) / state.speed));
    state.timer = setTimeout(() => {
      state.stepIndex += 1;
      renderWorkspace();
      tickPlay();
    }, delay);
  }

  function togglePlay() {
    if (state.playing) return stopPlay();
    const b = activeBranch();
    if (!b || !b.steps.length) return;
    if (state.stepIndex >= b.steps.length - 1) state.stepIndex = 0;
    state.playing = true;
    $('btn-play').textContent = 'Pause';
    renderWorkspace();
    tickPlay();
  }

  async function loadFlights(selectId) {
    const data = await api('/api/flights');
    state.flights = data.flights || [];
    $('store-stats').textContent = `${state.flights.length} flight${state.flights.length === 1 ? '' : 's'}`;
    renderFlightList();
    const targetId = selectId || (state.flight && state.flight.id) || (state.flights[0] && state.flights[0].id);
    if (targetId) {
      await selectFlight(targetId);
    }
  }

  async function selectFlight(flightId, preferredBranchId) {
    stopPlay();
    const data = await api(`/api/flights/${encodeURIComponent(flightId)}`);
    state.flight = data.flight;
    state.integrity = data.integrity;
    state.secretScan = data.secretScan;
    state.branchId = preferredBranchId || state.flight.activeBranchId || (state.flight.branches[0] && state.flight.branches[0].id);
    state.compareA = state.flight.branches[0] ? state.flight.branches[0].id : null;
    state.compareB = state.flight.branches.length > 1 ? state.flight.branches[state.flight.branches.length - 1].id : null;
    const b = activeBranch();
    state.stepIndex = b && b.steps.length ? Math.min(b.forkPoint != null ? b.forkPoint : 0, b.steps.length - 1) : 0;
    await refreshComparison();
    renderFlightList();
    renderWorkspace();
  }

  async function refreshComparison() {
    if (!state.flight || state.flight.branches.length < 2) {
      state.comparison = null;
      return;
    }
    const a = state.compareA || state.flight.branches[0].id;
    const b = state.compareB || state.flight.branches[state.flight.branches.length - 1].id;
    state.comparison = await api(`/api/flights/${encodeURIComponent(state.flight.id)}/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`);
  }

  function renderFlightList() {
    const q = state.search.trim().toLowerCase();
    const filtered = state.flights.filter((f) => {
      if (!q) return true;
      return (f.title + ' ' + f.repo + ' ' + f.id + ' ' + (f.tags || []).join(' ')).toLowerCase().includes(q);
    });
    $('flight-list').innerHTML = filtered.map((f) => {
      const active = state.flight && state.flight.id === f.id ? 'active' : '';
      return `<button class="flight-item ${active}" data-id="${esc(f.id)}" type="button">
        <div class="fi-title">${esc(f.title)}</div>
        <div class="fi-meta">
          <span class="dot-outcome ${esc(f.primaryOutcome)}"></span>
          <span>${esc(f.repo || 'local')}</span>
          <span>·</span>
          <span>${f.branchCount} br</span>
          ${f.redacted ? '<span>· redacted</span>' : ''}
        </div>
      </button>`;
    }).join('') || '<div style="padding:12px;color:var(--muted);font-size:12px;">No matching flights.</div>';

    $('flight-list').querySelectorAll('.flight-item').forEach((btn) => {
      btn.addEventListener('click', () => selectFlight(btn.getAttribute('data-id')));
    });
  }

  function renderSparkline(branch) {
    const svg = $('sparkline');
    const steps = branch ? branch.steps : [];
    const hint = $('spark-fork-label');
    if (!steps.length) { svg.innerHTML = ''; hint.textContent = ''; return; }
    const w = 1000, h = 72, px = 18, pt = 18, pb = 8, pw = w - px * 2, ph = h - pt - pb;
    const maxTok = Math.max(100, ...steps.map((s) => (s.tokens && s.tokens.total) || 0));
    const maxLat = Math.max(100, ...steps.map((s) => s.latencyMs || 0));
    const xAt = (i) => steps.length === 1 ? w / 2 : px + (i / (steps.length - 1)) * pw;
    const barW = Math.max(6, Math.min(28, (pw / Math.max(1, steps.length)) * 0.55));
    const bars = steps.map((s, i) => {
      const val = (s.tokens && s.tokens.total) || 0;
      const bh = Math.max(2, (val / maxTok) * ph);
      return `<rect x="${(xAt(i) - barW / 2).toFixed(1)}" y="${(pt + ph - bh).toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${i === state.stepIndex ? '#f54e00' : 'rgba(245,78,0,0.28)'}"></rect>`;
    }).join('');
    const latPts = steps.map((s, i) => `${xAt(i).toFixed(1)},${(pt + ph - ((s.latencyMs || 0) / maxLat) * ph).toFixed(1)}`).join(' ');
    const tokPts = steps.map((s, i) => `${xAt(i).toFixed(1)},${(pt + ph - (((s.tokens && s.tokens.total) || 0) / maxTok) * ph).toFixed(1)}`).join(' ');
    let forkSvg = '';
    if (branch.forkPoint != null && branch.forkPoint > 0 && branch.forkPoint < steps.length) {
      const fx = xAt(branch.forkPoint);
      forkSvg = `<line x1="${fx.toFixed(1)}" y1="0" x2="${fx.toFixed(1)}" y2="${h}" stroke="#c0a8dd" stroke-width="1.5" stroke-dasharray="4 3"></line>`;
      hint.innerHTML = `<i class="dot" style="background:#c0a8dd"></i>Fork @ #${branch.forkPoint}`;
    } else {
      hint.textContent = '';
    }
    const cx = xAt(state.stepIndex);
    svg.innerHTML = `${bars}
      <polyline fill="none" stroke="#9fbbe0" stroke-width="2" points="${latPts}"></polyline>
      <polyline fill="none" stroke="#f54e00" stroke-width="1.6" points="${tokPts}"></polyline>
      ${forkSvg}
      <line x1="${cx.toFixed(1)}" y1="0" x2="${cx.toFixed(1)}" y2="${h}" stroke="#f54e00" stroke-width="2"></line>`;
  }

  function renderDiffBlock(patch) {
    return '<div class="diff-code">' + String(patch || '').split(/\r?\n/).map((line) => {
      let cls = 'ctx';
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) cls = 'meta';
      else if (line.startsWith('@@')) cls = 'hunk';
      else if (line.startsWith('+')) cls = 'add';
      else if (line.startsWith('-')) cls = 'del';
      return `<span class="dl ${cls}">${esc(line || ' ')}</span>`;
    }).join('') + '</div>';
  }

  function renderWorkspace() {
    const f = state.flight;
    if (!f) {
      $('topbar-title').textContent = 'No flight selected';
      $('inspector-body').innerHTML = '<div style="color:var(--muted)">Create or import a flight to begin.</div>';
      return;
    }

    const branch = activeBranch();
    const steps = branch ? branch.steps : [];
    const m = branch ? branch.metrics || {} : {};
    $('topbar-title').textContent = f.title;
    $('topbar-repo').textContent = `${f.repo} · ${f.model}`;

    const intBadge = $('badge-integrity');
    const valid = Boolean(state.integrity && state.integrity.valid);
    intBadge.textContent = valid ? 'SHA-256 Chain OK' : 'Chain Mismatch';
    intBadge.className = 'badge-btn ' + (valid ? 'ok' : 'err');

    const secBadge = $('badge-secrets');
    const secCount = (state.secretScan && state.secretScan.matches || []).reduce((acc, item) => acc + item.count, 0);
    if (secCount > 0) {
      secBadge.textContent = `${secCount} Unredacted Secret${secCount === 1 ? '' : 's'}`;
      secBadge.className = 'badge-btn warn';
    } else {
      secBadge.textContent = 'Secrets Clean';
      secBadge.className = 'badge-btn ok';
    }

    // Branch tabs
    $('branch-tabs').innerHTML = f.branches.map((b) => {
      const outcome = b.metrics ? b.metrics.outcome : '';
      return `<button class="branch-tab ${b.id === branch.id ? 'active' : ''}" data-branch="${esc(b.id)}" type="button">
        <span class="dot-outcome ${esc(outcome)}"></span>
        <span>${esc(b.name || b.id)}</span>
      </button>`;
    }).join('');
    $('branch-tabs').querySelectorAll('.branch-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        stopPlay();
        state.branchId = btn.getAttribute('data-branch');
        const nextB = activeBranch();
        if (state.stepIndex >= nextB.steps.length) state.stepIndex = Math.max(0, nextB.steps.length - 1);
        renderWorkspace();
      });
    });

    // KPIs
    const outcome = String(m.outcome || 'completed').toUpperCase();
    const outCls = m.outcome === 'pass' ? 'good' : (m.outcome === 'fail' || m.outcome === 'error' ? 'bad' : '');
    const cmp = state.comparison;
    const isCmpB = cmp && branch.id === cmp.branchB.id;
    $('kpi-row').innerHTML = [
      `<div class="kpi"><div class="k-lbl">Outcome</div><div class="k-val ${outCls}">${esc(outcome)}</div><div class="k-sub">${m.testsPassed || 0}/${m.testRuns || 0} tests pass</div></div>`,
      `<div class="kpi"><div class="k-lbl">Steps</div><div class="k-val">${fmtNum(m.stepCount)}</div><div class="k-sub">${branch.forkPoint != null ? 'fork @ #' + branch.forkPoint : 'root'}</div></div>`,
      `<div class="kpi"><div class="k-lbl">Tokens</div><div class="k-val">${fmtNum(m.totalTokens)}</div><div class="k-sub ${isCmpB && cmp.deltas.tokens < 0 ? 'good' : ''}">${isCmpB ? (cmp.deltas.tokenSavingsPct >= 0 ? 'saved ' + cmp.deltas.tokenSavingsPct + '%' : '+' + Math.abs(cmp.deltas.tokenSavingsPct) + '%') : 'in ' + fmtNum(m.inputTokens)}</div></div>`,
      `<div class="kpi"><div class="k-lbl">Latency</div><div class="k-val">${fmtMs(m.totalLatencyMs)}</div><div class="k-sub ${isCmpB && cmp.deltas.latencyMs < 0 ? 'good' : ''}">${isCmpB ? (cmp.deltas.latencySavingsPct >= 0 ? 'saved ' + cmp.deltas.latencySavingsPct + '%' : '+' + Math.abs(cmp.deltas.latencySavingsPct) + '%') : 'total elapsed'}</div></div>`,
      `<div class="kpi"><div class="k-lbl">Patch Delta</div><div class="k-val">+${fmtNum(m.additions)} / -${fmtNum(m.deletions)}</div><div class="k-sub">${(m.touchedFiles || []).length} file(s)</div></div>`,
      `<div class="kpi"><div class="k-lbl">Branches</div><div class="k-val">${f.branches.length}</div><div class="k-sub">${secCount > 0 ? secCount + ' raw secrets' : 'export-ready'}</div></div>`
    ].join('');

    // Scrubber & sparkline
    $('scrubber').max = Math.max(0, steps.length - 1);
    $('scrubber').value = Math.min(state.stepIndex, Math.max(0, steps.length - 1));
    $('scrub-label').textContent = `${steps.length ? state.stepIndex + 1 : 0} / ${steps.length}`;
    renderSparkline(branch);

    // Timeline
    $('timeline-meta').textContent = `${branch.label || branch.id} · ${steps.length} steps`;
    const tl = [];
    for (let i = 0; i < steps.length; i += 1) {
      const s = steps[i];
      if (branch.forkPoint != null && i === branch.forkPoint) {
        tl.push(`<div class="fork-line">Forked @ #${branch.forkPoint}</div>`);
      }
      tl.push(`<button class="step-row ${i === state.stepIndex ? 'active' : ''}" data-idx="${i}" type="button">
        <span class="step-num">#${i}</span>
        <span style="min-width:0">
          <span style="display:flex;gap:5px;align-items:center;flex-wrap:wrap">
            <span class="tl-pill tl-${esc(s.type)}">${esc(stepLabel(s.type))}</span>
            ${s.exitCode != null ? `<span class="exit-pill ${s.exitCode === 0 ? 'ok' : 'bad'}">exit ${s.exitCode}</span>` : ''}
          </span>
          <div class="step-title">${esc(s.title)}</div>
          <div class="step-meta"><span>${fmtNum(s.tokens && s.tokens.total)} tok</span><span>${fmtMs(s.latencyMs)}</span><span>${esc(String(s.contentHash || '').slice(0, 7))}</span></div>
        </span>
      </button>`);
    }
    $('timeline-list').innerHTML = tl.join('');
    $('timeline-list').querySelectorAll('.step-row').forEach((row) => {
      row.addEventListener('click', () => {
        stopPlay();
        state.stepIndex = Number(row.getAttribute('data-idx'));
        renderWorkspace();
      });
    });

    // Inspector
    const s = steps[state.stepIndex];
    if (!s) {
      $('inspector-body').innerHTML = '<div style="color:var(--muted)">No steps yet. Click "+ Step" to record one.</div>';
    } else {
      const sections = [
        `<div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="tl-pill tl-${esc(s.type)}">${esc(stepLabel(s.type))}</span>
            <span class="mono" style="font-size:11px;color:var(--muted)">Step #${s.index}</span>
            ${s.exitCode != null ? `<span class="exit-pill ${s.exitCode === 0 ? 'ok' : 'bad'}">exit ${s.exitCode}</span>` : ''}
            ${s.tool ? `<span class="hash-chip">tool: ${esc(s.tool)}</span>` : ''}
            ${s.model ? `<span class="hash-chip">model: ${esc(s.model)}</span>` : ''}
          </div>
          <h2 class="insp-title">${esc(s.title)}</h2>
        </div>`,
        `<div class="hash-strip">
          <span class="hash-chip">content: ${esc(String(s.contentHash || '').slice(0, 16))}</span>
          <span class="hash-chip">prev: ${esc(s.prevHash ? String(s.prevHash).slice(0, 12) : 'GENESIS')}</span>
          <span class="hash-chip">step: ${esc(String(s.stepHash || '').slice(0, 16))}</span>
          <span class="hash-chip">${fmtNum(s.tokens && s.tokens.total)} tok · ${fmtMs(s.latencyMs)}</span>
        </div>`
      ];
      if (s.content) sections.push(`<div class="box"><div class="box-head"><span>Content</span></div><pre>${esc(s.content)}</pre></div>`);
      if (s.args) sections.push(`<div class="box"><div class="box-head"><span>Arguments</span></div><pre>${esc(typeof s.args === 'string' ? s.args : JSON.stringify(s.args, null, 2))}</pre></div>`);
      if (s.patch) sections.push(`<div class="box"><div class="box-head"><span>Unified Patch</span><span>${esc((s.files || []).join(', '))}</span></div>${renderDiffBlock(s.patch)}</div>`);
      if (s.output) sections.push(`<div class="box"><div class="box-head"><span>Output</span><span>${s.exitCode != null ? 'exit ' + s.exitCode : ''}</span></div><pre>${esc(s.output)}</pre></div>`);
      $('inspector-body').innerHTML = sections.join('');
    }

    // View toggle
    const showDiff = state.view === 'diff' && Boolean(cmp);
    $('replay-panes').classList.toggle('hidden', showDiff);
    $('diff-panes').classList.toggle('hidden', !showDiff);
    $('tab-replay').classList.toggle('active', !showDiff);
    $('tab-diff').classList.toggle('active', showDiff);
    $('tab-diff').disabled = !cmp;

    if (cmp) renderDiffView(cmp);
  }

  function renderDiffView(cmp) {
    const verdictMap = {
      fork_fixed_failure: 'Fork fixed failing test outcome',
      fork_regressed: 'Fork regressed from passing baseline',
      fork_more_efficient: 'Fork used fewer tokens & lower latency',
      base_more_efficient: 'Baseline was more efficient',
      mixed_tradeoff: 'Mixed token / latency tradeoff'
    };
    $('diff-banner').innerHTML = `<div>
      <div style="font-size:10px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:var(--orange)">Diverged at Step #${cmp.divergenceIndex} · ${esc(cmp.branchA.label)} → ${esc(cmp.branchB.label)}</div>
      <div style="font-size:15px;font-weight:500;margin-top:2px">${esc(verdictMap[cmp.verdict] || cmp.verdict)}</div>
      ${cmp.branchB.forkNote ? `<div style="font-size:12px;color:var(--body);margin-top:2px">${esc(cmp.branchB.forkNote)}</div>` : ''}
    </div>`;

    const tGood = cmp.deltas.tokens <= 0 ? 'good' : 'bad';
    const lGood = cmp.deltas.latencyMs <= 0 ? 'good' : 'bad';
    const oGood = cmp.outcomeShift.improved ? 'good' : (cmp.outcomeShift.to === 'fail' ? 'bad' : '');
    $('diff-kpis').innerHTML = [
      `<div class="kpi"><div class="k-lbl">Outcome</div><div class="k-val ${oGood}">${esc(cmp.outcomeShift.from.toUpperCase() + ' → ' + cmp.outcomeShift.to.toUpperCase())}</div><div class="k-sub">${cmp.sharedPrefixSteps} shared prefix</div></div>`,
      `<div class="kpi"><div class="k-lbl">Token Delta</div><div class="k-val ${tGood}">${cmp.deltas.tokens <= 0 ? '' : '+'}${fmtNum(cmp.deltas.tokens)}</div><div class="k-sub ${tGood}">${cmp.deltas.tokenSavingsPct >= 0 ? 'saved ' + cmp.deltas.tokenSavingsPct + '%' : 'added ' + Math.abs(cmp.deltas.tokenSavingsPct) + '%'}</div></div>`,
      `<div class="kpi"><div class="k-lbl">Latency Delta</div><div class="k-val ${lGood}">${cmp.deltas.latencyMs <= 0 ? '' : '+'}${fmtMs(cmp.deltas.latencyMs)}</div><div class="k-sub ${lGood}">${cmp.deltas.latencySavingsPct >= 0 ? 'saved ' + cmp.deltas.latencySavingsPct + '%' : 'added ' + Math.abs(cmp.deltas.latencySavingsPct) + '%'}</div></div>`,
      `<div class="kpi"><div class="k-lbl">Cost Delta (est)</div><div class="k-val">$${cmp.deltas.costUsd.toFixed(4)}</div><div class="k-sub">Δ steps: ${cmp.deltas.steps <= 0 ? '' : '+'}${cmp.deltas.steps}</div></div>`
    ].join('');

    $('diff-th-a').textContent = cmp.branchA.name;
    $('diff-th-b').textContent = cmp.branchB.name;

    $('diff-tbody').innerHTML = cmp.alignedSteps.map((row) => {
      const a = row.a ? `<span class="tl-pill tl-${esc(row.a.type)}">${esc(stepLabel(row.a.type))}</span> <strong>${esc(row.a.title)}</strong><div class="mono" style="font-size:10px;color:var(--muted)">${fmtNum(row.a.tokens)} tok · ${fmtMs(row.a.latencyMs)}${row.a.exitCode != null ? ' · exit ' + row.a.exitCode : ''}</div>` : '<span style="color:var(--muted)">—</span>';
      const b = row.b ? `<span class="tl-pill tl-${esc(row.b.type)}">${esc(stepLabel(row.b.type))}</span> <strong>${esc(row.b.title)}</strong><div class="mono" style="font-size:10px;color:var(--muted)">${fmtNum(row.b.tokens)} tok · ${fmtMs(row.b.latencyMs)}${row.b.exitCode != null ? ' · exit ' + row.b.exitCode : ''}</div>` : '<span style="color:var(--muted)">—</span>';
      return `<tr class="r-${esc(row.status)}" data-idx="${row.index}"><td class="mono" style="color:var(--muted)">#${row.index}</td><td class="mono" style="font-size:10px;font-weight:600">${esc(row.status.toUpperCase())}</td><td>${a}</td><td>${b}</td></tr>`;
    }).join('');
    $('diff-tbody').querySelectorAll('tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const idx = Number(tr.getAttribute('data-idx'));
        state.view = 'replay';
        const br = activeBranch();
        state.stepIndex = Math.min(idx, Math.max(0, br.steps.length - 1));
        renderWorkspace();
      });
    });
  }

  function openModal(id) { $(id).classList.add('open'); }
  function closeModal(id) { $(id).classList.remove('open'); }

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close')));
  });
  document.querySelectorAll('.modal-bg').forEach((bg) => {
    bg.addEventListener('click', (e) => { if (e.target === bg) bg.classList.remove('open'); });
  });

  // Wire controls
  $('flight-search').addEventListener('input', (e) => { state.search = e.target.value; renderFlightList(); });
  $('btn-theme').addEventListener('click', () => {
    const root = document.documentElement;
    const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    root.setAttribute('data-theme', next);
    $('btn-theme').textContent = next === 'dark' ? 'Light' : 'Dark';
  });
  $('btn-seed-demos').addEventListener('click', async () => {
    await api('/api/demos/seed', { method: 'POST' });
    await loadFlights('auth-refresh-race-debug');
    toast('Demo flights restored');
  });
  $('btn-play').addEventListener('click', togglePlay);
  $('btn-restart').addEventListener('click', () => { stopPlay(); state.stepIndex = 0; renderWorkspace(); });
  $('btn-prev').addEventListener('click', () => { stopPlay(); state.stepIndex = Math.max(0, state.stepIndex - 1); renderWorkspace(); });
  $('btn-next').addEventListener('click', () => {
    stopPlay();
    const b = activeBranch();
    if (b) state.stepIndex = Math.min(Math.max(0, b.steps.length - 1), state.stepIndex + 1);
    renderWorkspace();
  });
  $('scrubber').addEventListener('input', (e) => { stopPlay(); state.stepIndex = Number(e.target.value); renderWorkspace(); });
  document.querySelectorAll('.speed-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.speed = Number(btn.getAttribute('data-speed'));
      document.querySelectorAll('.speed-pill').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
  $('sparkline').addEventListener('click', (e) => {
    const b = activeBranch();
    if (!b || !b.steps.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    stopPlay();
    state.stepIndex = Math.round(ratio * (b.steps.length - 1));
    renderWorkspace();
  });

  $('tab-replay').addEventListener('click', () => { state.view = 'replay'; renderWorkspace(); });
  $('tab-diff').addEventListener('click', () => { if (state.comparison) { state.view = 'diff'; renderWorkspace(); } });

  $('btn-open-new').addEventListener('click', () => openModal('modal-new'));
  $('btn-open-import').addEventListener('click', () => openModal('modal-import'));
  $('btn-open-step').addEventListener('click', () => { if (state.flight) openModal('modal-step'); });
  $('btn-open-fork').addEventListener('click', () => {
    if (!state.flight) return;
    $('fork-at-step').value = String(state.stepIndex);
    openModal('modal-fork');
  });
  $('btn-fork-current').addEventListener('click', () => {
    if (!state.flight) return;
    $('fork-at-step').value = String(state.stepIndex);
    openModal('modal-fork');
  });

  $('btn-copy-step').addEventListener('click', () => {
    const b = activeBranch();
    const step = b && b.steps[state.stepIndex];
    if (!step || !navigator.clipboard) return;
    navigator.clipboard.writeText(JSON.stringify(step, null, 2)).then(() => toast('Step JSON copied'));
  });

  $('btn-export-html').addEventListener('click', () => {
    if (!state.flight) return;
    const theme = document.documentElement.getAttribute('data-theme') || 'dark';
    window.open(`/api/flights/${encodeURIComponent(state.flight.id)}/export?theme=${theme}&download=1`, '_blank');
    toast('Exporting redacted .agentcast.html');
  });

  $('badge-secrets').addEventListener('click', () => {
    if (!state.flight) return;
    const matches = (state.secretScan && state.secretScan.matches) || [];
    const body = $('secrets-modal-body');
    if (!matches.length) {
      body.innerHTML = `<div style="color:var(--pass-ink)">No unredacted secrets detected in flight "${esc(state.flight.id)}".</div>
        <div style="font-size:12px;color:var(--muted)">Exported .agentcast.html files always re-run the full secret redactor automatically.</div>`;
    } else {
      body.innerHTML = `<div style="font-size:12.5px;color:var(--body)">Detected raw secret patterns in the local store. Exporting .agentcast.html scrubs these automatically, or you can scrub the stored flight permanently right now:</div>
        ${matches.map((m) => `<div class="rule-line"><span>${esc(m.label)} (${esc(m.ruleId)})</span><span>${m.count}x</span></div>`).join('')}
        <div class="modal-actions"><button class="btn primary" id="btn-redact-now" type="button">Redact Stored Flight Now</button></div>`;
      $('btn-redact-now').addEventListener('click', async () => {
        const res = await api(`/api/flights/${encodeURIComponent(state.flight.id)}/redact`, { method: 'POST' });
        closeModal('modal-secrets');
        await selectFlight(state.flight.id, state.branchId);
        toast(`Scrubbed ${res.report.totalRedactions} secret(s)`);
      });
    }
    openModal('modal-secrets');
  });

  $('form-new-flight').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const steps = fd.get('prompt') ? [{ type: 'prompt', title: 'Initial task prompt', content: String(fd.get('prompt')), tokens: { input: 240, output: 0 }, latencyMs: 30 }] : [];
    const data = await api('/api/flights', {
      method: 'POST',
      body: JSON.stringify({
        title: String(fd.get('title')),
        repo: String(fd.get('repo')),
        agent: String(fd.get('agent')),
        model: String(fd.get('model')),
        tags: String(fd.get('tags') || '').split(',').map((t) => t.trim()).filter(Boolean),
        steps
      })
    });
    e.target.reset();
    closeModal('modal-new');
    await loadFlights(data.flight.id);
    toast('Flight created');
  });

  $('form-add-step').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.flight) return;
    const fd = new FormData(e.target);
    const exitRaw = String(fd.get('exitCode') || '').trim();
    const data = await api(`/api/flights/${encodeURIComponent(state.flight.id)}/steps`, {
      method: 'POST',
      body: JSON.stringify({
        branchId: state.branchId,
        type: String(fd.get('type')),
        title: String(fd.get('title')),
        content: String(fd.get('content') || ''),
        patch: String(fd.get('patch') || '') || null,
        output: String(fd.get('output') || '') || null,
        exitCode: exitRaw === '' ? null : Number(exitRaw),
        tokens: { input: Number(fd.get('tokensIn') || 0), output: Number(fd.get('tokensOut') || 0) },
        latencyMs: Number(fd.get('latencyMs') || 0)
      })
    });
    e.target.reset();
    closeModal('modal-step');
    await selectFlight(state.flight.id, state.branchId);
    state.stepIndex = data.step.index;
    renderWorkspace();
    toast(`Recorded step #${data.step.index}`);
  });

  $('form-fork').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.flight) return;
    const fd = new FormData(e.target);
    const exitRaw = String(fd.get('injectExit') || '').trim();
    const data = await api(`/api/flights/${encodeURIComponent(state.flight.id)}/fork`, {
      method: 'POST',
      body: JSON.stringify({
        sourceBranchId: state.branchId,
        atStep: Number(fd.get('atStep')),
        name: String(fd.get('name')),
        model: String(fd.get('model')),
        note: String(fd.get('note') || ''),
        inject: {
          type: String(fd.get('injectType')),
          title: String(fd.get('injectTitle')),
          content: String(fd.get('injectContent') || ''),
          exitCode: exitRaw === '' ? null : Number(exitRaw),
          tokens: { input: 680, output: 190 },
          latencyMs: 740
        }
      })
    });
    e.target.reset();
    closeModal('modal-fork');
    await selectFlight(state.flight.id, data.branch.id);
    toast(`Forked branch ${data.branch.name}`);
  });

  $('form-import').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const data = await api('/api/import', {
      method: 'POST',
      body: JSON.stringify({
        title: String(fd.get('title') || ''),
        format: String(fd.get('format') || 'auto'),
        raw: String(fd.get('raw') || '')
      })
    });
    e.target.reset();
    closeModal('modal-import');
    await loadFlights(data.flight.id);
    toast(`Imported ${data.importedSteps} steps (${data.format})`);
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowRight') {
      stopPlay();
      const b = activeBranch();
      if (b) state.stepIndex = Math.min(Math.max(0, b.steps.length - 1), state.stepIndex + 1);
      renderWorkspace();
    } else if (e.key === 'ArrowLeft') {
      stopPlay();
      state.stepIndex = Math.max(0, state.stepIndex - 1);
      renderWorkspace();
    } else if (e.key === 'd' || e.key === 'D') {
      if (state.comparison) { state.view = state.view === 'diff' ? 'replay' : 'diff'; renderWorkspace(); }
    } else if (e.key === 't' || e.key === 'T') {
      $('btn-theme').click();
    } else if (e.key === 'Escape') {
      document.querySelectorAll('.modal-bg.open').forEach((m) => m.classList.remove('open'));
    }
  });

  loadFlights().catch((err) => toast('Error loading flights: ' + err.message));
})();
