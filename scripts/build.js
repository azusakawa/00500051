#!/usr/bin/env node
// 產生「0050 / 0051 成分股 每股淨值與現價」靜態頁面 (index.html)
// 設計：兩檔 ETF 並排顯示，各最多顯示 10 檔股票，其餘內部滾動。
// 資料來源：
//   - 成分股與權重：etfinfo.tw（解析頁面內嵌 Nuxt/devalue payload）
//   - 收盤價、股價淨值比：TWSE 開放資料「個股日本益比、殖利率及股價淨值比」
//   - 每股淨值：TWSE 開放資料「上市公司資產負債表」之「每股參考淨值」（官方公布數值，非推算）
//
// 用法：node scripts/build.js

const fs = require('fs');
const path = require('path');

const REPO = '00500051';

const ETF_LIST = [
  { code: '0050', name: '元大臺灣50' },
  { code: '0051', name: '元大中型100' },
];

const NOTES = {
  '0050': '最近換股（2026-12-21）：台塑（1301）進、京元電子（2449）出。',
  '0051': '最近換股（2026-12-18～12-21，4 進 4 出）：新增 京元電子（2449）、冠西電（2466）、統一證（2855）、玉晶光（3406）；移出 台塑（1301）、志聖（2467）、沛爾*-創（6949）、聯友金屬-創（7610）。',
};

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
  'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
};

async function fetchText(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error('HTTP ' + res.status + ': ' + url);
  return res.text();
}

async function fetchJson(url) {
  return JSON.parse(await fetchText(url));
}

// 解析 etfinfo 頁面內嵌的 Nuxt (devalue) payload，取出持股陣列
function extractHoldings(html) {
  const scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  const payloadScript = scripts.find(s => s.includes('ShallowReactive'));
  if (!payloadScript) throw new Error('找不到 Nuxt payload');
  const parsed = JSON.parse(payloadScript.trim());

  // 持股陣列特徵：元素皆為整數參照，且參照指向含 code/name/weight 的物件
  let best = null, bestScore = 0;
  for (let i = 0; i < parsed.length; i++) {
    const el = parsed[i];
    if (!Array.isArray(el) || el.length < 20) continue;
    if (!el.every(x => Number.isInteger(x) && x >= 0 && x < parsed.length)) continue;
    let score = 0;
    for (const ref of el) {
      const obj = parsed[ref];
      if (obj && typeof obj === 'object' && 'code' in obj && 'weight' in obj && 'name' in obj) score++;
    }
    if (score / el.length > 0.9 && score > bestScore) { best = el; bestScore = score; }
  }
  if (!best) throw new Error('找不到持股陣列');

  const holdings = [];
  for (const ref of best) {
    const obj = parsed[ref];
    if (obj && typeof obj === 'object' && 'code' in obj) {
      holdings.push({
        code: String(parsed[obj.code]),
        name: parsed[obj.name],
        weight: parsed[obj.weight],
        shares: parsed[obj.shares],
      });
    }
  }
  return holdings;
}

// 取近 10 日內最新且有資料的 TWSE 日行情（日本益比、殖利率及股價淨值比）
async function getTwseData() {
  const now = new Date();
  for (let d = 0; d < 10; d++) {
    const dt = new Date(now.getTime() - d * 86400000);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    const dateStr = y + m + dd;
    try {
      const json = await fetchJson('https://www.twse.com.tw/exchangeReport/BWIBBU_d?response=json&date=' + dateStr + '&selectType=ALL');
      if (Array.isArray(json.data) && json.data.length > 100) {
        const map = {};
        for (const row of json.data) {
          map[row[0]] = { close: parseFloat(String(row[2]).replace(/,/g, '')), pb: parseFloat(row[6]) };
        }
        return { dateStr: y + '-' + m + '-' + dd, map };
      }
    } catch (e) { /* 該日無資料，尝试更早日期 */ }
  }
  throw new Error('近 10 日無 TWSE 資料');
}

// 取官方每股淨值：TWSE 開放資料「上市公司資產負債表」（各產業分類端點）之「每股參考淨值」
// 端點回傳最新一期已申報財報（目前為 115 年第 3 季），含官方公布之每股參考淨值
const NAV_ENDPOINTS = [
  't187ap07_L_ci',   // 一般業
  't187ap07_L_basi', // 金融業
  't187ap07_L_bd',   // 證券期貨業
  't187ap07_L_fh',   // 金控業
  't187ap07_L_ins',  // 保險業
  't187ap07_L_mim',  // 異業
];

