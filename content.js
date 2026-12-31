/*
 * Isolated-world content script. It owns the floating panel, the date loop,
 * local persistence, and the export buttons. CAPTCHA completion stays with
 * the person; this script only waits for the bank's own query response.
 */
(function () {
  'use strict';

  const Logic = globalThis.BocFxLogic;
  const Exporters = globalThis.BocFxExporters;

  if (!Logic || !Exporters) {
    console.error('[BOC FX] logic/exporters did not load; the collector is disabled.');
    return;
  }
  if (document.getElementById('boc-fx-collector-host')) return;

  const STORAGE_KEY = 'bocFxCollector.v1';
  const SOURCE_URL = 'https://www.boc.cn/sourcedb/whpjSearch/index.html';
  const CURRENCY = '欧元';
  const BUSY_DELAY_MS = 550;

  const state = {
    ready: false,
    month: Logic.previousMonthKey(),
    days: [],
    run: null,
    status: 'idle', // idle | running | waiting | paused | error | done
    activeDate: null,
    error: '',
    pauseRequested: false,
    processing: false,
    generation: 0,
  };

  const UI = {};

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function errorMessage(error) {
    if (!error) return '未知错误';
    return error.message ? String(error.message) : String(error);
  }

  function stamp() {
    return new Date().toISOString();
  }

  function isLocked() {
    return ['running', 'waiting', 'paused', 'error'].includes(state.status);
  }

  function processedSet() {
    const done = new Set();
    if (!state.run) return done;
    for (const record of state.run.records) done.add(record.date);
    for (const date of state.run.emptyDates) done.add(date);
    return done;
  }

  function processedCount() {
    if (!state.run) return 0;
    return new Set([
      ...state.run.records.map((record) => record.date),
      ...state.run.emptyDates,
    ]).size;
  }

  function isComplete() {
    if (!state.days.length) return false;
    const done = processedSet();
    return state.days.every((date) => done.has(date));
  }

  function nextPendingDate() {
    const done = processedSet();
    return state.days.find((date) => !done.has(date)) || null;
  }

  function freshRun(month) {
    return {
      month,
      currencyName: CURRENCY,
      records: [],
      emptyDates: [],
      startedAt: null,
      completedAt: null,
      updatedAt: null,
    };
  }

  function normalizeRun(raw, month) {
    const days = new Set(Logic.allDays(month));
    const records = Logic.sortRecords(Array.isArray(raw && raw.records) ? raw.records : [])
      .filter((record) => days.has(record.date));
    const recordDates = new Set(records.map((record) => record.date));
    const emptyDates = [...new Set(
      (Array.isArray(raw && raw.emptyDates) ? raw.emptyDates : [])
        .filter((date) => days.has(date) && !recordDates.has(date)),
    )].sort();

    return {
      month,
      currencyName: CURRENCY,
      records,
      emptyDates,
      startedAt: raw && raw.startedAt ? String(raw.startedAt) : null,
      completedAt: raw && raw.completedAt ? String(raw.completedAt) : null,
      updatedAt: raw && raw.updatedAt ? String(raw.updatedAt) : null,
    };
  }

  async function readStore() {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const value = stored[STORAGE_KEY];
    if (!value || value.version !== 1 || !value.months || typeof value.months !== 'object') {
      return { version: 1, months: {} };
    }
    return value;
  }

  async function readRun(month) {
    const store = await readStore();
    return store.months[month] || null;
  }

  async function persistRun() {
    if (!state.run) return;
    const store = await readStore();
    const snapshot = normalizeRun(state.run, state.month);
    snapshot.startedAt = state.run.startedAt;
    snapshot.completedAt = state.run.completedAt;
    snapshot.updatedAt = stamp();
    store.months[state.month] = snapshot;
    await chrome.storage.local.set({ [STORAGE_KEY]: store });
  }

  async function removeRun(month) {
    const store = await readStore();
    if (!Object.prototype.hasOwnProperty.call(store.months, month)) return;
    delete store.months[month];
    await chrome.storage.local.set({ [STORAGE_KEY]: store });
  }

  function setNotice(message, tone) {
    if (!UI.notice) return;
    UI.notice.textContent = message;
    UI.notice.dataset.tone = tone || 'info';
    UI.notice.hidden = false;
    window.clearTimeout(setNotice.timer);
    setNotice.timer = window.setTimeout(() => {
      UI.notice.hidden = true;
    }, 6000);
  }

  const STYLES = `
    :host { all: initial; }
    *, *::before, *::after { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .fx-panel {
      --red: #b51e23;
      --red-dark: #8f151a;
      --ink: #1f2328;
      --muted: #68707c;
      --line: #e7e9ed;
      --soft: #f6f7f9;
      --amber: #a15c00;
      position: fixed;
      top: 74px;
      right: 18px;
      width: 372px;
      max-height: calc(100vh - 94px);
      overflow: auto;
      z-index: 2147483645;
      pointer-events: auto;
      color: var(--ink);
      background: #fff;
      border: 1px solid rgba(31, 35, 40, .14);
      border-top: 4px solid var(--red);
      border-radius: 14px;
      box-shadow: 0 18px 50px rgba(25, 30, 38, .18), 0 2px 8px rgba(25, 30, 38, .08);
      font: 13px/1.45 "Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif;
      text-align: left;
      scrollbar-width: thin;
      scrollbar-color: #c9ced6 transparent;
    }
    .fx-panel::-webkit-scrollbar { width: 8px; }
    .fx-panel::-webkit-scrollbar-thumb { background: #c9ced6; border-radius: 8px; }
    .fx-header {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 16px 18px 8px;
    }
    .fx-title { flex: 1; min-width: 0; }
    .fx-eyebrow {
      display: block;
      margin-bottom: 3px;
      color: var(--red);
      font-size: 9px;
      font-weight: 700;
      letter-spacing: .14em;
    }
    .fx-title h1 {
      margin: 0;
      padding: 0;
      color: var(--ink);
      font: 700 17px/1.3 "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif;
      letter-spacing: -.01em;
      text-align: left;
    }
    .fx-icon {
      flex: 0 0 auto;
      width: 28px;
      height: 28px;
      margin: 0;
      padding: 0;
      color: #5c6470;
      background: #f3f4f6;
      border: 1px solid #e4e7eb;
      border-radius: 8px;
      font: 20px/1 Arial, sans-serif;
      cursor: pointer;
    }
    .fx-icon:hover { color: var(--red); border-color: #e7b5b7; background: #fff7f7; }
    .fx-sub {
      margin: 0;
      padding: 0 18px 14px;
      color: var(--muted);
      font-size: 11.5px;
    }
    .fx-card {
      margin: 0 14px 10px;
      padding: 12px;
      background: var(--soft);
      border: 1px solid var(--line);
      border-radius: 11px;
    }
    .fx-field-label {
      display: block;
      margin-bottom: 6px;
      color: #59616d;
      font-size: 11px;
      font-weight: 600;
    }
    .fx-month-row { display: flex; align-items: center; gap: 8px; }
    .fx-month-row input {
      flex: 1;
      min-width: 0;
      height: 36px;
      margin: 0;
      padding: 0 10px;
      color: var(--ink);
      background: #fff;
      border: 1px solid #d6dae0;
      border-radius: 8px;
      font: 13px "Segoe UI", "Microsoft YaHei", sans-serif;
      outline: none;
    }
    .fx-month-row input:focus { border-color: var(--red); box-shadow: 0 0 0 2px rgba(181, 30, 35, .12); }
    .fx-month-row input:disabled { color: #8c939d; background: #eef0f3; }
    .fx-chip {
      height: 36px;
      margin: 0;
      padding: 0 12px;
      color: var(--red);
      background: #fff;
      border: 1px solid #e6b7b9;
      border-radius: 8px;
      font: 600 12px "Segoe UI", "Microsoft YaHei", sans-serif;
      cursor: pointer;
    }
    .fx-chip:hover:not(:disabled) { background: #fff4f4; }
    .fx-chip:disabled { opacity: .48; cursor: default; }
    .fx-static-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      margin-top: 8px;
      color: #69717c;
      font-size: 11.5px;
    }
    .fx-static-row strong { color: #30363e; font-size: 12px; font-weight: 600; }
    .fx-static-row em { color: #8a929c; font-style: normal; font-weight: 400; }
    .fx-status-card { margin-bottom: 12px; padding: 11px 12px 10px; background: #fff; }
    .fx-status-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .fx-status-text { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .fx-status-text strong { font-size: 12.5px; font-weight: 700; }
    .fx-dot {
      display: inline-block;
      width: 7px;
      height: 7px;
      flex: 0 0 auto;
      background: #9ba3ad;
      border-radius: 50%;
    }
    .fx-panel[data-state="waiting"] .fx-dot,
    .fx-panel[data-state="running"] .fx-dot {
      background: var(--red);
      box-shadow: 0 0 0 4px rgba(181, 30, 35, .12);
      animation: fx-pulse 1.4s ease-in-out infinite;
    }
    .fx-panel[data-state="error"] .fx-dot { background: #c2410c; }
    .fx-panel[data-state="done"] .fx-dot { background: #248a52; }
    .fx-counter { color: #6a727d; font: 600 11px ui-monospace, SFMono-Regular, Consolas, monospace; white-space: nowrap; }
    .fx-progress {
      height: 5px;
      margin: 10px 0 8px;
      overflow: hidden;
      background: #eceff2;
      border-radius: 999px;
    }
    .fx-progress span {
      display: block;
      width: 0;
      height: 100%;
      background: linear-gradient(90deg, #c43138, #b51e23);
      border-radius: inherit;
      transition: width .22s ease;
    }
    .fx-hint {
      margin: 0;
      color: #69717c;
      font-size: 11.5px;
      line-height: 1.55;
      overflow-wrap: anywhere;
    }
    .fx-panel[data-state="waiting"] .fx-hint { color: #6d4a05; }
    .fx-panel[data-state="error"] .fx-hint { color: #9a3412; }
    .fx-buttons {
      display: grid;
      grid-template-columns: 1.25fr .75fr .65fr;
      gap: 7px;
      margin: 0 14px 8px;
    }
    .fx-buttons.fx-buttons-3 { grid-template-columns: 1fr 1fr .7fr; margin-top: 0; }
    .fx-btn {
      height: 34px;
      margin: 0;
      padding: 0 10px;
      color: #343a42;
      background: #fff;
      border: 1px solid #d7dce2;
      border-radius: 8px;
      font: 600 12px "Segoe UI", "Microsoft YaHei", sans-serif;
      cursor: pointer;
      white-space: nowrap;
    }
    .fx-btn:hover:not(:disabled) { background: #f7f8fa; border-color: #c3c9d1; }
    .fx-btn:disabled { color: #a2a8b0; background: #f3f4f6; border-color: #e5e8ec; cursor: default; }
    .fx-btn-primary {
      color: #fff;
      background: var(--red);
      border-color: var(--red);
      box-shadow: 0 2px 5px rgba(181, 30, 35, .22);
    }
    .fx-btn-primary:hover:not(:disabled) { background: var(--red-dark); border-color: var(--red-dark); }
    .fx-btn-primary:disabled { color: #fff; background: #d3a4a6; border-color: #d3a4a6; box-shadow: none; }
    .fx-btn-quiet { color: #49515c; background: #f7f8fa; }
    .fx-btn-danger { color: #9a3412; }
    .fx-notice {
      margin: 0 14px 9px;
      padding: 8px 10px;
      color: #3f4a57;
      background: #f3f6fa;
      border: 1px solid #dce5f0;
      border-radius: 8px;
      font-size: 11.5px;
      line-height: 1.5;
    }
    .fx-notice[data-tone="error"] { color: #8d2a0e; background: #fff5f0; border-color: #f0c9b5; }
    .fx-notice[data-tone="success"] { color: #1d6b41; background: #f0faf4; border-color: #bfe3ce; }
    .fx-results { margin: 2px 14px 0; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
    .fx-results-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      padding: 9px 10px 8px;
      background: #fbfbfc;
      border-bottom: 1px solid var(--line);
    }
    .fx-results-head strong { font-size: 12px; }
    .fx-results-head span { color: #7a828d; font-size: 10.5px; }
    .fx-table-wrap { max-height: 224px; overflow: auto; background: #fff; }
    .fx-table {
      width: 100%;
      margin: 0;
      border-collapse: collapse;
      table-layout: fixed;
      font: 10.5px/1.35 ui-monospace, SFMono-Regular, Consolas, "Microsoft YaHei", monospace;
    }
    .fx-table th {
      position: sticky;
      top: 0;
      z-index: 1;
      padding: 7px 6px;
      color: #7a828d;
      background: #f6f7f9;
      border-bottom: 1px solid var(--line);
      font: 600 10px "Segoe UI", "Microsoft YaHei", sans-serif;
      text-align: left;
      white-space: nowrap;
    }
    .fx-table td {
      padding: 6px;
      color: #37404b;
      border-bottom: 1px solid #f0f2f4;
      vertical-align: top;
      overflow-wrap: anywhere;
    }
    .fx-table tr:last-child td { border-bottom: 0; }
    .fx-table th:nth-child(1), .fx-table td:nth-child(1) { width: 25%; }
    .fx-table th:nth-child(2), .fx-table td:nth-child(2) { width: 22%; }
    .fx-table th:nth-child(3), .fx-table td:nth-child(3) { width: 22%; }
    .fx-table th:nth-child(4), .fx-table td:nth-child(4) { width: 31%; }
    .fx-table td.fx-num { color: #1f5f42; text-align: right; font-variant-numeric: tabular-nums; }
    .fx-table th:nth-child(2), .fx-table th:nth-child(3) { text-align: right; }
    .fx-empty td {
      padding: 20px 12px;
      color: #8a929c;
      font: 11.5px "Segoe UI", "Microsoft YaHei", sans-serif;
      text-align: center !important;
    }
    .fx-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 11px 16px 13px;
      color: #8a929c;
      font-size: 10.5px;
    }
    .fx-footer a { color: var(--red); text-decoration: none; white-space: nowrap; }
    .fx-footer a:hover { text-decoration: underline; }
    .fx-fab {
      position: fixed;
      top: 74px;
      right: 18px;
      z-index: 2147483645;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 54px;
      height: 54px;
      padding: 0;
      pointer-events: auto;
      color: #fff;
      background: var(--red, #b51e23);
      border: 0;
      border-radius: 50%;
      box-shadow: 0 8px 24px rgba(181, 30, 35, .3);
      font: 700 20px/1 "Segoe UI", sans-serif;
      cursor: pointer;
    }
    .fx-fab span {
      position: absolute;
      right: 0;
      bottom: -18px;
      width: 54px;
      color: #6f7782;
      font: 10px "Segoe UI", "Microsoft YaHei", sans-serif;
      text-align: center;
    }
    @keyframes fx-pulse {
      0%, 100% { box-shadow: 0 0 0 3px rgba(181, 30, 35, .10); }
      50% { box-shadow: 0 0 0 6px rgba(181, 30, 35, .16); }
    }
    @media (max-width: 700px) {
      .fx-panel { right: 8px; top: 58px; width: min(372px, calc(100vw - 16px)); max-height: calc(100vh - 72px); }
      .fx-fab { right: 8px; top: 58px; }
    }
  `;

  const TEMPLATE = `
    <div class="fx-panel" id="fx-panel" data-state="idle" role="region" aria-label="中国银行欧元历史牌价采集">
      <div class="fx-header">
        <div class="fx-title">
          <span class="fx-eyebrow">BOC · FX HISTORY</span>
          <h1>欧元历史牌价采集</h1>
        </div>
        <button type="button" class="fx-icon" data-action="collapse" title="收起面板" aria-label="收起面板">−</button>
      </div>
      <p class="fx-sub">人工完成验证码 · 自动逐日取当天最后一条 · 数据仅保存在本机</p>

      <section class="fx-card">
        <label class="fx-field-label" for="fx-month">采集月份</label>
        <div class="fx-month-row">
          <input id="fx-month" type="month" aria-label="采集月份">
          <button type="button" class="fx-chip" data-action="last-month" title="回到上一个自然月">上月</button>
        </div>
        <div class="fx-static-row"><span>币种</span><strong>欧元 <em>EUR</em></strong></div>
        <div class="fx-static-row"><span>每日口径</span><strong>发布时间最晚的一条</strong></div>
      </section>

      <section class="fx-card fx-status-card">
        <div class="fx-status-head">
          <div class="fx-status-text"><span class="fx-dot"></span><strong id="fx-status-main">准备就绪</strong></div>
          <span class="fx-counter" id="fx-counter">0 / 30</span>
        </div>
        <div class="fx-progress" id="fx-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <span id="fx-progress-bar"></span>
        </div>
        <p class="fx-hint" id="fx-hint">点击开始后，请逐日完成页面上弹出的验证码。</p>
      </section>

      <div class="fx-buttons">
        <button type="button" class="fx-btn fx-btn-primary" id="fx-start" data-action="start">开始采集</button>
        <button type="button" class="fx-btn" id="fx-pause" data-action="pause" title="当前验证码完成后暂停；需要立即停止请用“停止”">暂停</button>
        <button type="button" class="fx-btn" id="fx-stop" data-action="stop">停止</button>
      </div>
      <div class="fx-buttons fx-buttons-3">
        <button type="button" class="fx-btn fx-btn-quiet" data-action="export-csv">导出 CSV</button>
        <button type="button" class="fx-btn fx-btn-quiet" data-action="export-xlsx">导出 Excel</button>
        <button type="button" class="fx-btn fx-btn-danger" data-action="clear">清空</button>
      </div>

      <div class="fx-notice" id="fx-notice" role="status" aria-live="polite" hidden></div>

      <section class="fx-results" aria-label="采集结果">
        <div class="fx-results-head">
          <strong>已采集</strong>
          <span id="fx-summary">尚无数据</span>
        </div>
        <div class="fx-table-wrap">
          <table class="fx-table">
            <thead>
              <tr><th>日期</th><th>现汇买入价</th><th>中行折算价</th><th>发布时间</th></tr>
            </thead>
            <tbody id="fx-tbody">
              <tr class="fx-empty"><td colspan="4">暂无牌价数据</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <footer class="fx-footer">
        <span>仅读取本次查询的返回结果</span>
        <a href="https://www.boc.cn/sourcedb/whpjSearch/index.html" target="_blank" rel="noopener noreferrer">中行查询页 ↗</a>
      </footer>
    </div>
    <button type="button" class="fx-fab" id="fx-fab" data-action="expand" title="展开采集面板" aria-label="展开采集面板" hidden>€<span>采集</span></button>
  `;

  function mountUi() {
    const host = document.createElement('div');
    host.id = 'boc-fx-collector-host';
    host.style.cssText = 'all: initial; position: fixed; top: 0; right: 0; z-index: 2147483646; pointer-events: none;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    const surface = document.createElement('div');
    surface.innerHTML = TEMPLATE;
    shadow.append(style, surface);
    (document.body || document.documentElement).appendChild(host);

    UI.host = host;
    UI.shadow = shadow;
    UI.panel = shadow.getElementById('fx-panel');
    UI.fab = shadow.getElementById('fx-fab');
    UI.month = shadow.getElementById('fx-month');
    UI.start = shadow.getElementById('fx-start');
    UI.pause = shadow.getElementById('fx-pause');
    UI.stop = shadow.getElementById('fx-stop');
    UI.notice = shadow.getElementById('fx-notice');
    UI.status = shadow.getElementById('fx-status-main');
    UI.counter = shadow.getElementById('fx-counter');
    UI.progress = shadow.getElementById('fx-progress');
    UI.progressBar = shadow.getElementById('fx-progress-bar');
    UI.hint = shadow.getElementById('fx-hint');
    UI.summary = shadow.getElementById('fx-summary');
    UI.tbody = shadow.getElementById('fx-tbody');
    UI.lastMonth = shadow.querySelector('[data-action="last-month"]');
    UI.exportCsv = shadow.querySelector('[data-action="export-csv"]');
    UI.exportXlsx = shadow.querySelector('[data-action="export-xlsx"]');
    UI.clear = shadow.querySelector('[data-action="clear"]');
  }

  function renderTable() {
    const records = state.run && Array.isArray(state.run.records)
      ? [...state.run.records].reverse()
      : [];

    UI.tbody.replaceChildren();
    if (records.length === 0) {
      const row = document.createElement('tr');
      row.className = 'fx-empty';
      const cell = document.createElement('td');
      cell.colSpan = 4;
      cell.textContent = '暂无牌价数据';
      row.appendChild(cell);
      UI.tbody.appendChild(row);
      return;
    }

    for (const record of records) {
      const row = document.createElement('tr');
      const cells = [
        [record.date, ''],
        [record.forexBuy || '—', 'fx-num'],
        [record.converted || '—', 'fx-num'],
        [record.publishedAt || '—', ''],
      ];
      for (const [value, className] of cells) {
        const cell = document.createElement('td');
        if (className) cell.className = className;
        cell.textContent = value;
        cell.title = value;
        row.appendChild(cell);
      }
      UI.tbody.appendChild(row);
    }
  }

  function render() {
    if (!UI.panel) return;

    UI.month.value = state.month;
    UI.month.disabled = isLocked() || !state.ready;
    UI.lastMonth.disabled = isLocked() || !state.ready;

    const total = state.days.length;
    const processed = processedCount();
    const percent = total > 0 ? Math.round((processed / total) * 100) : 0;
    const recordsCount = state.run ? state.run.records.length : 0;
    const emptyCount = state.run ? state.run.emptyDates.length : 0;

    UI.counter.textContent = `${processed} / ${total}`;
    UI.progressBar.style.width = `${percent}%`;
    UI.progress.setAttribute('aria-valuenow', String(percent));
    UI.summary.textContent = recordsCount
      ? `${recordsCount} 天有牌价${emptyCount ? ` · ${emptyCount} 天无牌价` : ''}`
      : (emptyCount ? `${emptyCount} 天无牌价` : '尚无数据');

    const active = ['running', 'waiting'].includes(state.status);
    UI.start.disabled = !state.ready
      || state.status === 'done'
      || active;
    UI.pause.disabled = !state.ready || !active || state.pauseRequested;
    UI.stop.disabled = !state.ready || !isLocked();
    UI.clear.disabled = !state.ready || isLocked() || (recordsCount + emptyCount) === 0;
    const canExport = state.ready
      && recordsCount > 0
      && !['running', 'waiting', 'error'].includes(state.status);
    UI.exportCsv.disabled = !canExport;
    UI.exportXlsx.disabled = !canExport;

    if (!state.ready) {
      UI.start.textContent = '加载中…';
    } else if (state.status === 'error') {
      UI.start.textContent = '重试当前日期';
    } else if (state.status === 'paused') {
      UI.start.textContent = '继续采集';
    } else if (state.status === 'done') {
      UI.start.textContent = '已完成';
    } else if (active) {
      UI.start.textContent = '采集中…';
    } else if (processed > 0) {
      UI.start.textContent = '继续采集';
    } else {
      UI.start.textContent = '开始采集';
    }
    UI.pause.textContent = state.pauseRequested ? '正在暂停…' : '暂停';

    const next = nextPendingDate();
    let statusTitle = '准备就绪';
    let hint = '点击开始后，请逐日完成页面上弹出的验证码。';

    if (!state.ready) {
      statusTitle = '加载中';
      hint = '正在读取本机缓存中的采集结果。';
    } else if (state.status === 'error') {
      statusTitle = '采集出错';
      hint = `${state.activeDate || '当前日期'}：${state.error}。点击“重试当前日期”重新弹出验证码。`;
    } else if (state.status === 'waiting') {
      statusTitle = '等待验证码';
      hint = `请完成页面弹出的验证窗口。成功后会自动记录 ${state.activeDate} 并继续下一天。`
        + (state.pauseRequested ? ' 已请求暂停，当前日期完成后停止。' : '');
    } else if (state.status === 'running') {
      statusTitle = '准备查询';
      hint = state.pauseRequested
        ? '正在准备查询；当前日期完成后会暂停。'
        : `正在准备 ${state.activeDate || ''} 的查询。`;
    } else if (state.status === 'paused') {
      statusTitle = '已暂停';
      hint = processed
        ? `已处理 ${processed} / ${total} 天。点击“继续采集”${next ? `从 ${next} 继续` : '继续'}。`
        : '已暂停，尚未处理任何一天。';
    } else if (state.status === 'done') {
      statusTitle = '采集完成';
      hint = `已处理 ${total} 天：有牌价 ${recordsCount} 天，无牌价 ${emptyCount} 天。可导出 CSV 或 Excel。`;
    } else if (processed > 0) {
      statusTitle = '等待继续';
      hint = `已处理 ${processed} / ${total} 天。点击“继续采集”${next ? `从 ${next} 继续` : '继续'}。`;
    }

    UI.status.textContent = statusTitle;
    UI.hint.textContent = hint;
    UI.panel.dataset.state = state.status;
    renderTable();
  }

  function setNativeValue(element, value) {
    const prototype = element instanceof HTMLInputElement
      ? HTMLInputElement.prototype
      : HTMLSelectElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
    if (!descriptor || !descriptor.set) {
      element.value = value;
      return;
    }
    descriptor.set.call(element, value);
  }

  function prepareQueryForm(date) {
    const dateInput = document.getElementById('searchTime');
    const currencySelect = document.getElementById('pjname');
    const searchButton = document.getElementById('searchbtn');

    if (!dateInput || !currencySelect || !searchButton) {
      throw new Error('没有找到 BOC 查询表单。请确认当前页面是外汇牌价查询页并刷新后重试。');
    }
    if (!Array.from(currencySelect.options).some((option) => option.value === CURRENCY)) {
      throw new Error('页面上找不到“欧元”币种选项，BOC 页面结构可能已变化。');
    }

    setNativeValue(dateInput, date);
    setNativeValue(currencySelect, CURRENCY);
    dateInput.dispatchEvent(new Event('input', { bubbles: true }));
    dateInput.dispatchEvent(new Event('change', { bubbles: true }));
    currencySelect.dispatchEvent(new Event('change', { bubbles: true }));

    if (dateInput.value !== date || currencySelect.value !== CURRENCY) {
      throw new Error('查询日期或币种没有被页面接受。请刷新页面后重试。');
    }

    return searchButton;
  }

  async function queryDate(date) {
    const token = state.generation;
    state.status = 'waiting';
    state.activeDate = date;
    state.error = '';
    render();

    await delay(45);
    if (token !== state.generation) return;

    try {
      const searchButton = prepareQueryForm(date);
      searchButton.click();
    } catch (error) {
      if (token === state.generation) {
        setError(`无法提交查询：${errorMessage(error)}`);
      }
    }
  }

  function setError(message) {
    state.status = 'error';
    state.error = message;
    state.pauseRequested = false;
    render();
  }

  function markDateDoneWithRecord(date, record) {
    state.run.records = Logic.mergeRecord(state.run.records, record);
    state.run.emptyDates = state.run.emptyDates.filter((emptyDate) => emptyDate !== date);
    state.run.completedAt = null;
  }

  function markDateDoneWithoutData(date) {
    if (!state.run.emptyDates.includes(date)) state.run.emptyDates.push(date);
    state.run.emptyDates.sort();
    state.run.completedAt = null;
  }

  async function afterDateProcessed(token) {
    if (token !== state.generation) return;

    const next = nextPendingDate();
    if (!next) {
      state.activeDate = null;
      state.status = 'done';
      state.pauseRequested = false;
      state.run.completedAt = stamp();
      await persistRun();
      if (token !== state.generation) return;
      render();
      setNotice('本月的逐日采集已经完成，可以导出 CSV 或 Excel。', 'success');
      return;
    }

    if (state.pauseRequested) {
      state.status = 'paused';
      state.activeDate = null;
      state.pauseRequested = false;
      render();
      return;
    }

    state.activeDate = next;
    state.status = 'running';
    render();

    await delay(BUSY_DELAY_MS);
    if (token !== state.generation) return;
    if (state.pauseRequested) {
      state.status = 'paused';
      state.activeDate = null;
      state.pauseRequested = false;
      render();
      return;
    }
    await queryDate(next);
  }

  async function handleHookMessage(message) {
    if (!message || message.__bocFxHook !== 1) return;
    if (state.processing) return;
    if (!['running', 'waiting'].includes(state.status)) return;

    const date = state.activeDate;
    if (!date) return;

    const request = message.request || {};
    if (String(request.pjrq || '') !== date) return;
    if (request.pjname && !/欧元/.test(String(request.pjname))) {
      setError('查询币种不是欧元，已停止处理这次响应。');
      return;
    }

    state.processing = true;
    const token = state.generation;

    try {
      if (message.type === 'query-error') {
        setError(message.message || '银行请求失败。');
        return;
      }
      if (message.type !== 'query-response') return;

      if (message.httpStatus && (message.httpStatus < 200 || message.httpStatus >= 300)) {
        setError(`银行接口返回 HTTP ${message.httpStatus}。`);
        return;
      }
      if (message.parseError) {
        setError(message.parseError);
        return;
      }

      const response = message.response;
      const respBody = response && (response.respBody || response.respbody || response.body);
      if (!respBody || typeof respBody !== 'object') {
        setError('银行接口返回了无法识别的数据结构。');
        return;
      }

      const responseStatus = respBody.respStatus != null
        ? String(respBody.respStatus)
        : String(respBody.respstatus != null ? respBody.respstatus : '');
      if (responseStatus !== '00') {
        setError(`银行接口状态码 ${responseStatus || '未知'}，本次查询未成功。`);
        return;
      }

      const rows = Array.isArray(respBody.data) ? respBody.data : [];
      if (rows.length === 0) {
        markDateDoneWithoutData(date);
      } else {
        const record = Logic.pickLatestEuro(rows, date);
        if (!record) {
          setError('银行返回了数据，但没有找到欧元牌价；本次查询未写入结果。');
          return;
        }
        markDateDoneWithRecord(date, record);
      }

      await persistRun();
      if (token !== state.generation) return;

      state.activeDate = null;
      await afterDateProcessed(token);
    } catch (error) {
      if (token === state.generation) {
        setError(`处理查询结果时出错：${errorMessage(error)}`);
      }
    } finally {
      if (token === state.generation) state.processing = false;
    }
  }

  async function selectMonth(month, options) {
    if (!Logic.isMonthKey(month)) {
      setNotice('月份格式无效。', 'error');
      return;
    }
    if (isLocked()) return;

    const token = ++state.generation;
    state.month = month;
    state.days = Logic.allDays(month);
    state.activeDate = null;
    state.error = '';
    state.pauseRequested = false;
    state.processing = false;

    let rawRun = null;
    try {
      rawRun = await readRun(month);
    } catch (error) {
      if (token !== state.generation) return;
      setNotice(`读取本机缓存失败：${errorMessage(error)}`, 'error');
    }
    if (token !== state.generation) return;

    state.run = normalizeRun(rawRun, month);
    state.status = isComplete() ? 'done' : 'idle';
    state.ready = true;
    if (!options || options.silent !== true) UI.notice.hidden = true;
    render();
  }

  async function startOrResume() {
    if (!state.ready || !state.run) return;
    if (['running', 'waiting', 'done'].includes(state.status)) return;

    const next = nextPendingDate();
    if (!next) {
      state.status = 'done';
      render();
      return;
    }

    const token = ++state.generation;
    state.processing = false;
    state.status = 'running';
    state.activeDate = next;
    state.error = '';
    state.pauseRequested = false;
    state.run.startedAt = state.run.startedAt || stamp();
    state.run.completedAt = null;
    render();

    try {
      await persistRun();
    } catch (error) {
      if (token === state.generation) {
        setError(`写入本机缓存失败：${errorMessage(error)}`);
      }
      return;
    }
    if (token !== state.generation) return;
    if (state.pauseRequested) {
      state.status = 'paused';
      state.activeDate = null;
      state.pauseRequested = false;
      render();
      return;
    }
    await queryDate(next);
  }

  async function retryCurrent() {
    if (state.status !== 'error') return;
    const date = state.activeDate || nextPendingDate();
    if (!date) {
      state.status = 'idle';
      render();
      return;
    }

    const token = ++state.generation;
    state.processing = false;
    state.activeDate = date;
    state.error = '';
    state.pauseRequested = false;
    state.status = 'running';
    render();

    if (token !== state.generation) return;
    await queryDate(date);
  }

  async function handleStart() {
    if (!state.ready) return;
    if (state.status === 'error') {
      await retryCurrent();
      return;
    }
    await startOrResume();
  }

  function pause() {
    if (!['running', 'waiting'].includes(state.status) || state.pauseRequested) return;
    state.pauseRequested = true;
    render();
  }

  function stop() {
    if (!isLocked()) return;
    state.generation += 1;
    state.processing = false;
    state.status = isComplete() ? 'done' : 'idle';
    state.activeDate = null;
    state.error = '';
    state.pauseRequested = false;
    render();
    setNotice('已停止，已经采集的数据仍然保留。若验证码窗口还开着，请关闭它。', 'info');
  }

  function localMetadata() {
    return {
      month: state.month,
      monthLabel: Logic.monthLabel(state.month),
      currencyName: `${CURRENCY} (${Logic.CURRENCY_CODE})`,
      generatedAt: new Date(),
      sourceUrl: SOURCE_URL,
      emptyDates: state.run ? state.run.emptyDates : [],
    };
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    (document.body || document.documentElement).appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function exportCsv() {
    if (!state.run || state.run.records.length === 0) {
      setNotice('还没有可导出的牌价数据。', 'error');
      return;
    }
    const csv = Exporters.buildCsv(state.run.records);
    const filename = `${Exporters.fileStem(state.month)}.csv`;
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
    setNotice(`已生成 ${filename}。`, 'success');
  }

  function exportXlsx() {
    if (!state.run || state.run.records.length === 0) {
      setNotice('还没有可导出的牌价数据。', 'error');
      return;
    }
    const bytes = Exporters.buildXlsx(state.run.records, localMetadata());
    const filename = `${Exporters.fileStem(state.month)}.xlsx`;
    downloadBlob(
      new Blob([bytes], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      filename,
    );
    setNotice(`已生成 ${filename}。`, 'success');
  }

  async function clearMonth() {
    if (isLocked() || !state.run) return;
    const count = state.run.records.length + state.run.emptyDates.length;
    if (count === 0) return;
    const label = Logic.monthLabel(state.month);
    if (!window.confirm(`确定清空 ${label} 的采集结果吗？此操作不可恢复。`)) return;

    const token = ++state.generation;
    try {
      await removeRun(state.month);
    } catch (error) {
      if (token === state.generation) {
        setNotice(`清空失败：${errorMessage(error)}`, 'error');
      }
      return;
    }
    if (token !== state.generation) return;

    state.run = freshRun(state.month);
    state.status = 'idle';
    state.activeDate = null;
    state.error = '';
    state.pauseRequested = false;
    state.processing = false;
    render();
    setNotice(`已清空 ${label} 的采集结果。`, 'info');
  }

  function collapsePanel() {
    UI.panel.hidden = true;
    UI.fab.hidden = false;
  }

  function expandPanel() {
    UI.fab.hidden = true;
    UI.panel.hidden = false;
  }

  function runAction(action) {
    switch (action) {
      case 'start':
        void handleStart().catch((error) => setNotice(errorMessage(error), 'error'));
        break;
      case 'pause':
        pause();
        break;
      case 'stop':
        stop();
        break;
      case 'export-csv':
        exportCsv();
        break;
      case 'export-xlsx':
        exportXlsx();
        break;
      case 'clear':
        void clearMonth().catch((error) => setNotice(errorMessage(error), 'error'));
        break;
      case 'last-month':
        if (!isLocked()) {
          void selectMonth(Logic.previousMonthKey()).catch((error) => {
            setNotice(errorMessage(error), 'error');
          });
        }
        break;
      case 'collapse':
        collapsePanel();
        break;
      case 'expand':
        expandPanel();
        break;
      default:
        break;
    }
  }

  function bindEvents() {
    UI.shadow.addEventListener('click', (event) => {
      const element = event.target instanceof Element
        ? event.target.closest('[data-action]')
        : null;
      if (!element) return;
      runAction(element.dataset.action);
    });

    UI.month.addEventListener('change', () => {
      if (isLocked()) {
        UI.month.value = state.month;
        return;
      }
      const value = UI.month.value;
      if (!Logic.isMonthKey(value)) {
        UI.month.value = state.month;
        setNotice('请选择有效的月份。', 'error');
        return;
      }
      if (value !== state.month) {
        void selectMonth(value).catch((error) => setNotice(errorMessage(error), 'error'));
      }
    });

    UI.fab.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        expandPanel();
      }
    });

    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      void handleHookMessage(event.data).catch((error) => {
        if (state.status === 'waiting' || state.status === 'running') {
          setError(`处理银行响应时出错：${errorMessage(error)}`);
        }
      });
    });
  }

  async function init() {
    mountUi();
    bindEvents();
    render();

    const initialMonth = Logic.previousMonthKey();
    UI.month.value = initialMonth;
    try {
      await selectMonth(initialMonth);
    } catch (error) {
      state.ready = true;
      setNotice(`初始化失败：${errorMessage(error)}`, 'error');
      render();
    }
  }

  void init();
})();
