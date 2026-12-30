/**
 * Zero-CDN standalone .agentcast.html interactive replay player generator.
 * Visual tokens follow Cursor DESIGN.md:
 * - Default mode: Cursor Dark Editor (obsidian warm surfaces, #f54e00 Cursor Orange)
 * - Light toggle: Cursor Warm Editorial (#f7f7f4 cream canvas, #26251e ink, #e6e5e0 hairlines)
 * - Signature pastel AI-timeline pills: peach, mint, blue, lavender, gold
 */

function escapeHtmlAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderPlayerHtml({ title, payloadJson, defaultTheme = 'dark' }) {
  const safeTitle = escapeHtmlAttr(title || 'agent-blackbox replay');
  const theme = defaultTheme === 'light' ? 'light' : 'dark';

  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${safeTitle} — agent-blackbox replay</title>
<style>
  :root {
    --orange: #f54e00;
    --orange-active: #d04200;
    --orange-soft: rgba(245, 78, 0, 0.14);
    --tl-thinking: #dfa88f;
    --tl-grep: #9fc9a2;
    --tl-read: #9fbbe0;
    --tl-edit: #c0a8dd;
    --tl-done: #c08532;
    --success: #1f8a65;
    --error: #cf2d56;
    --font-sans: "Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
    --font-mono: "JetBrains Mono", "Cascadia Code", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --radius-xs: 4px;
    --radius-sm: 6px;
    --radius-md: 8px;
    --radius-lg: 12px;
    --pill: 9999px;
  }

  html[data-theme="dark"] {
    --canvas: #11110f;
    --canvas-soft: #161614;
    --card: #1b1b18;
    --card-hover: #22221e;
    --surface-strong: #272722;
    --ink: #f2f1ec;
    --body: #b8b5ab;
    --muted: #868277;
    --hairline: #2a2a25;
    --hairline-strong: #3a3933;
    --diff-add-bg: rgba(31, 138, 101, 0.16);
    --diff-add-ink: #6ee7b7;
    --diff-del-bg: rgba(207, 45, 86, 0.16);
    --diff-del-ink: #fda4af;
    --diff-hunk-bg: rgba(159, 187, 224, 0.10);
    --diff-hunk-ink: #9fbbe0;
    --pass-bg: rgba(31, 138, 101, 0.18);
    --pass-ink: #4ade80;
    --fail-bg: rgba(207, 45, 86, 0.18);
    --fail-ink: #fb7185;
    --warn-bg: rgba(192, 133, 50, 0.20);
    --warn-ink: #e8b566;
    --chart-grid: #242420;
    --code-bg: #131311;
    --badge-ink: #1e1d18;
  }

  html[data-theme="light"] {
    --canvas: #f7f7f4;
    --canvas-soft: #fafaf7;
    --card: #ffffff;
    --card-hover: #f2f1ec;
    --surface-strong: #e6e5e0;
    --ink: #26251e;
    --body: #5a5852;
    --muted: #807d72;
    --hairline: #e6e5e0;
    --hairline-strong: #cfcdc4;
    --diff-add-bg: rgba(31, 138, 101, 0.11);
    --diff-add-ink: #166549;
    --diff-del-bg: rgba(207, 45, 86, 0.10);
    --diff-del-ink: #a31c3f;
    --diff-hunk-bg: rgba(159, 187, 224, 0.24);
    --diff-hunk-ink: #2b4e7a;
    --pass-bg: rgba(31, 138, 101, 0.14);
    --pass-ink: #156d4e;
    --fail-bg: rgba(207, 45, 86, 0.13);
    --fail-ink: #a31c3f;
    --warn-bg: rgba(192, 133, 50, 0.16);
    --warn-ink: #8a5912;
    --chart-grid: #efeee8;
    --code-bg: #fafaf7;
    --badge-ink: #26251e;
  }

  * { box-sizing: border-box; }

  html, body {
    margin: 0;
    padding: 0;
    background: var(--canvas);
    color: var(--ink);
    font-family: var(--font-sans);
    font-size: 14px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }

  .app-shell {
    max-width: 1440px;
    margin: 0 auto;
    padding: 16px 20px 32px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  /* Header */
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 12px 16px;
    background: var(--card);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-lg);
    flex-wrap: wrap;
  }

  .brand-group {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    flex: 1;
  }

  .brand-mark {
    width: 30px;
    height: 30px;
    border-radius: var(--radius-md);
    background: var(--orange);
    color: #fff;
    display: grid;
    place-items: center;
    flex-shrink: 0;
  }

  .title-wrap { min-width: 0; }

  .flight-title {
    margin: 0;
    font-size: 18px;
    font-weight: 500;
    letter-spacing: -0.02em;
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .meta-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 2px;
    color: var(--muted);
    font-size: 12px;
    font-family: var(--font-mono);
    flex-wrap: wrap;
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .chip-btn, .badge-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 11px;
    border-radius: var(--radius-md);
    border: 1px solid var(--hairline-strong);
    background: var(--canvas-soft);
    color: var(--ink);
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: border-color 120ms ease, background 120ms ease;
  }

  .chip-btn:hover, .badge-btn:hover { background: var(--card-hover); }

  .chip-btn.active {
    background: var(--orange);
    border-color: var(--orange);
    color: #fff;
  }

  .badge-btn.verified {
    border-color: rgba(31, 138, 101, 0.45);
    color: var(--pass-ink);
    background: var(--pass-bg);
  }

  .badge-btn.warn {
    border-color: rgba(207, 45, 86, 0.45);
    color: var(--fail-ink);
    background: var(--fail-bg);
  }

  .badge-btn.redacted {
    border-color: rgba(245, 78, 0, 0.35);
    color: var(--orange);
    background: var(--orange-soft);
  }

  /* KPI Strip */
  .kpi-strip {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 10px;
  }

  .kpi-card {
    background: var(--card);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-lg);
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }

  .kpi-label {
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .kpi-value {
    font-family: var(--font-mono);
    font-size: 18px;
    font-weight: 500;
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .kpi-sub {
    font-size: 11px;
    font-family: var(--font-mono);
    color: var(--muted);
  }

  .kpi-sub.good { color: var(--pass-ink); }
  .kpi-sub.bad { color: var(--fail-ink); }

  /* Controls + Sparkline */
  .control-deck {
    background: var(--card);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-lg);
    padding: 12px 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .deck-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .branch-tabs {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .branch-tab {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 30px;
    padding: 0 11px;
    border-radius: var(--pill);
    border: 1px solid var(--hairline-strong);
    background: var(--canvas-soft);
    color: var(--body);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }

  .branch-tab.active {
    background: var(--surface-strong);
    border-color: var(--orange);
    color: var(--ink);
  }

  .outcome-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--muted);
  }
  .outcome-dot.pass { background: var(--pass-ink); }
  .outcome-dot.fail, .outcome-dot.error { background: var(--fail-ink); }

  .transport {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .icon-btn {
    width: 30px;
    height: 30px;
    border-radius: var(--radius-md);
    border: 1px solid var(--hairline-strong);
    background: var(--canvas-soft);
    color: var(--ink);
    display: grid;
    place-items: center;
    cursor: pointer;
    font-family: var(--font-mono);
    font-size: 12px;
  }

  .icon-btn:hover { background: var(--card-hover); }

  .icon-btn.primary {
    background: var(--orange);
    border-color: var(--orange);
    color: #fff;
    width: auto;
    padding: 0 12px;
    gap: 6px;
    display: inline-flex;
    align-items: center;
    font-family: var(--font-sans);
    font-weight: 500;
  }

  .speed-group {
    display: inline-flex;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--radius-md);
    overflow: hidden;
  }

  .speed-btn {
    border: 0;
    border-right: 1px solid var(--hairline);
    background: var(--canvas-soft);
    color: var(--muted);
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 0 8px;
    height: 28px;
    cursor: pointer;
  }

  .speed-btn:last-child { border-right: 0; }
  .speed-btn.active { background: var(--surface-strong); color: var(--ink); font-weight: 600; }

  .scrubber-row {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .scrub-counter {
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--body);
    min-width: 92px;
    text-align: right;
  }

  input[type="range"].scrubber {
    flex: 1;
    appearance: none;
    height: 6px;
    border-radius: var(--pill);
    background: var(--surface-strong);
    outline: none;
    cursor: pointer;
  }

  input[type="range"].scrubber::-webkit-slider-thumb {
    appearance: none;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--orange);
    border: 2px solid var(--card);
    cursor: pointer;
  }

  .sparkline-wrap {
    width: 100%;
    height: 78px;
    background: var(--canvas-soft);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-md);
    overflow: hidden;
    position: relative;
  }

  .sparkline-wrap svg {
    width: 100%;
    height: 100%;
    display: block;
    cursor: pointer;
  }

  .spark-legend {
    position: absolute;
    top: 6px;
    left: 10px;
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 10px;
    font-family: var(--font-mono);
    color: var(--muted);
    pointer-events: none;
  }

  .legend-dot {
    display: inline-block;
    width: 8px;
    height: 3px;
    border-radius: 2px;
    margin-right: 4px;
    vertical-align: middle;
  }

  /* Main Split IDE Grid */
  .ide-grid {
    display: grid;
    grid-template-columns: 380px minmax(0, 1fr);
    gap: 14px;
    min-height: 520px;
  }

  .ide-pane {
    background: var(--card);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-lg);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .pane-header {
    padding: 10px 14px;
    border-bottom: 1px solid var(--hairline);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: var(--canvas-soft);
  }

  .pane-title {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .timeline-list {
    position: relative;
    overflow-y: auto;
    max-height: 560px;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .fork-divider {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 6px 4px;
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--orange);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .fork-divider::before, .fork-divider::after {
    content: "";
    flex: 1;
    height: 1px;
    background: rgba(245, 78, 0, 0.35);
  }

  .step-row {
    width: 100%;
    text-align: left;
    flex-shrink: 0;
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--ink);
    padding: 9px 10px;
    cursor: pointer;
    display: grid;
    grid-template-columns: 26px minmax(0, 1fr);
    gap: 8px;
    align-items: start;
  }

  .step-row:hover { background: var(--card-hover); }
  .step-row.active {
    background: var(--surface-strong);
    border-color: var(--orange);
  }

  .step-idx {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--muted);
    padding-top: 2px;
  }

  .step-main { min-width: 0; }

  .step-top-line {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 3px;
    flex-wrap: wrap;
  }

  .step-title {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .step-stats {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 3px;
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--muted);
  }

  /* Cursor signature pastel timeline pills */
  .tl-pill {
    display: inline-flex;
    align-items: center;
    height: 18px;
    padding: 0 7px;
    border-radius: var(--pill);
    font-family: var(--font-sans);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--badge-ink);
    white-space: nowrap;
  }
  .tl-prompt { background: var(--tl-done); color: #fff; }
  .tl-thought { background: var(--tl-thinking); }
  .tl-decision { background: var(--tl-thinking); }
  .tl-tool_call { background: var(--tl-grep); }
  .tl-tool_result { background: var(--tl-read); }
  .tl-file_patch { background: var(--tl-edit); }
  .tl-test_run { background: var(--tl-done); color: #fff; }
  .tl-error { background: var(--error); color: #fff; }

  .exit-badge {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 600;
    padding: 1px 6px;
    border-radius: var(--pill);
  }
  .exit-badge.ok { background: var(--pass-bg); color: var(--pass-ink); }
  .exit-badge.bad { background: var(--fail-bg); color: var(--fail-ink); }

  /* Inspector */
  .inspector-body {
    padding: 16px;
    overflow-y: auto;
    max-height: 560px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .inspector-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .inspector-title {
    margin: 4px 0 0;
    font-size: 18px;
    font-weight: 500;
    letter-spacing: -0.015em;
  }

  .hash-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    font-family: var(--font-mono);
    font-size: 11px;
  }

  .hash-pill {
    background: var(--canvas-soft);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-xs);
    padding: 3px 8px;
    color: var(--body);
  }

  .section-box {
    border: 1px solid var(--hairline);
    border-radius: var(--radius-md);
    background: var(--code-bg);
    overflow: hidden;
    flex-shrink: 0;
  }

  .section-label {
    padding: 7px 12px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
    background: var(--canvas-soft);
    border-bottom: 1px solid var(--hairline);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  pre.code-block {
    margin: 0;
    padding: 12px;
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.55;
    color: var(--ink);
    white-space: pre-wrap;
    word-break: break-word;
    overflow-x: auto;
  }

  .diff-lines {
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.55;
    overflow-x: auto;
  }

  .diff-line {
    padding: 0 12px;
    white-space: pre;
    display: block;
  }
  .diff-line.add { background: var(--diff-add-bg); color: var(--diff-add-ink); }
  .diff-line.del { background: var(--diff-del-bg); color: var(--diff-del-ink); }
  .diff-line.hunk { background: var(--diff-hunk-bg); color: var(--diff-hunk-ink); }
  .diff-line.meta { color: var(--muted); }
  .diff-line.ctx { color: var(--body); }

  /* Branch Comparison & Waterfall Views */
  .diff-view, .waterfall-view {
    display: none;
    flex-direction: column;
    gap: 14px;
  }
  .diff-view.visible, .waterfall-view.visible { display: flex; }
  .replay-view.hidden { display: none; }

  .wf-card {
    background: var(--card);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-lg);
    overflow: hidden;
  }
  .wf-body {
    padding: 14px 16px;
    overflow-x: auto;
  }
  .wf-svg {
    width: 100%;
    min-width: 720px;
    display: block;
  }
  .wf-row-hit { cursor: pointer; }
  .wf-row-hit:hover rect.wf-bg { fill: var(--card-hover); }
  .tool-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 12px 16px;
  }
  .tool-chip {
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 4px 10px;
    border-radius: var(--pill);
    background: var(--canvas-soft);
    border: 1px solid var(--hairline);
    color: var(--ink);
  }
  .sbs-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    border-top: 1px solid var(--hairline);
  }
  .sbs-col {
    min-width: 0;
    overflow-x: auto;
  }
  .sbs-col:first-child { border-right: 1px solid var(--hairline); }
  .sbs-col-head {
    padding: 8px 12px;
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
    background: var(--canvas-soft);
    border-bottom: 1px solid var(--hairline);
  }
  .sbs-line {
    font-family: var(--font-mono);
    font-size: 11.5px;
    line-height: 1.5;
    padding: 0 10px;
    white-space: pre;
    min-height: 18px;
  }
  .sbs-line.add { background: var(--diff-add-bg); color: var(--diff-add-ink); }
  .sbs-line.del { background: var(--diff-del-bg); color: var(--diff-del-ink); }
  .sbs-line.hunk { background: var(--diff-hunk-bg); color: var(--diff-hunk-ink); }
  .sbs-line.empty { background: var(--canvas-soft); color: transparent; }
  .sbs-line.ctx { color: var(--body); }
  @media (max-width: 900px) {
    .sbs-grid { grid-template-columns: 1fr; }
    .sbs-col:first-child { border-right: 0; border-bottom: 1px solid var(--hairline); }
  }

  .compare-summary {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
  }

  .compare-banner {
    background: var(--card);
    border: 1px solid var(--hairline);
    border-left: 3px solid var(--orange);
    border-radius: var(--radius-lg);
    padding: 14px 16px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }

  .compare-table-wrap {
    background: var(--card);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-lg);
    overflow: hidden;
  }

  table.compare-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }

  table.compare-table th {
    text-align: left;
    padding: 10px 12px;
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
    background: var(--canvas-soft);
    border-bottom: 1px solid var(--hairline);
  }

  table.compare-table td {
    padding: 9px 12px;
    border-bottom: 1px solid var(--hairline);
    vertical-align: top;
  }

  table.compare-table tr:last-child td { border-bottom: 0; }
  table.compare-table tr.row-diverged { background: rgba(245, 78, 0, 0.06); }
  table.compare-table tr.row-only_b { background: rgba(31, 138, 101, 0.06); }
  table.compare-table tr.row-only_a { background: rgba(207, 45, 86, 0.05); }
  table.compare-table tr { cursor: pointer; }
  table.compare-table tr:hover { background: var(--card-hover); }

  /* Modal */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.6);
    display: none;
    align-items: center;
    justify-content: center;
    padding: 20px;
    z-index: 100;
  }
  .modal-backdrop.open { display: flex; }

  .modal {
    width: 100%;
    max-width: 560px;
    background: var(--card);
    border: 1px solid var(--hairline-strong);
    border-radius: var(--radius-lg);
    overflow: hidden;
  }

  .modal-body {
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-height: 70vh;
    overflow-y: auto;
  }

  .rule-row {
    display: flex;
    justify-content: space-between;
    padding: 7px 10px;
    background: var(--canvas-soft);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-sm);
    font-family: var(--font-mono);
    font-size: 12px;
  }

  .footer-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    color: var(--muted);
    font-size: 11px;
    font-family: var(--font-mono);
    padding: 4px 2px;
    flex-wrap: wrap;
    gap: 8px;
  }

  @media (max-width: 1024px) {
    .kpi-strip { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .ide-grid { grid-template-columns: 1fr; }
    .compare-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @media (max-width: 640px) {
    .kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
</style>
</head>
<body>
<div class="app-shell">
  <header class="topbar">
    <div class="brand-group">
      <div class="brand-mark" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
          <circle cx="12" cy="12" r="9"></circle>
          <path d="M12 7v5l3 2"></path>
        </svg>
      </div>
      <div class="title-wrap">
        <h1 class="flight-title" id="flight-title">Loading flight...</h1>
        <div class="meta-row" id="flight-meta"></div>
      </div>
    </div>
    <div class="header-actions">
      <button class="badge-btn verified" id="integrity-badge" type="button" title="SHA-256 chain integrity">Chain Verified</button>
      <button class="badge-btn redacted" id="redaction-badge" type="button" title="View secret redaction report">Redacted</button>
      <button class="chip-btn active" id="view-replay-btn" type="button">Replay</button>
      <button class="chip-btn" id="view-waterfall-btn" type="button">Waterfall</button>
      <button class="chip-btn" id="view-diff-btn" type="button">Branch Diff</button>
      <button class="chip-btn" id="theme-toggle-btn" type="button" title="Toggle Dark / Light theme (T)">Theme</button>
    </div>
  </header>

  <section class="kpi-strip" id="kpi-strip"></section>

  <section class="control-deck">
    <div class="deck-top">
      <div class="branch-tabs" id="branch-tabs"></div>
      <div class="transport">
        <button class="icon-btn" id="btn-restart" type="button" title="Jump to start">|&lt;</button>
        <button class="icon-btn" id="btn-prev" type="button" title="Previous step (Left Arrow)">&lt;</button>
        <button class="icon-btn primary" id="btn-play" type="button" title="Play / Pause (Space)">Play</button>
        <button class="icon-btn" id="btn-next" type="button" title="Next step (Right Arrow)">&gt;</button>
        <div class="speed-group" id="speed-group">
          <button class="speed-btn active" data-speed="1" type="button">1x</button>
          <button class="speed-btn" data-speed="2" type="button">2x</button>
          <button class="speed-btn" data-speed="4" type="button">4x</button>
        </div>
      </div>
    </div>

    <div class="scrubber-row">
      <input class="scrubber" id="timeline-scrubber" type="range" min="0" max="0" value="0" aria-label="Scrub recorded steps" />
      <span class="scrub-counter" id="scrub-counter">Step 0 / 0</span>
    </div>

    <div class="sparkline-wrap" id="sparkline-wrap">
      <div class="spark-legend">
        <span><i class="legend-dot" style="background:#f54e00"></i>Tokens / step</span>
        <span><i class="legend-dot" style="background:#9fbbe0"></i>Latency (ms)</span>
        <span id="spark-fork-hint"></span>
      </div>
      <svg id="sparkline-svg" viewBox="0 0 1000 78" preserveAspectRatio="none" role="img" aria-label="Token and latency sparkline"></svg>
    </div>
  </section>

  <main class="replay-view ide-grid" id="replay-view">
    <aside class="ide-pane">
      <div class="pane-header">
        <span class="pane-title">Step Timeline</span>
        <span class="pane-title" id="timeline-branch-label"></span>
      </div>
      <div class="timeline-list" id="timeline-list"></div>
    </aside>

    <section class="ide-pane">
      <div class="pane-header">
        <span class="pane-title">Step Inspector</span>
        <button class="chip-btn" id="copy-step-btn" type="button" style="height:24px;padding:0 9px;font-size:11px;">Copy Step JSON</button>
      </div>
      <div class="inspector-body" id="inspector-body"></div>
    </section>
  </main>

  <section class="waterfall-view" id="waterfall-view">
    <div class="compare-summary" id="stats-strip"></div>
    <div class="wf-card">
      <div class="pane-header">
        <span class="pane-title">SVG Latency Waterfall &amp; Flamegraph</span>
        <span class="pane-title" id="wf-branch-meta"></span>
      </div>
      <div class="wf-body">
        <svg class="wf-svg" id="waterfall-svg" role="img" aria-label="Step latency waterfall chart"></svg>
      </div>
    </div>
    <div class="wf-card">
      <div class="pane-header">
        <span class="pane-title">Tool Call Frequency</span>
        <span class="pane-title" id="wf-tool-total"></span>
      </div>
      <div class="tool-chips" id="wf-tool-chips"></div>
    </div>
  </section>

  <section class="diff-view" id="diff-view">
    <div class="compare-banner" id="compare-banner"></div>
    <div class="compare-summary" id="compare-summary"></div>
    <div class="wf-card" id="patch-sbs-card">
      <div class="pane-header">
        <span class="pane-title">Side-by-Side Unified Patch Diff</span>
        <span class="pane-title" id="patch-sbs-meta"></span>
      </div>
      <div class="sbs-grid" id="patch-sbs-grid"></div>
    </div>
    <div class="compare-table-wrap">
      <table class="compare-table">
        <thead>
          <tr>
            <th style="width:52px">#</th>
            <th style="width:94px">Status</th>
            <th id="th-branch-a">Branch A</th>
            <th id="th-branch-b">Branch B</th>
          </tr>
        </thead>
        <tbody id="compare-tbody"></tbody>
      </table>
    </div>
  </section>

  <footer class="footer-bar">
    <span>agent-blackbox v2.0 · zero-CDN offline .agentcast.html replay</span>
    <span>Keys: Space play · Left/Right step · 1/2/4 speed · W waterfall · D diff · T theme · R redactions</span>
  </footer>
</div>

<div class="modal-backdrop" id="redaction-modal" role="dialog" aria-modal="true" aria-labelledby="redaction-modal-title">
  <div class="modal">
    <div class="pane-header">
      <span class="pane-title" id="redaction-modal-title">Secret Redaction Audit</span>
      <button class="chip-btn" id="close-redaction-modal" type="button" style="height:24px;">Close</button>
    </div>
    <div class="modal-body" id="redaction-modal-body"></div>
  </div>
</div>

<script id="agentcast-data" type="application/json">${payloadJson}</script>
<script>
(function () {
  const rawEl = document.getElementById('agentcast-data');
  const bundle = JSON.parse(rawEl.textContent || '{}');
  const flight = bundle.flight || { branches: [] };
  const integrity = bundle.integrity || { valid: true };
  const redactionReport = bundle.redactionReport || { totalRedactions: 0, countsByRule: {} };
  const comparison = bundle.comparison || null;
  const flightStats = bundle.flight_stats || null;
  const waterfallByBranch = bundle.waterfallByBranch || {};

  const state = {
    branchId: flight.activeBranchId || (flight.branches[0] && flight.branches[0].id),
    stepIndex: 0,
    playing: false,
    speed: 1,
    view: 'replay',
    timer: null
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtNum(n) {
    return Number(n || 0).toLocaleString('en-US');
  }

  function fmtMs(ms) {
    const val = Number(ms || 0);
    return val >= 1000 ? (val / 1000).toFixed(2) + 's' : Math.round(val) + 'ms';
  }

  function activeBranch() {
    return flight.branches.find((b) => b.id === state.branchId) || flight.branches[0];
  }

  function stepLabel(type) {
    const map = {
      prompt: 'PROMPT',
      thought: 'THINK',
      decision: 'DECISION',
      tool_call: 'CALL',
      tool_result: 'RESULT',
      file_patch: 'PATCH',
      test_run: 'TEST',
      error: 'ERROR'
    };
    return map[type] || String(type || 'STEP').toUpperCase();
  }

  function stopPlayback() {
    state.playing = false;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    document.getElementById('btn-play').textContent = 'Play';
  }

  function scheduleNextTick() {
    if (!state.playing) return;
    const branch = activeBranch();
    const steps = branch.steps || [];
    if (state.stepIndex >= steps.length - 1) {
      stopPlayback();
      return;
    }
    const nextStep = steps[state.stepIndex + 1];
    const baseDelay = Math.min(2200, Math.max(480, (nextStep.latencyMs || 800) * 0.9));
    state.timer = setTimeout(() => {
      state.stepIndex += 1;
      renderAll();
      scheduleNextTick();
    }, Math.max(160, baseDelay / state.speed));
  }

  function togglePlay() {
    if (state.playing) {
      stopPlayback();
      return;
    }
    const branch = activeBranch();
    if (state.stepIndex >= (branch.steps || []).length - 1) {
      state.stepIndex = 0;
    }
    state.playing = true;
    document.getElementById('btn-play').textContent = 'Pause';
    renderAll();
    scheduleNextTick();
  }

  function renderHeader() {
    document.getElementById('flight-title').textContent = flight.title || 'Untitled Flight';
    document.getElementById('flight-meta').innerHTML = [
      '<span>' + esc(flight.repo || 'local') + '</span>',
      '<span>·</span>',
      '<span>' + esc(flight.agent || 'agent') + '</span>',
      '<span>·</span>',
      '<span>' + esc(flight.model || 'model') + '</span>',
      '<span>·</span>',
      '<span>' + esc((flight.branches || []).length) + ' branch' + ((flight.branches || []).length === 1 ? '' : 'es') + '</span>'
    ].join('');

    const intBadge = document.getElementById('integrity-badge');
    intBadge.textContent = integrity.valid ? 'SHA-256 Chain OK' : 'Chain Mismatch';
    intBadge.className = 'badge-btn ' + (integrity.valid ? 'verified' : 'warn');

    const redBadge = document.getElementById('redaction-badge');
    const totalRed = redactionReport.totalRedactions || 0;
    redBadge.textContent = totalRed > 0 ? totalRed + ' Secrets Scrubbed' : '0 Secrets Found';

    const diffBtn = document.getElementById('view-diff-btn');
    diffBtn.style.display = comparison ? 'inline-flex' : 'none';
    diffBtn.classList.toggle('active', state.view === 'diff');
    document.getElementById('view-waterfall-btn').classList.toggle('active', state.view === 'waterfall');
    document.getElementById('view-replay-btn').classList.toggle('active', state.view === 'replay');
  }

  function renderKpis() {
    const branch = activeBranch();
    const m = branch.metrics || {};
    const outcome = String(m.outcome || 'completed').toUpperCase();
    const outcomeCls = m.outcome === 'pass' ? 'good' : (m.outcome === 'fail' || m.outcome === 'error' ? 'bad' : '');
    const tokDelta = comparison && branch.id === comparison.branchB.id
      ? (comparison.deltas.tokenSavingsPct > 0
          ? '-' + comparison.deltas.tokenSavingsPct + '% vs ' + comparison.branchA.label
          : '+' + Math.abs(comparison.deltas.tokenSavingsPct) + '% vs ' + comparison.branchA.label)
      : 'in ' + fmtNum(m.inputTokens) + ' / out ' + fmtNum(m.outputTokens);
    const latDelta = comparison && branch.id === comparison.branchB.id
      ? (comparison.deltas.latencySavingsPct > 0
          ? '-' + comparison.deltas.latencySavingsPct + '% vs ' + comparison.branchA.label
          : '+' + Math.abs(comparison.deltas.latencySavingsPct) + '% vs ' + comparison.branchA.label)
      : 'cumulative';

    document.getElementById('kpi-strip').innerHTML = [
      '<div class="kpi-card"><span class="kpi-label">Outcome</span><span class="kpi-value ' + outcomeCls + '">' + esc(outcome) + '</span><span class="kpi-sub">' + esc((m.testsPassed || 0) + '/' + (m.testRuns || 0) + ' test runs passed') + '</span></div>',
      '<div class="kpi-card"><span class="kpi-label">Steps</span><span class="kpi-value">' + fmtNum(m.stepCount) + '</span><span class="kpi-sub">' + (branch.forkPoint != null ? 'forked @ #' + branch.forkPoint : 'root branch') + '</span></div>',
      '<div class="kpi-card"><span class="kpi-label">Tokens</span><span class="kpi-value">' + fmtNum(m.totalTokens) + '</span><span class="kpi-sub ' + (comparison && comparison.deltas.tokens < 0 && branch.id === comparison.branchB.id ? 'good' : '') + '">' + esc(tokDelta) + '</span></div>',
      '<div class="kpi-card"><span class="kpi-label">Latency</span><span class="kpi-value">' + esc(fmtMs(m.totalLatencyMs)) + '</span><span class="kpi-sub ' + (comparison && comparison.deltas.latencyMs < 0 && branch.id === comparison.branchB.id ? 'good' : '') + '">' + esc(latDelta) + '</span></div>',
      '<div class="kpi-card"><span class="kpi-label">Diff</span><span class="kpi-value">+' + fmtNum(m.additions) + ' / -' + fmtNum(m.deletions) + '</span><span class="kpi-sub">' + fmtNum((m.touchedFiles || []).length) + ' file(s)</span></div>',
      '<div class="kpi-card"><span class="kpi-label">Redactions</span><span class="kpi-value">' + fmtNum(redactionReport.totalRedactions) + '</span><span class="kpi-sub">scrubbed pre-export</span></div>'
    ].join('');
  }

  function renderBranchTabs() {
    const el = document.getElementById('branch-tabs');
    el.innerHTML = (flight.branches || []).map((b) => {
      const outcome = b.metrics ? b.metrics.outcome : '';
      const active = b.id === state.branchId ? 'active' : '';
      return '<button class="branch-tab ' + active + '" data-branch="' + esc(b.id) + '" type="button">' +
        '<span class="outcome-dot ' + esc(outcome) + '"></span>' +
        '<span>' + esc(b.name || b.label || b.id) + '</span>' +
      '</button>';
    }).join('');
    el.querySelectorAll('.branch-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        stopPlayback();
        state.branchId = btn.getAttribute('data-branch');
        const b = activeBranch();
        if (state.stepIndex >= (b.steps || []).length) {
          state.stepIndex = Math.max(0, (b.steps || []).length - 1);
        }
        renderAll();
      });
    });
  }

  function renderSparkline() {
    const branch = activeBranch();
    const steps = branch.steps || [];
    const svg = document.getElementById('sparkline-svg');
    const forkHint = document.getElementById('spark-fork-hint');
    const w = 1000;
    const h = 78;
    const padX = 20;
    const padTop = 20;
    const padBottom = 10;
    const plotW = w - padX * 2;
    const plotH = h - padTop - padBottom;

    if (!steps.length) {
      svg.innerHTML = '';
      forkHint.textContent = '';
      return;
    }

    const maxTok = Math.max(100, ...steps.map((s) => (s.tokens && s.tokens.total) || 0));
    const maxLat = Math.max(100, ...steps.map((s) => s.latencyMs || 0));
    const xAt = (i) => steps.length === 1 ? w / 2 : padX + (i / (steps.length - 1)) * plotW;

    const tokPoints = steps.map((s, i) => {
      const val = (s.tokens && s.tokens.total) || 0;
      const y = padTop + plotH - (val / maxTok) * plotH;
      return xAt(i).toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');

    const latPoints = steps.map((s, i) => {
      const val = s.latencyMs || 0;
      const y = padTop + plotH - (val / maxLat) * plotH;
      return xAt(i).toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');

    const barW = Math.max(6, Math.min(28, (plotW / Math.max(1, steps.length)) * 0.55));
    const bars = steps.map((s, i) => {
      const val = (s.tokens && s.tokens.total) || 0;
      const bh = Math.max(2, (val / maxTok) * plotH);
      const bx = xAt(i) - barW / 2;
      const by = padTop + plotH - bh;
      const active = i === state.stepIndex;
      return '<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="2" fill="' + (active ? '#f54e00' : 'rgba(245,78,0,0.28)') + '"></rect>';
    }).join('');

    let forkMarker = '';
    if (branch.forkPoint != null && branch.forkPoint > 0 && branch.forkPoint < steps.length) {
      const fx = xAt(branch.forkPoint);
      forkMarker = '<line x1="' + fx.toFixed(1) + '" y1="0" x2="' + fx.toFixed(1) + '" y2="' + h + '" stroke="#c0a8dd" stroke-width="1.5" stroke-dasharray="4 3"></line>';
      forkHint.innerHTML = '<i class="legend-dot" style="background:#c0a8dd"></i>Fork @ #' + branch.forkPoint;
    } else {
      forkHint.textContent = '';
    }

    const cx = xAt(state.stepIndex);
    svg.innerHTML = [
      '<line x1="0" y1="' + (padTop + plotH) + '" x2="' + w + '" y2="' + (padTop + plotH) + '" stroke="var(--chart-grid)" stroke-width="1"></line>',
      bars,
      '<polyline fill="none" stroke="#9fbbe0" stroke-width="2" points="' + latPoints + '"></polyline>',
      '<polyline fill="none" stroke="#f54e00" stroke-width="1.8" points="' + tokPoints + '"></polyline>',
      forkMarker,
      '<line x1="' + cx.toFixed(1) + '" y1="0" x2="' + cx.toFixed(1) + '" y2="' + h + '" stroke="#f54e00" stroke-width="2"></line>',
      '<circle cx="' + cx.toFixed(1) + '" cy="' + (padTop + plotH).toFixed(1) + '" r="3.5" fill="#f54e00"></circle>'
    ].join('');
  }

  function renderTimeline() {
    const branch = activeBranch();
    const steps = branch.steps || [];
    document.getElementById('timeline-branch-label').textContent = branch.label || branch.id;

    const listEl = document.getElementById('timeline-list');
    const html = [];
    for (let i = 0; i < steps.length; i += 1) {
      const s = steps[i];
      if (branch.forkPoint != null && i === branch.forkPoint) {
        html.push('<div class="fork-divider">Forked from ' + esc(branch.parentBranchId) + ' @ #' + branch.forkPoint + '</div>');
      }
      const exitHtml = s.exitCode != null
        ? '<span class="exit-badge ' + (s.exitCode === 0 ? 'ok' : 'bad') + '">exit ' + esc(s.exitCode) + '</span>'
        : '';
      html.push(
        '<button class="step-row ' + (i === state.stepIndex ? 'active' : '') + '" data-idx="' + i + '" type="button">' +
          '<span class="step-idx">#' + i + '</span>' +
          '<span class="step-main">' +
            '<span class="step-top-line">' +
              '<span class="tl-pill tl-' + esc(s.type) + '">' + esc(stepLabel(s.type)) + '</span>' +
              exitHtml +
            '</span>' +
            '<div class="step-title">' + esc(s.title) + '</div>' +
            '<div class="step-stats">' +
              '<span>' + fmtNum(s.tokens && s.tokens.total) + ' tok</span>' +
              '<span>' + esc(fmtMs(s.latencyMs)) + '</span>' +
              '<span>' + esc(String(s.contentHash || '').slice(0, 7)) + '</span>' +
            '</div>' +
          '</span>' +
        '</button>'
      );
    }
    listEl.innerHTML = html.join('');
    listEl.querySelectorAll('.step-row').forEach((row) => {
      row.addEventListener('click', () => {
        stopPlayback();
        state.stepIndex = Number(row.getAttribute('data-idx'));
        renderAll();
      });
    });

    const activeRow = listEl.querySelector('.step-row.active');
    if (activeRow) {
      const top = activeRow.offsetTop;
      const bottom = top + activeRow.offsetHeight;
      if (top < listEl.scrollTop) listEl.scrollTop = top - 8;
      else if (bottom > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = bottom - listEl.clientHeight + 8;
    }
  }

  function renderDiffBlock(patch) {
    const lines = String(patch || '').split(/\\r?\\n/);
    return '<div class="diff-lines">' + lines.map((line) => {
      let cls = 'ctx';
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) cls = 'meta';
      else if (line.startsWith('@@')) cls = 'hunk';
      else if (line.startsWith('+')) cls = 'add';
      else if (line.startsWith('-')) cls = 'del';
      return '<span class="diff-line ' + cls + '">' + esc(line || ' ') + '</span>';
    }).join('') + '</div>';
  }

  function renderInspector() {
    const branch = activeBranch();
    const steps = branch.steps || [];
    const s = steps[state.stepIndex];
    const body = document.getElementById('inspector-body');

    if (!s) {
      body.innerHTML = '<div style="color:var(--muted)">No steps recorded in this branch.</div>';
      return;
    }

    const parts = [];
    const exitHtml = s.exitCode != null
      ? '<span class="exit-badge ' + (s.exitCode === 0 ? 'ok' : 'bad') + '">exit ' + esc(s.exitCode) + '</span>'
      : '';

    parts.push(
      '<div class="inspector-head">' +
        '<div>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
            '<span class="tl-pill tl-' + esc(s.type) + '">' + esc(stepLabel(s.type)) + '</span>' +
            '<span style="font-family:var(--font-mono);font-size:12px;color:var(--muted)">Step #' + s.index + '</span>' +
            exitHtml +
            (s.tool ? '<span class="hash-pill">tool: ' + esc(s.tool) + '</span>' : '') +
            (s.model ? '<span class="hash-pill">model: ' + esc(s.model) + '</span>' : '') +
          '</div>' +
          '<h2 class="inspector-title">' + esc(s.title) + '</h2>' +
        '</div>' +
        '<div style="text-align:right;font-family:var(--font-mono);font-size:12px;color:var(--muted)">' +
          '<div>' + fmtNum(s.tokens && s.tokens.total) + ' tok (in ' + fmtNum(s.tokens && s.tokens.input) + ' / out ' + fmtNum(s.tokens && s.tokens.output) + ')</div>' +
          '<div>' + esc(fmtMs(s.latencyMs)) + ' · ' + esc(s.timestamp) + '</div>' +
        '</div>' +
      '</div>'
    );

    parts.push(
      '<div class="hash-bar">' +
        '<span class="hash-pill">content: ' + esc(String(s.contentHash || '').slice(0, 16)) + '</span>' +
        '<span class="hash-pill">prev: ' + esc(s.prevHash ? String(s.prevHash).slice(0, 12) : 'GENESIS') + '</span>' +
        '<span class="hash-pill">step: ' + esc(String(s.stepHash || '').slice(0, 16)) + '</span>' +
      '</div>'
    );

    if (s.content) {
      parts.push(
        '<div class="section-box"><div class="section-label"><span>Content</span></div>' +
        '<pre class="code-block">' + esc(s.content) + '</pre></div>'
      );
    }

    if (s.args) {
      parts.push(
        '<div class="section-box"><div class="section-label"><span>Arguments</span></div>' +
        '<pre class="code-block">' + esc(typeof s.args === 'string' ? s.args : JSON.stringify(s.args, null, 2)) + '</pre></div>'
      );
    }

    if (s.patch) {
      const filesLabel = Array.isArray(s.files) && s.files.length ? s.files.join(', ') : 'unified diff';
      parts.push(
        '<div class="section-box"><div class="section-label"><span>Unified Patch</span><span>' + esc(filesLabel) + '</span></div>' +
        renderDiffBlock(s.patch) + '</div>'
      );
    }

    if (s.output) {
      parts.push(
        '<div class="section-box"><div class="section-label"><span>Output</span>' + (s.exitCode != null ? '<span>exit ' + esc(s.exitCode) + '</span>' : '') + '</div>' +
        '<pre class="code-block">' + esc(s.output) + '</pre></div>'
      );
    }

    body.innerHTML = parts.join('');
  }

  function stepColor(type) {
    const map = {
      prompt: '#c08532',
      thought: '#dfa88f',
      decision: '#e8a27a',
      tool_call: '#9fc9a2',
      tool_result: '#9fbbe0',
      file_patch: '#c0a8dd',
      test_run: '#1f8a65',
      error: '#cf2d56'
    };
    return map[type] || '#9fbbe0';
  }

  function renderWaterfall() {
    const branch = activeBranch();
    const steps = branch.steps || [];
    const stats = flightStats || {
      p50LatencyMs: 0,
      p95LatencyMs: 0,
      maxForkDepth: 0,
      toolCallsTotal: 0,
      toolFrequency: [],
      redactionHits: redactionReport.totalRedactions || 0
    };
    document.getElementById('stats-strip').innerHTML = [
      '<div class="kpi-card"><span class="kpi-label">P50 Step Latency</span><span class="kpi-value">' + esc(fmtMs(stats.p50LatencyMs)) + '</span><span class="kpi-sub">median across branches</span></div>',
      '<div class="kpi-card"><span class="kpi-label">P95 Step Latency</span><span class="kpi-value">' + esc(fmtMs(stats.p95LatencyMs)) + '</span><span class="kpi-sub">tail latency</span></div>',
      '<div class="kpi-card"><span class="kpi-label">Max Fork Depth</span><span class="kpi-value">' + fmtNum(stats.maxForkDepth) + '</span><span class="kpi-sub">' + fmtNum((flight.branches || []).length) + ' total branch(es)</span></div>',
      '<div class="kpi-card"><span class="kpi-label">Tool Calls</span><span class="kpi-value">' + fmtNum(stats.toolCallsTotal) + '</span><span class="kpi-sub">' + fmtNum(stats.redactionHits) + ' redaction hit(s)</span></div>'
    ].join('');

    const wfData = waterfallByBranch[branch.id] || (() => {
      let cur = 0;
      const spans = steps.map((s, i) => {
        const dur = Math.max(1, Math.round(Number(s.latencyMs) || 0));
        const sp = { index: s.index ?? i, type: s.type, title: s.title, startMs: cur, durationMs: dur, tokens: (s.tokens && s.tokens.total) || 0, exitCode: s.exitCode ?? null };
        cur += dur;
        return sp;
      });
      return { totalMs: Math.max(1, cur), spans };
    })();

    document.getElementById('wf-branch-meta').textContent = (branch.label || branch.id) + ' · ' + fmtMs(wfData.totalMs) + ' total';

    const svg = document.getElementById('waterfall-svg');
    const rowH = 30;
    const headerH = 26;
    const labelW = 280;
    const chartW = 680;
    const totalW = labelW + chartW + 24;
    const totalH = headerH + Math.max(1, wfData.spans.length) * rowH + 14;
    svg.setAttribute('viewBox', '0 0 ' + totalW + ' ' + totalH);

    const ticks = [0, 0.25, 0.5, 0.75, 1].map((r) => {
      const tx = labelW + r * chartW;
      const lbl = fmtMs(Math.round(wfData.totalMs * r));
      return '<line x1="' + tx.toFixed(1) + '" y1="' + headerH + '" x2="' + tx.toFixed(1) + '" y2="' + (totalH - 6) + '" stroke="var(--chart-grid)" stroke-width="1"></line>' +
             '<text x="' + tx.toFixed(1) + '" y="16" fill="var(--muted)" font-size="10" font-family="var(--font-mono)" text-anchor="' + (r === 1 ? 'end' : r === 0 ? 'start' : 'middle') + '">' + esc(lbl) + '</text>';
    }).join('');

    const rows = wfData.spans.map((sp, i) => {
      const ry = headerH + i * rowH;
      const bx = labelW + (sp.startMs / Math.max(1, wfData.totalMs)) * chartW;
      const bw = Math.max(4, (sp.durationMs / Math.max(1, wfData.totalMs)) * chartW);
      const isAct = sp.index === state.stepIndex;
      const shortTitle = String(sp.title || '').slice(0, 32) + (String(sp.title || '').length > 32 ? '...' : '');
      const color = sp.exitCode != null && sp.exitCode !== 0 ? '#cf2d56' : stepColor(sp.type);
      return '<g class="wf-row-hit" data-idx="' + sp.index + '">' +
        '<rect class="wf-bg" x="0" y="' + ry + '" width="' + totalW + '" height="' + (rowH - 2) + '" rx="4" fill="' + (isAct ? 'var(--surface-strong)' : 'transparent') + '"></rect>' +
        '<text x="8" y="' + (ry + 18) + '" fill="var(--muted)" font-size="10" font-family="var(--font-mono)">#' + sp.index + '</text>' +
        '<text x="34" y="' + (ry + 18) + '" fill="var(--ink)" font-size="11.5" font-family="var(--font-sans)">' + esc(shortTitle) + '</text>' +
        '<rect x="' + bx.toFixed(1) + '" y="' + (ry + 6) + '" width="' + bw.toFixed(1) + '" height="16" rx="4" fill="' + color + '"><title>' + esc('#' + sp.index + ' ' + sp.title + ' (' + fmtMs(sp.durationMs) + ', ' + sp.tokens + ' tok)') + '</title></rect>' +
        '<text x="' + Math.min(totalW - 8, bx + bw + 6).toFixed(1) + '" y="' + (ry + 18) + '" fill="var(--muted)" font-size="10" font-family="var(--font-mono)" text-anchor="' + (bx + bw + 52 > totalW ? 'end' : 'start') + '">' + esc(fmtMs(sp.durationMs)) + '</text>' +
      '</g>';
    }).join('');

    let forkSvg = '';
    if (branch.forkPoint != null && branch.forkPoint > 0 && branch.forkPoint < wfData.spans.length) {
      const fStart = wfData.spans[branch.forkPoint].startMs;
      const fx = labelW + (fStart / Math.max(1, wfData.totalMs)) * chartW;
      forkSvg = '<line x1="' + fx.toFixed(1) + '" y1="' + headerH + '" x2="' + fx.toFixed(1) + '" y2="' + (totalH - 6) + '" stroke="#c0a8dd" stroke-width="1.5" stroke-dasharray="4 3"></line>';
    }

    svg.innerHTML = ticks + rows + forkSvg;
    svg.querySelectorAll('.wf-row-hit').forEach((g) => {
      g.addEventListener('click', () => {
        stopPlayback();
        state.stepIndex = Number(g.getAttribute('data-idx'));
        state.view = 'replay';
        renderAll();
      });
    });

    const tools = stats.toolFrequency || [];
    document.getElementById('wf-tool-total').textContent = fmtNum(stats.toolCallsTotal) + ' calls';
    document.getElementById('wf-tool-chips').innerHTML = tools.length
      ? tools.map((t) => '<span class="tool-chip">' + esc(t.tool) + ' · ' + fmtNum(t.count) + 'x</span>').join('')
      : '<span style="color:var(--muted);font-size:12px">No tool calls recorded in this flight.</span>';
  }

  function renderSideBySidePatches() {
    const card = document.getElementById('patch-sbs-card');
    if (!comparison) { card.style.display = 'none'; return; }
    const bA = flight.branches.find((b) => b.id === comparison.branchA.id);
    const bB = flight.branches.find((b) => b.id === comparison.branchB.id);
    const patchA = (bA && bA.steps || []).filter((s) => s.patch).map((s) => s.patch).join('\\n');
    const patchB = (bB && bB.steps || []).filter((s) => s.patch).map((s) => s.patch).join('\\n');
    if (!patchA && !patchB) { card.style.display = 'none'; return; }
    card.style.display = '';
    const linesA = patchA ? patchA.split(/\\r?\\n/) : [];
    const linesB = patchB ? patchB.split(/\\r?\\n/) : [];
    const maxN = Math.max(linesA.length, linesB.length);
    const clsOf = (line) => {
      if (line == null) return 'empty';
      if (line.startsWith('@@')) return 'hunk';
      if (line.startsWith('+') && !line.startsWith('+++')) return 'add';
      if (line.startsWith('-') && !line.startsWith('---')) return 'del';
      return 'ctx';
    };
    const colA = [];
    const colB = [];
    for (let i = 0; i < maxN; i += 1) {
      const la = i < linesA.length ? linesA[i] : null;
      const lb = i < linesB.length ? linesB[i] : null;
      colA.push('<div class="sbs-line ' + clsOf(la) + '">' + esc(la == null ? ' ' : (la || ' ')) + '</div>');
      colB.push('<div class="sbs-line ' + clsOf(lb) + '">' + esc(lb == null ? ' ' : (lb || ' ')) + '</div>');
    }
    document.getElementById('patch-sbs-meta').textContent = linesA.length + ' vs ' + linesB.length + ' lines';
    document.getElementById('patch-sbs-grid').innerHTML =
      '<div class="sbs-col"><div class="sbs-col-head">' + esc(comparison.branchA.name) + '</div>' + colA.join('') + '</div>' +
      '<div class="sbs-col"><div class="sbs-col-head">' + esc(comparison.branchB.name) + '</div>' + colB.join('') + '</div>';
  }

  function renderComparison() {
    if (!comparison) return;
    renderSideBySidePatches();
    const verdictMap = {
      fork_fixed_failure: 'Forked branch fixed the failing test outcome',
      fork_regressed: 'Forked branch regressed from passing baseline',
      fork_more_efficient: 'Forked branch achieved lower tokens and latency',
      base_more_efficient: 'Baseline branch was more efficient',
      mixed_tradeoff: 'Mixed token/latency tradeoff between branches'
    };

    document.getElementById('compare-banner').innerHTML =
      '<div>' +
        '<div style="font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:var(--orange)">Branch Comparison · Diverged at Step #' + comparison.divergenceIndex + '</div>' +
        '<div style="font-size:16px;font-weight:500;margin-top:2px">' + esc(verdictMap[comparison.verdict] || comparison.verdict) + '</div>' +
        (comparison.branchB.forkNote ? '<div style="font-size:12px;color:var(--body);margin-top:3px">' + esc(comparison.branchB.forkNote) + '</div>' : '') +
      '</div>' +
      '<div style="font-family:var(--font-mono);font-size:12px;color:var(--muted)">' +
        esc(comparison.branchA.label) + ' → ' + esc(comparison.branchB.label) +
      '</div>';

    const tokSign = comparison.deltas.tokens <= 0 ? '' : '+';
    const latSign = comparison.deltas.latencyMs <= 0 ? '' : '+';
    const tokGood = comparison.deltas.tokens <= 0 ? 'good' : 'bad';
    const latGood = comparison.deltas.latencyMs <= 0 ? 'good' : 'bad';
    const outGood = comparison.outcomeShift.improved ? 'good' : (comparison.outcomeShift.to === 'fail' ? 'bad' : '');

    document.getElementById('compare-summary').innerHTML = [
      '<div class="kpi-card"><span class="kpi-label">Outcome Shift</span><span class="kpi-value ' + outGood + '">' + esc(comparison.outcomeShift.from.toUpperCase() + ' → ' + comparison.outcomeShift.to.toUpperCase()) + '</span><span class="kpi-sub">shared prefix: ' + comparison.sharedPrefixSteps + ' steps</span></div>',
      '<div class="kpi-card"><span class="kpi-label">Token Delta</span><span class="kpi-value ' + tokGood + '">' + tokSign + fmtNum(comparison.deltas.tokens) + '</span><span class="kpi-sub ' + tokGood + '">' + (comparison.deltas.tokenSavingsPct >= 0 ? 'saved ' + comparison.deltas.tokenSavingsPct + '%' : 'added ' + Math.abs(comparison.deltas.tokenSavingsPct) + '%') + '</span></div>',
      '<div class="kpi-card"><span class="kpi-label">Latency Delta</span><span class="kpi-value ' + latGood + '">' + latSign + esc(fmtMs(comparison.deltas.latencyMs)) + '</span><span class="kpi-sub ' + latGood + '">' + (comparison.deltas.latencySavingsPct >= 0 ? 'saved ' + comparison.deltas.latencySavingsPct + '%' : 'added ' + Math.abs(comparison.deltas.latencySavingsPct) + '%') + '</span></div>',
      '<div class="kpi-card"><span class="kpi-label">Step Delta</span><span class="kpi-value">' + (comparison.deltas.steps <= 0 ? '' : '+') + comparison.deltas.steps + '</span><span class="kpi-sub">cost Δ $' + comparison.deltas.costUsd.toFixed(4) + '</span></div>'
    ].join('');

    document.getElementById('th-branch-a').textContent = comparison.branchA.name;
    document.getElementById('th-branch-b').textContent = comparison.branchB.name;

    const statusLabels = {
      shared: 'SHARED',
      diverged: 'DIVERGED',
      only_a: 'ONLY A',
      only_b: 'ONLY B',
      same_after_fork: 'MATCH'
    };

    const tbody = document.getElementById('compare-tbody');
    tbody.innerHTML = comparison.alignedSteps.map((row) => {
      const cellA = row.a
        ? '<span class="tl-pill tl-' + esc(row.a.type) + '">' + esc(stepLabel(row.a.type)) + '</span> <strong>' + esc(row.a.title) + '</strong><div style="font-family:var(--font-mono);font-size:10px;color:var(--muted);margin-top:2px">' + fmtNum(row.a.tokens) + ' tok · ' + esc(fmtMs(row.a.latencyMs)) + (row.a.exitCode != null ? ' · exit ' + row.a.exitCode : '') + '</div>'
        : '<span style="color:var(--muted)">—</span>';
      const cellB = row.b
        ? '<span class="tl-pill tl-' + esc(row.b.type) + '">' + esc(stepLabel(row.b.type)) + '</span> <strong>' + esc(row.b.title) + '</strong><div style="font-family:var(--font-mono);font-size:10px;color:var(--muted);margin-top:2px">' + fmtNum(row.b.tokens) + ' tok · ' + esc(fmtMs(row.b.latencyMs)) + (row.b.exitCode != null ? ' · exit ' + row.b.exitCode : '') + '</div>'
        : '<span style="color:var(--muted)">—</span>';
      return '<tr class="row-' + esc(row.status) + '" data-idx="' + row.index + '">' +
        '<td style="font-family:var(--font-mono);color:var(--muted)">#' + row.index + '</td>' +
        '<td style="font-family:var(--font-mono);font-size:10px;font-weight:600">' + esc(statusLabels[row.status] || row.status) + '</td>' +
        '<td>' + cellA + '</td>' +
        '<td>' + cellB + '</td>' +
      '</tr>';
    }).join('');

    tbody.querySelectorAll('tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const idx = Number(tr.getAttribute('data-idx'));
        state.view = 'replay';
        const branch = activeBranch();
        state.stepIndex = Math.min(idx, Math.max(0, (branch.steps || []).length - 1));
        renderAll();
      });
    });
  }

  function renderScrubber() {
    const branch = activeBranch();
    const len = (branch.steps || []).length;
    const scrub = document.getElementById('timeline-scrubber');
    scrub.max = Math.max(0, len - 1);
    scrub.value = Math.min(state.stepIndex, Math.max(0, len - 1));
    document.getElementById('scrub-counter').textContent = 'Step ' + (len ? state.stepIndex + 1 : 0) + ' / ' + len;
  }

  function renderRedactionModal() {
    const body = document.getElementById('redaction-modal-body');
    const counts = redactionReport.countsByRule || {};
    const keys = Object.keys(counts);
    if (!keys.length) {
      body.innerHTML = '<div style="color:var(--body)">No secret patterns were detected during export redaction scan.</div>';
      return;
    }
    body.innerHTML = [
      '<div style="color:var(--body);font-size:13px">Scrubbed <strong>' + fmtNum(redactionReport.totalRedactions) + '</strong> sensitive item(s) across <strong>' + fmtNum((redactionReport.redactedFields || []).length) + '</strong> field(s) before embedding into this .agentcast.html file.</div>',
      ...keys.map((k) => '<div class="rule-row"><span>' + esc(k) + '</span><span>' + fmtNum(counts[k]) + 'x</span></div>')
    ].join('');
  }

  function renderAll() {
    const replayView = document.getElementById('replay-view');
    const wfView = document.getElementById('waterfall-view');
    const diffView = document.getElementById('diff-view');
    replayView.classList.toggle('hidden', state.view !== 'replay');
    wfView.classList.toggle('visible', state.view === 'waterfall');
    diffView.classList.toggle('visible', state.view === 'diff' && Boolean(comparison));

    renderHeader();
    renderKpis();
    renderBranchTabs();
    renderScrubber();
    renderSparkline();
    renderTimeline();
    renderInspector();
    renderWaterfall();
    renderComparison();
  }

  // Wire UI Events
  document.getElementById('btn-play').addEventListener('click', togglePlay);
  document.getElementById('btn-restart').addEventListener('click', () => {
    stopPlayback();
    state.stepIndex = 0;
    renderAll();
  });
  document.getElementById('btn-prev').addEventListener('click', () => {
    stopPlayback();
    state.stepIndex = Math.max(0, state.stepIndex - 1);
    renderAll();
  });
  document.getElementById('btn-next').addEventListener('click', () => {
    stopPlayback();
    const len = (activeBranch().steps || []).length;
    state.stepIndex = Math.min(Math.max(0, len - 1), state.stepIndex + 1);
    renderAll();
  });
  document.getElementById('timeline-scrubber').addEventListener('input', (e) => {
    stopPlayback();
    state.stepIndex = Number(e.target.value);
    renderAll();
  });
  document.querySelectorAll('.speed-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.speed = Number(btn.getAttribute('data-speed'));
      document.querySelectorAll('.speed-btn').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
  document.getElementById('sparkline-svg').addEventListener('click', (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const len = (activeBranch().steps || []).length;
    if (len > 0) {
      stopPlayback();
      state.stepIndex = Math.round(ratio * (len - 1));
      renderAll();
    }
  });
  document.getElementById('view-replay-btn').addEventListener('click', () => {
    state.view = 'replay';
    renderAll();
  });
  document.getElementById('view-waterfall-btn').addEventListener('click', () => {
    state.view = 'waterfall';
    renderAll();
  });
  document.getElementById('view-diff-btn').addEventListener('click', () => {
    if (!comparison) return;
    state.view = 'diff';
    renderAll();
  });
  document.getElementById('theme-toggle-btn').addEventListener('click', () => {
    const root = document.documentElement;
    root.setAttribute('data-theme', root.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
  });
  document.getElementById('copy-step-btn').addEventListener('click', () => {
    const step = (activeBranch().steps || [])[state.stepIndex];
    if (!step) return;
    const text = JSON.stringify(step, null, 2);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        const btn = document.getElementById('copy-step-btn');
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = 'Copy Step JSON'; }, 1200);
      });
    }
  });

  const modal = document.getElementById('redaction-modal');
  document.getElementById('redaction-badge').addEventListener('click', () => {
    renderRedactionModal();
    modal.classList.add('open');
  });
  document.getElementById('close-redaction-modal').addEventListener('click', () => modal.classList.remove('open'));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.remove('open');
  });

  document.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowRight') {
      stopPlayback();
      const len = (activeBranch().steps || []).length;
      state.stepIndex = Math.min(Math.max(0, len - 1), state.stepIndex + 1);
      renderAll();
    } else if (e.key === 'ArrowLeft') {
      stopPlayback();
      state.stepIndex = Math.max(0, state.stepIndex - 1);
      renderAll();
    } else if (e.key === '1' || e.key === '2' || e.key === '4') {
      state.speed = Number(e.key);
      document.querySelectorAll('.speed-btn').forEach((b) => b.classList.toggle('active', Number(b.getAttribute('data-speed')) === state.speed));
    } else if (e.key === 'w' || e.key === 'W') {
      state.view = state.view === 'waterfall' ? 'replay' : 'waterfall';
      renderAll();
    } else if (e.key === 'd' || e.key === 'D') {
      if (comparison) {
        state.view = state.view === 'diff' ? 'replay' : 'diff';
        renderAll();
      }
    } else if (e.key === 't' || e.key === 'T') {
      const root = document.documentElement;
      root.setAttribute('data-theme', root.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
    } else if (e.key === 'r' || e.key === 'R') {
      renderRedactionModal();
      modal.classList.add('open');
    } else if (e.key === 'Escape') {
      modal.classList.remove('open');
    }
  });

  renderAll();
})();
</script>
</body>
</html>
`;
}