async function getOfficialNav() {
  const map = {};
  let period = null;
  for (const ep of NAV_ENDPOINTS) {
    const arr = await fetchJson('https://openapi.twse.com.tw/v1/opendata/' + ep);
    for (const rec of arr) {
      const code = rec['公司代號'];
      const nav = parseFloat(rec['每股參考淨值']);
      if (!isNaN(nav)) {
        map[code] = nav;
        period = { year: rec['年度'], season: rec['季別'] };
      }
    }
  }
  return { map, period };
}

// ── 市值前 100 名（上市＋上櫃）資料 ──────────────────────────────

// 上市（TWSE）股票基本資料：已發行股數與公司簡稱
// openapi「上市公司基本資料」（t187ap03_L），股數單位：股
async function getListedShares() {
  const arr = await fetchJson('https://openapi.twse.com.tw/v1/opendata/t187ap03_L');
  const map = {};
  for (const rec of arr) {
    const code = rec['公司代號'];
    const shares = parseInt(String(rec['已發行普通股數或TDR原股發行股數'] || '').replace(/,/g, ''), 10);
    if (code && !isNaN(shares)) {
      map[code] = { shares, name: rec['公司簡稱'] || rec['公司名稱'] };
    }
  }
  return map;
}

// 上櫃（TPEx）每日市場資訊：收盤價與市值
// tpex_daily_market_value：MarketValue 單位為「百萬元」，換算為「億元」需除以 100
async function getOtcMarketData() {
  const arr = await fetchJson('https://www.tpex.org.tw/openapi/v1/tpex_daily_market_value');
  const map = {};
  for (const rec of arr) {
    const code = rec.SecuritiesCompanyCode;
    const close = parseFloat(rec.ClosePrice);
    const marketValueYi = parseFloat(rec.MarketValue) / 100; // 百萬元 → 億元
    if (code && !isNaN(close)) {
      map[code] = { close, marketValueYi, name: rec.CompanyName };
    }
  }
  return map;
}

// 上櫃（TPEx）股價淨值比：tpex_mainboard_peratio_analysis 之 PriceBookRatio
async function getOtcPb() {
  const arr = await fetchJson('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis');
  const map = {};
  for (const rec of arr) {
    const code = rec.SecuritiesCompanyCode;
    const pb = parseFloat(rec.PriceBookRatio);
    if (code && !isNaN(pb)) map[code] = pb;
  }
  return map;
}

// 上櫃（TPEx）每股淨值：公開資訊觀測測「上櫃公司資產負債表」（各產業分類端點）之「每股參考淨值」
// 注意：各端點欄位命名不一致（部分用中文「公司代號」、部分用英文 SecuritiesCompanyCode），解析時兩者都取
const OTC_NAV_ENDPOINTS = [
  'mopsfin_t187ap07_O_ci',   // 一般業
  'mopsfin_t187ap07_O_basi', // 金融業
  'mopsfin_t187ap07_O_bd',   // 證券期貨業
  'mopsfin_t187ap07_O_fh',   // 金控業
  'mopsfin_t187ap07_O_ins',  // 保險業
  'mopsfin_t187ap07_O_mim',  // 異業
];

async function getOtcNav() {
  const map = {};
  let period = null;
  for (const ep of OTC_NAV_ENDPOINTS) {
    const arr = await fetchJson('https://www.tpex.org.tw/openapi/v1/' + ep);
    for (const rec of arr) {
      const code = rec['公司代號'] || rec.SecuritiesCompanyCode;
      const nav = parseFloat(rec['每股參考淨值']);
      if (code && !isNaN(nav)) {
        map[code] = nav;
        period = { year: rec['年度'] || rec.Year, season: rec['季別'] || rec.Season };
      }
    }
  }
  return { map, period };
}

// ── 歷史數據（每日 P/B 快照）──
// 保存於 data/history.json，結構：{ "YYYY-MM-DD": { "代號": pb } }。
// 每次執行時更新當日快照，並記錄「近三個月內曾一度 P/B < 1」的股票比例。
const HISTORY_PATH = path.join(__dirname, '..', 'data', 'history.json');
const HISTORY_WINDOW_DAYS = 92; // 近三個月（約 92 天）

function loadHistory() {
  try {
    const raw = fs.readFileSync(HISTORY_PATH, 'utf8');
    const h = JSON.parse(raw);
    return (h && typeof h === 'object' && !Array.isArray(h)) ? h : {};
  } catch (e) {
    return {};
  }
}

function saveHistory(history) {
  const dir = path.dirname(HISTORY_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(history, null, 0), 'utf8');
}

// 更新歷史：以日期為鍵，存入當日所有股票的 P/B（上市＋上櫃聯集）
function updateHistory(history, dateStr, twseMap, otcPb) {
  const snapshot = {};
  for (const [code, info] of Object.entries(twseMap)) {
    if (info.pb !== null && !isNaN(info.pb)) snapshot[code] = info.pb;
  }
  for (const [code, pb] of Object.entries(otcPb)) {
    if (pb !== null && !isNaN(pb)) snapshot[code] = pb;
  }
  history[dateStr] = snapshot;
  return history;
}

function formatTaipei(iso) {
  const d = new Date(iso);
  const t = new Date(d.getTime() + 8 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return t.getUTCFullYear() + '-' + p(t.getUTCMonth() + 1) + '-' + p(t.getUTCDate()) + ' ' + p(t.getUTCHours()) + ':' + p(t.getUTCMinutes());
}

function generateHtml(data) {
  const dataJson = JSON.stringify(data);
  const updatedAt = formatTaipei(data.generatedAt);
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>0050 / 0051 成分股｜每股淨值與現價</title>
<style>
  :root {
    --bg:#f6f7f9; --card:#ffffff; --text:#1c2733; --muted:#6b7684;
    --border:#e3e8ee; --accent:#0b6bcb; --accent-soft:#e8f1fb; --th-bg:#f0f3f7; --hover:#f5f8fb;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg:#101418; --card:#1a2026; --text:#e8edf2; --muted:#9aa5b1;
      --border:#2a323b; --accent:#4da3ff; --accent-soft:#16283a; --th-bg:#222a33; --hover:#202830;
    }
  }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--text);
    font-family:-apple-system,"Segoe UI","Microsoft JhengHei",Roboto,"Noto Sans TC",sans-serif; line-height:1.5; }
  .wrap { max-width:1200px; margin:0 auto; padding:24px 16px 48px; }
  header h1 { font-size:1.4rem; margin:0 0 4px; }
  header p { color:var(--muted); margin:0 0 20px; font-size:0.9rem; }
  header .meta { font-size:0.85rem; margin:0 0 12px; }
  header .meta strong { color:var(--text); }
  .panels { display:grid; grid-template-columns:1fr 1fr; gap:16px; align-items:start; }
  @media (max-width:820px) { .panels { grid-template-columns:1fr; } }
  .panel { background:var(--card); border:1px solid var(--border); border-radius:12px; overflow:hidden; }
  .panel-head { padding:12px 16px; border-bottom:1px solid var(--border);
    display:flex; justify-content:space-between; align-items:baseline; gap:8px; }
  .panel-title { font-size:1.05rem; font-weight:700; }
  .panel-title .code { color:var(--accent); }
  .panel-sub { color:var(--muted); font-size:0.78rem; text-align:right; }
  .panel-stat { padding:8px 16px; border-bottom:1px solid var(--border); background:var(--accent-soft);
    display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:0.85rem; }
  .panel-stat .label { color:var(--muted); }
  .panel-stat .value { font-weight:700; color:var(--accent); font-variant-numeric:tabular-nums; }
  .view-switch { display:flex; gap:4px; width:max-content; max-width:100%; margin:0 0 16px; padding:4px;
    background:var(--th-bg); border:1px solid var(--border); border-radius:12px; }
  .view-btn { appearance:none; border:1px solid transparent; background:transparent; color:var(--muted);
    padding:8px 18px; border-radius:9px; font-size:0.9rem; font-weight:600; font-family:inherit; cursor:pointer;
    transition:background .15s,color .15s; }
  .view-btn:hover { color:var(--text); }
  .view-btn.active { background:var(--card); color:var(--accent); border-color:var(--border);
    box-shadow:0 1px 3px rgba(0,0,0,.12); }
  .scroll { overflow-y:auto; }
  table { width:100%; border-collapse:collapse; font-size:0.88rem; }
  th,td { padding:8px 12px; text-align:right; white-space:nowrap; }
  th:nth-child(2),td:nth-child(2),th:nth-child(3),td:nth-child(3) { text-align:left; }
  thead th { background:var(--th-bg); position:sticky; top:0; z-index:2;
    font-weight:600; font-size:0.8rem; color:var(--muted); }
  tbody tr:nth-child(even) { background:color-mix(in srgb, var(--th-bg) 45%, transparent); }
  tbody tr:hover { background:var(--hover); }
  td.num { font-variant-numeric:tabular-nums; }
  .notes { margin-top:20px; background:var(--card); border:1px solid var(--border);
    border-radius:12px; padding:14px 18px; font-size:0.85rem; color:var(--muted); }
  .notes h2 { font-size:0.95rem; color:var(--text); margin:0 0 8px; }
  .notes ul { margin:0; padding-left:20px; }
  .notes li { margin-bottom:5px; }
  footer { margin-top:20px; color:var(--muted); font-size:0.78rem; text-align:center; }
  a { color:var(--accent); }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1 id="pageTitle">0050 / 0051 成分股：每股淨值與現價</h1>
    <p class="meta">資料日期：<strong>${data.twseDate}</strong>｜更新時間：<strong>${updatedAt}</strong>（台北時間）</p>
    <p id="pageDesc">每股淨值為 TWSE 開放資料「上市公司資產負債表」公布之「每股參考淨值」${data.navPeriod ? '（' + data.navPeriod + '財報期）' : ''}，非推算值。每個清單最多顯示 10 檔，其餘可卷動檢視。「低於淨值比例」指股價淨值比 &lt; 1（股價低於每股淨值）的成分股占比。</p>
  </header>
  <div class="view-switch" role="tablist" aria-label="資料視圖">
    <button type="button" class="view-btn active" data-view="etf" role="tab" aria-selected="true">0050 / 0051 成分股</button>
    <button type="button" class="view-btn" data-view="mc" role="tab" aria-selected="false">市值前 100 名</button>
    <button type="button" class="view-btn" data-view="history" role="tab" aria-selected="false">歷史低淨值比</button>
  </div>
  <div id="view-etf" role="tabpanel">
    <div class="panels">
      <div class="panel" id="panel-0050"></div>
      <div class="panel" id="panel-0051"></div>
    </div>
    <div class="notes" id="notes"></div>
  </div>
  <div id="view-mc" role="tabpanel" hidden>
    <div class="panels">
      <div class="panel" id="panel-mc-listed"></div>
      <div class="panel" id="panel-mc-otc"></div>
    </div>
    <div class="notes" id="mc-notes"></div>
  </div>
  <div id="view-history" role="tabpanel" hidden>
    <div class="notes" id="history-notes"></div>
  </div>
  <footer>資料來源：TWSE 開放資料、TPEx、etfinfo.tw｜本頁由 <a href="https://github.com/azusakawa/${REPO}">azusakawa/${REPO}</a> 自動產生<br>© <span id="year"></span> azusakawa</footer>
</div>
<script>
const DATA = ${dataJson};

function fmt(n, digits) {
  if (n === null || n === undefined || isNaN(n)) return '—';
  return n.toLocaleString('zh-TW', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

const COLS = ['#', '代號', '名稱', '權重(%)', '現價(元)', '股價淨值比', '每股淨值(元)'];
const MC_COLS = ['#', '代號', '名稱', '市值(億元)', '現價(元)', '股價淨值比', '每股淨值(元)'];

// 建立「panel-head + panel-stat + 可卷動表格」，並限制可視高度為「表頭 + 10 列」，其餘內部滾動。
// titleCode 給定時以 accent 色呈現（ETF 視圖用），否則純文字（市值視圖用）。
function buildPanel(panelId, titleCode, titleText, subText, cols, rows, belowBook) {
  const panel = document.getElementById(panelId);
  panel.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'panel-head';
  const title = document.createElement('div');
  title.className = 'panel-title';
  if (titleCode) {
    const codeSpan = document.createElement('span');
    codeSpan.className = 'code';
    codeSpan.textContent = titleCode;
    title.appendChild(codeSpan);
    title.appendChild(document.createTextNode(' ' + titleText));
  } else {
    title.textContent = titleText;
  }
  const sub = document.createElement('div');
  sub.className = 'panel-sub';
  sub.textContent = subText;
  head.appendChild(title);
  head.appendChild(sub);
  panel.appendChild(head);

  // 低於淨值比例（股價淨值比 < 1）
  const stat = document.createElement('div');
  stat.className = 'panel-stat';
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = '低於淨值比例（P/B < 1）';
  const value = document.createElement('span');
  value.className = 'value';
  const pct = belowBook.total ? (belowBook.count / belowBook.total * 100).toFixed(1) : '0.0';
  value.textContent = belowBook.count + '/' + belowBook.total + '（' + pct + '%）';
  stat.appendChild(label);
  stat.appendChild(value);
  panel.appendChild(stat);

  const scroll = document.createElement('div');
  scroll.className = 'scroll';
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  for (const label of cols) {
    const th = document.createElement('th');
    th.textContent = label;
    htr.appendChild(th);
  }
  thead.appendChild(htr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  for (const cells of rows) {
    const tr = document.createElement('tr');
    cells.forEach((txt, ci) => {
      const td = document.createElement('td');
      td.textContent = txt;
      if (ci >= 3) td.className = 'num';
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  scroll.appendChild(table);
  panel.appendChild(scroll);

  const rowH = tbody.querySelector('tr') ? tbody.querySelector('tr').offsetHeight : 34;
  scroll.style.maxHeight = (thead.offsetHeight + 10 * rowH) + 'px';
}

// rows：[[# ,代號,名稱,市值/權重,現價,股價淨值比,每股淨值], ...]，數值欄已格式化
function belowBookOf(stocks) {
  return { count: stocks.filter(s => s.pb !== null && s.pb < 1).length, total: stocks.length };
}

function renderPanel(code) {
  const etf = DATA.etfs[code];
  const top10 = etf.stocks.slice(0, 10).reduce((s, x) => s + x.weight, 0);
  const rows = etf.stocks.map((r, i) => [
    String(i + 1), r.code, r.name,
    fmt(r.weight, 2), fmt(r.close, 2), fmt(r.pb, 2), fmt(r.nav, 2),
  ]);
  buildPanel('panel-' + code, code, etf.name,
    etf.stocks.length + ' 檔股票｜前十大 ' + fmt(top10, 2) + '%',
    COLS, rows, etf.belowBook);
}

function renderMcPanel(key) {
  const stocks = DATA.marketCap[key];
  const titleText = key === 'listed' ? '上市（TWSE）市值前 100 名' : '上櫃（TPEx）市值前 100 名';
  const totalCap = stocks.reduce((s, x) => s + x.cap, 0);
  const rows = stocks.map((r, i) => [
    String(i + 1), r.code, r.name,
    fmt(r.cap, 2), fmt(r.close, 2), fmt(r.pb, 2), fmt(r.nav, 2),
  ]);
  buildPanel('panel-mc-' + key, null, titleText,
    stocks.length + ' 檔股票｜市值合計 ' + fmt(totalCap, 0) + ' 億元',
    MC_COLS, rows, belowBookOf(stocks));
}

function renderNotes() {
  const notes = document.getElementById('notes');
  notes.innerHTML = '';
  const h = document.createElement('h2');
  h.textContent = '備註';
  notes.appendChild(h);
  const ul = document.createElement('ul');
  for (const code of Object.keys(DATA.etfs)) {
    const etf = DATA.etfs[code];
    if (etf.note) {
      const li = document.createElement('li');
      li.textContent = code + '：' + etf.note;
      ul.appendChild(li);
    }
    if (etf.futures.length) {
      const li = document.createElement('li');
      li.textContent = code + ' 另持有期貨：' + etf.futures.map(f => f.name + '（' + fmt(f.weight, 2) + '%）').join('、') + '，不適用每股淨值。';
      ul.appendChild(li);
    }
    if (etf.missing.length) {
      const li = document.createElement('li');
      li.textContent = code + ' 無法取得 TWSE 資料：' + etf.missing.map(m => m.code + ' ' + m.name).join('、') + '。';
      ul.appendChild(li);
    }
  }
  const li = document.createElement('li');
  li.textContent = '收盤價與股價淨值比取自 TWSE（' + DATA.twseDate + '）；每股淨值為 TWSE 上市公司資產負債表公布之「每股參考淨值」' + (DATA.navPeriod ? '（' + DATA.navPeriod + '財報期）' : '') + '。';
  ul.appendChild(li);
  notes.appendChild(ul);
}

function renderMcNotes() {
  const notes = document.getElementById('mc-notes');
  notes.innerHTML = '';
  const h = document.createElement('h2');
  h.textContent = '備註';
  notes.appendChild(h);
  const ul = document.createElement('ul');
  const li1 = document.createElement('li');
  li1.textContent = '上市（TWSE）：市值 = 已發行普通股數 × 現價；收盤價與股價淨值比取自 TWSE 日行情（' + DATA.twseDate + '）；每股淨值為 TWSE「上市公司資產負債表」公布之「每股參考淨值」' + (DATA.navPeriod ? '（' + DATA.navPeriod + '財報期）' : '') + '。';
  ul.appendChild(li1);
  const li2 = document.createElement('li');
  li2.textContent = '上櫃（TPEx）：收盤價與市值取自 TPEx 每日市場資訊；股價淨值比取自 TPEx「股價淨值比分析」；每股淨值為 TPEx「上櫃公司資產負債表」公布之「每股參考淨值」' + (DATA.otcNavPeriod ? '（' + DATA.otcNavPeriod + '財報期）' : '') + '。';
  ul.appendChild(li2);
  notes.appendChild(ul);
}

// 歷史低淨值比：近三個月每日各面板「P/B < 1」的股票比例
const HISTORY_PANELS = [
  { key: '0050', label: '0050' },
  { key: '0051', label: '0051' },
  { key: 'listed', label: '上市前100' },
  { key: 'otc', label: '上櫃前100' },
];

function renderHistory() {
  const box = document.getElementById('history-notes');
  box.innerHTML = '';
  const h = document.createElement('h2');
  h.textContent = '歷史低淨值比（近三個月）';
  box.appendChild(h);

  const intro = document.createElement('p');
  intro.style.margin = '0 0 12px';
  intro.style.color = 'var(--muted)';
  intro.style.fontSize = '0.85rem';
  const days = DATA.historyDays || 0;
  intro.textContent = '記錄自開始保存以來的每日股價淨值比，統計各面板「P/B < 1（股價低於每股淨值）」的股票占比。目前已保存 ' + days + ' 個交易日。';
  box.appendChild(intro);

  const scroll = document.createElement('div');
  scroll.className = 'scroll';
  scroll.style.maxHeight = '420px';

  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  for (const p of [{ key: 'date', label: '日期' }].concat(HISTORY_PANELS)) {
    const th = document.createElement('th');
    th.textContent = p.label;
    th.style.textAlign = p.key === 'date' ? 'left' : 'right';
    htr.appendChild(th);
  }
  thead.appendChild(htr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  const dates = Object.keys(DATA.dailyStats).sort().reverse();
  for (const date of dates) {
    const tr = document.createElement('tr');
    const tdDate = document.createElement('td');
    tdDate.textContent = date;
    tdDate.style.textAlign = 'left';
    tr.appendChild(tdDate);
    for (const p of HISTORY_PANELS) {
      const stat = DATA.dailyStats[date][p.key];
      const td = document.createElement('td');
      td.className = 'num';
      td.style.textAlign = 'right';
      td.textContent = stat ? stat.pct.toFixed(2) + '%' : '—';
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  scroll.appendChild(table);
  box.appendChild(scroll);

  const note = document.createElement('p');
  note.style.margin = '12px 0 0';
  note.style.color = 'var(--muted)';
  note.style.fontSize = '0.78rem';
  note.textContent = '數據來源：TWSE 日行情（股價淨值比）與 TPEx 股價淨值比分析，每日更新。面板股票清單以目前成分為準。';
  box.appendChild(note);
}

// ── 視圖切換 ──
const VIEW_META = {
  etf: {
    title: '0050 / 0051 成分股：每股淨值與現價',
    desc: '每股淨值為 TWSE 開放資料「上市公司資產負債表」公布之「每股參考淨值」' + (DATA.navPeriod ? '（' + DATA.navPeriod + '財報期）' : '') + '，非推算值。每個清單最多顯示 10 檔，其餘可卷動檢視。「低於淨值比例」指股價淨值比 < 1（股價低於每股淨值）的成分股占比。',
  },
  mc: {
    title: '上市上櫃市值前 100 名：市值、現價與每股淨值',
    desc: '上市（TWSE）市值 = 已發行普通股數 × 現價；上櫃（TPEx）市值取自交易所每日市場資訊。市值單位為億元。「低於淨值比例」指股價淨值比 < 1（股價低於每股淨值）的股票占比。每個清單內部可卷動檢視全部 100 檔。',
  },
  history: {
    title: '歷史低淨值比：每日 P/B < 1 的股票比例（近三個月）',
    desc: '統計各面板成分股在該日「P/B < 1（股價低於每股淨值）」的占比。數據每日更新，顯示近三個月所有交易日。',
  },
};

function switchView(name) {
  document.getElementById('view-etf').hidden = name !== 'etf';
  document.getElementById('view-mc').hidden = name !== 'mc';
  document.getElementById('view-history').hidden = name !== 'history';
  for (const btn of document.querySelectorAll('.view-btn')) {
    const on = btn.dataset.view === name;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  }
  document.getElementById('pageTitle').textContent = VIEW_META[name].title;
  document.getElementById('pageDesc').textContent = VIEW_META[name].desc;
  // 表格列高需在visibility下量測（hidden 時 offsetHeight 為 0），故切換後重新渲染該視圖
  if (name === 'etf') {
    renderPanel('0050');
    renderPanel('0051');
  } else if (name === 'mc') {
    renderMcPanel('listed');
    renderMcPanel('otc');
  } else if (name === 'history') {
    renderHistory();
  }
}

for (const btn of document.querySelectorAll('.view-btn')) {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
}

renderNotes();
renderMcNotes();
switchView('etf');
document.getElementById('year').textContent = new Date().getFullYear();
</script>
</body>
</html>`;
}

// 組成「市值前 100 名」資料：上市（TWSE）與上櫃（TPEx）各取市值最高前 100 名。
// 上市市值 = 已發行股數 × 收盤價（元 → 億元）；上櫃市值由交易所直接提供（百萬元 → 億元）。
function buildMarketCap(twse, navData, shares, otcMv, otcPb, otcNav) {
  const listed = [];
  for (const [code, info] of Object.entries(shares)) {
    const tw = twse.map[code];
    if (!tw) continue; // 無收盤價者不計
    listed.push({
      code, name: info.name,
      close: tw.close,
      pb: isNaN(tw.pb) ? null : tw.pb,
      nav: navData.map[code] !== undefined ? navData.map[code] : null,
      cap: Math.round(info.shares * tw.close / 1e8 * 100) / 100,
    });
  }
  listed.sort((a, b) => b.cap - a.cap);

  const otc = [];
  for (const [code, info] of Object.entries(otcMv)) {
    otc.push({
      code, name: info.name,
      close: info.close,
      pb: otcPb[code] !== undefined ? otcPb[code] : null,
      nav: otcNav.map[code] !== undefined ? otcNav.map[code] : null,
      cap: Math.round(info.marketValueYi * 100) / 100,
    });
  }
  otc.sort((a, b) => b.cap - a.cap);

  return { listed: listed.slice(0, 100), otc: otc.slice(0, 100) };
}

async function main() {
  const twse = await getTwseData();
  console.log('TWSE 資料日期: ' + twse.dateStr);

  const navData = await getOfficialNav();
  console.log('官方每股淨值: ' + Object.keys(navData.map).length + ' 家公司' +
    (navData.period ? '（' + navData.period.year + ' 年第 ' + navData.period.season + ' 季）' : ''));

  const etfs = {};
  for (const etf of ETF_LIST) {
    const html = await fetchText('https://www.etfinfo.tw/etf/' + etf.code + '/holdings');
    const holdings = extractHoldings(html);
    const stocks = [], futures = [], missing = [];
    for (const h of holdings) {
      if (/^\d{4}$/.test(h.code)) {
        const tw = twse.map[h.code];
        if (tw) {
          stocks.push({
            code: h.code, name: h.name, weight: h.weight,
            close: tw.close, pb: tw.pb,
            nav: navData.map[h.code] !== undefined ? navData.map[h.code] : null,
          });
        } else {
          missing.push({ code: h.code, name: h.name });
        }
      } else {
        futures.push({ code: h.code, name: h.name, weight: h.weight });
      }
    }
    stocks.sort((a, b) => b.weight - a.weight);
    const belowBook = { count: stocks.filter(s => s.pb !== null && s.pb < 1).length, total: stocks.length };
    const noNav = stocks.filter(s => s.nav === null).map(s => s.code + ' ' + s.name);
    etfs[etf.code] = { name: etf.name, stocks, futures, missing, note: NOTES[etf.code] || '', belowBook };
    console.log(etf.code + ' ' + etf.name + ': ' + stocks.length + ' 檔股票, ' + futures.length + ' 檔期貨, ' + missing.length + ' 檔缺資料, 低於淨值 ' + belowBook.count + '/' + belowBook.total);
    if (missing.length) console.log('  缺資料: ' + missing.map(m => m.code + m.name).join(', '));
    if (noNav.length) console.log('  無官方每股淨值: ' + noNav.join(', '));
  }

  const shares = await getListedShares();
  const otcMv = await getOtcMarketData();
  const otcPb = await getOtcPb();
  const otcNav = await getOtcNav();
  const marketCap = buildMarketCap(twse, navData, shares, otcMv, otcPb, otcNav);
  console.log('市值前 100 名: 上市 ' + marketCap.listed.length + ' 檔, 上櫃 ' + marketCap.otc.length + ' 檔');

  // 更新歷史數據（当日 P/B 快照），並計算「每日各面板 P/B < 1 的股票比例」
  const history = loadHistory();
  updateHistory(history, twse.dateStr, twse.map, otcPb);
  saveHistory(history);

  // 每日統計：對歷史數據中的每個日期（近三個月），計算各面板「P/B < 1」的股票比例。
  // 面板股票清單以「目前」成分為準（0050/0051 目前持股、市值前 100 名目前清單）。
  const PANELS = [
    { key: '0050', codes: new Set(etfs['0050'].stocks.map(s => s.code)) },
    { key: '0051', codes: new Set(etfs['0051'].stocks.map(s => s.code)) },
    { key: 'listed', codes: new Set(marketCap.listed.map(s => s.code)) },
    { key: 'otc', codes: new Set(marketCap.otc.map(s => s.code)) },
  ];
  const cutoff = new Date(Date.now() - HISTORY_WINDOW_DAYS * 86400000);
  const p2 = (n) => String(n).padStart(2, '0');
  const cutoffStr = cutoff.getFullYear() + '-' + p2(cutoff.getMonth() + 1) + '-' + p2(cutoff.getDate());

  const dailyStats = {};
  const dates = Object.keys(history).filter(d => d >= cutoffStr).sort().reverse();
  for (const date of dates) {
    dailyStats[date] = {};
    for (const panel of PANELS) {
      let count = 0, total = 0;
      for (const code of panel.codes) {
        const pb = history[date][code];
        if (pb !== undefined) {
          total++;
          if (pb < 1) count++;
        }
      }
      dailyStats[date][panel.key] = { count, total, pct: total ? Math.round(count / total * 10000) / 100 : 0 };
    }
  }
  console.log('每日統計（近三個月）: ' + dates.length + ' 個交易日');

  const data = {
    twseDate: twse.dateStr,
    navPeriod: navData.period ? navData.period.year + '年第' + navData.period.season + '季' : null,
    otcNavPeriod: otcNav.period && otcNav.period.year ? otcNav.period.year + '年第' + otcNav.period.season + '季' : null,
    generatedAt: new Date().toISOString(),
    etfs,
    marketCap,
    dailyStats,
    historyDays: Object.keys(history).length,
  };

  const html = generateHtml(data);
  const outPath = path.join(__dirname, '..', 'index.html');
  fs.writeFileSync(outPath, html, 'utf8');
  console.log('已產生 ' + outPath + ' (' + (html.length / 1024).toFixed(1) + ' KB)');
}

main().catch(e => { console.error(e); process.exit(1); });