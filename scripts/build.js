#!/usr/bin/env node
// 產生「台股 ETF 成分股 每股淨值與現價」靜態頁面 (index.html)
// 資料來源：
//   - 成分股與權重：etfinfo.tw（解析頁面內嵌 Nuxt/devalue payload）
//   - 收盤價、股價淨值比：TWSE 開放資料「個股日本益比、殖利率及股價淨值比」
// 每股淨值 = 收盤價 ÷ 股價淨值比（推算值）
//
// 用法：node scripts/build.js

const fs = require('fs');
const path = require('path');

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

function generateHtml(data) {
  const dataJson = JSON.stringify(data);
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>台股 ETF 成分股｜每股淨值與現價</title>
<style>
  :root {
    --bg: #f6f7f9; --card: #ffffff; --text: #1c2733; --muted: #6b7684;
    --border: #e3e8ee; --accent: #0b6bcb; --accent-soft: #e8f1fb;
    --th-bg: #f0f3f7; --hover: #f5f8fb;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #101418; --card: #1a2026; --text: #e8edf2; --muted: #9aa5b1;
      --border: #2a323b; --accent: #4da3ff; --accent-soft: #16283c;
      --th-bg: #222a33; --hover: #202830;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--text);
    font-family: -apple-system, "Segoe UI", "Microsoft JhengHei", Roboto, "Noto Sans TC", sans-serif;
    line-height: 1.6;
  }
  .wrap { max-width: 960px; margin: 0 auto; padding: 24px 16px 64px; }
  header h1 { font-size: 1.5rem; margin: 0 0 4px; }
  header p { color: var(--muted); margin: 0 0 20px; font-size: 0.92rem; }
  .tabs { display: flex; gap: 8px; margin-bottom: 16px; flex-wrap: wrap; }
  .tabs button {
    padding: 8px 16px; border: 1px solid var(--border); border-radius: 8px;
    background: var(--card); color: var(--text); cursor: pointer; font-size: 0.95rem;
    font-family: inherit;
  }
  .tabs button.active { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
  .meta { color: var(--muted); font-size: 0.88rem; margin-bottom: 12px; }
  .stats { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
  .stat {
    background: var(--card); border: 1px solid var(--border); border-radius: 10px;
    padding: 10px 14px; flex: 1; min-width: 140px;
  }
  .stat .label { color: var(--muted); font-size: 0.8rem; }
  .stat .value { font-size: 1.15rem; font-weight: 700; }
  .search-row { margin-bottom: 12px; }
  #search {
    width: 100%; padding: 10px 14px; border: 1px solid var(--border); border-radius: 8px;
    background: var(--card); color: var(--text); font-size: 0.95rem; font-family: inherit;
  }
  .table-wrap { overflow-x: auto; background: var(--card); border: 1px solid var(--border); border-radius: 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 0.92rem; }
  th, td { padding: 8px 12px; text-align: right; white-space: nowrap; }
  th:nth-child(2), td:nth-child(2), th:nth-child(3), td:nth-child(3) { text-align: left; }
  thead th {
    background: var(--th-bg); position: sticky; top: 0; cursor: pointer;
    user-select: none; font-weight: 600;
  }
  thead th:hover { background: var(--accent-soft); }
  tbody tr:nth-child(even) { background: color-mix(in srgb, var(--th-bg) 40%, transparent); }
  tbody tr:hover { background: var(--hover); }
  td.num { font-variant-numeric: tabular-nums; }
  .arrow { font-size: 0.75rem; color: var(--accent); }
  .notes {
    margin-top: 24px; background: var(--card); border: 1px solid var(--border);
    border-radius: 10px; padding: 16px 20px; font-size: 0.9rem; color: var(--muted);
  }
  .notes h2 { font-size: 1rem; color: var(--text); margin: 0 0 8px; }
  .notes li { margin-bottom: 6px; }
  footer { margin-top: 24px; color: var(--muted); font-size: 0.8rem; text-align: center; }
  a { color: var(--accent); }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>台股 ETF 成分股：每股淨值與現價</h1>
    <p>每股淨值 = 收盤價 ÷ 股價淨值比（TWSE 資料推算），非公司正式公告之每股淨值。</p>
  </header>
  <div class="tabs" id="tabs"></div>
  <div class="meta" id="meta"></div>
  <div class="stats" id="stats"></div>
  <div class="search-row"><input id="search" type="search" placeholder="搜尋代號或名稱…"></div>
  <div class="table-wrap">
    <table>
      <thead id="thead"></thead>
      <tbody id="tbody"></tbody>
    </table>
  </div>
  <div class="notes" id="notes"></div>
  <footer>資料來源：TWSE 開放資料、etfinfo.tw ｜ 本頁由 <a href="https://github.com/azusakawa/tw-etf-nav">azusakawa/tw-etf-nav</a> 自動產生</footer>
</div>
<script>
const DATA = ${dataJson};

const COLUMNS = [
  { key: 'rank', label: '#', type: 'rank' },
  { key: 'code', label: '代號', type: 'text' },
  { key: 'name', label: '名稱', type: 'text' },
  { key: 'weight', label: '權重(%)', type: 'num' },
  { key: 'close', label: '現價(元)', type: 'num' },
  { key: 'pb', label: '股價淨值比', type: 'num' },
  { key: 'nav', label: '每股淨值(元)', type: 'num' },
];

let currentEtf = Object.keys(DATA.etfs)[0];
let sortKey = 'weight';
let sortDir = -1;
let searchTerm = '';

function fmt(n, digits) {
  if (n === null || n === undefined || isNaN(n)) return '—';
  return n.toLocaleString('zh-TW', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function renderTabs() {
  const tabs = document.getElementById('tabs');
  tabs.innerHTML = '';
  for (const code of Object.keys(DATA.etfs)) {
    const etf = DATA.etfs[code];
    const btn = document.createElement('button');
    btn.textContent = code + ' ' + etf.name;
    if (code === currentEtf) btn.className = 'active';
    btn.addEventListener('click', () => { currentEtf = code; renderAll(); });
    tabs.appendChild(btn);
  }
}

function renderMeta() {
  const etf = DATA.etfs[currentEtf];
  document.getElementById('meta').textContent =
    currentEtf + ' ' + etf.name + '｜TWSE 資料日期：' + DATA.twseDate +
    '｜頁面產生時間：' + DATA.generatedAt.slice(0, 10);
}

function renderStats() {
  const etf = DATA.etfs[currentEtf];
  const stocks = etf.stocks;
  const top10 = stocks.slice(0, 10).reduce((s, x) => s + x.weight, 0);
  const stats = document.getElementById('stats');
  stats.innerHTML = '';
  const items = [
    ['成分股（股票）', stocks.length + ' 檔'],
    ['期貨', etf.futures.length + ' 檔'],
    ['前十大權重合計', fmt(top10, 2) + '%'],
    ['最大持股', stocks.length ? stocks[0].name + '（' + fmt(stocks[0].weight, 2) + '%）' : '—'],
  ];
  for (const [label, value] of items) {
    const div = document.createElement('div');
    div.className = 'stat';
    const l = document.createElement('div'); l.className = 'label'; l.textContent = label;
    const v = document.createElement('div'); v.className = 'value'; v.textContent = value;
    div.appendChild(l); div.appendChild(v);
    stats.appendChild(div);
  }
}

function renderHead() {
  const thead = document.getElementById('thead');
  thead.innerHTML = '';
  const tr = document.createElement('tr');
  for (const col of COLUMNS) {
    const th = document.createElement('th');
    th.textContent = col.label;
    if (sortKey === col.key) {
      const arrow = document.createElement('span');
      arrow.className = 'arrow';
      arrow.textContent = sortDir === 1 ? ' ▲' : ' ▼';
      th.appendChild(arrow);
    }
    th.addEventListener('click', () => {
      if (sortKey === col.key) { sortDir = -sortDir; } else { sortKey = col.key; sortDir = col.type === 'num' ? -1 : 1; }
      renderAll();
    });
    tr.appendChild(th);
  }
  thead.appendChild(tr);
}

function renderBody() {
  const etf = DATA.etfs[currentEtf];
  let rows = etf.stocks.slice();
  if (searchTerm) {
    const q = searchTerm.toLowerCase();
    rows = rows.filter(r => r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q));
  }
  rows.sort((a, b) => {
    let va, vb;
    if (sortKey === 'rank') { va = etf.stocks.indexOf(a); vb = etf.stocks.indexOf(b); }
    else if (sortKey === 'code' || sortKey === 'name') { va = a[sortKey]; vb = b[sortKey]; return sortDir * String(va).localeCompare(String(vb), 'zh-Hant'); }
    else { va = a[sortKey]; vb = b[sortKey]; }
    return sortDir * (va - vb);
  });
  const tbody = document.getElementById('tbody');
  tbody.innerHTML = '';
  for (const r of rows) {
    const tr = document.createElement('tr');
    const rank = etf.stocks.indexOf(r) + 1;
    const cells = [
      { text: String(rank), cls: 'num' },
      { text: r.code, cls: '' },
      { text: r.name, cls: '' },
      { text: fmt(r.weight, 2), cls: 'num' },
      { text: fmt(r.close, 2), cls: 'num' },
      { text: fmt(r.pb, 2), cls: 'num' },
      { text: fmt(r.nav, 2), cls: 'num' },
    ];
    for (const c of cells) {
      const td = document.createElement('td');
      td.textContent = c.text;
      if (c.cls) td.className = c.cls;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  if (!rows.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.textContent = '找不到符合「' + searchTerm + '」的股票';
    td.colSpan = COLUMNS.length;
    td.style.textAlign = 'center';
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
}

function renderNotes() {
  const etf = DATA.etfs[currentEtf];
  const notes = document.getElementById('notes');
  notes.innerHTML = '';
  const h = document.createElement('h2');
  h.textContent = currentEtf + ' 備註';
  notes.appendChild(h);
  const ul = document.createElement('ul');
  const items = [];
  if (etf.note) items.push(etf.note);
  if (etf.futures.length) {
    items.push('另持有期貨：' + etf.futures.map(f => f.name + '（權重 ' + fmt(f.weight, 2) + '%）').join('、') + '，屬避險／現金管理工具，不適用每股淨值。');
  }
  if (etf.missing && etf.missing.length) {
    items.push('無法自 TWSE 取得資料：' + etf.missing.map(m => m.code + ' ' + m.name).join('、') + '。');
  }
  items.push('「股價淨值比」與「收盤價」取自 TWSE 日本益比、殖利率及股價淨值比（' + DATA.twseDate + '）；每股淨值為推算值，僅供參考。');
  for (const t of items) {
    const li = document.createElement('li');
    li.textContent = t;
    ul.appendChild(li);
  }
  notes.appendChild(ul);
}

function renderAll() { renderTabs(); renderMeta(); renderStats(); renderHead(); renderBody(); renderNotes(); }

document.getElementById('search').addEventListener('input', (e) => { searchTerm = e.target.value.trim(); renderBody(); });
renderAll();
</script>
</body>
</html>`;
}

async function main() {
  const twse = await getTwseData();
  console.log('TWSE 資料日期: ' + twse.dateStr);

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
            nav: tw.pb > 0 ? +(tw.close / tw.pb).toFixed(2) : null,
          });
        } else {
          missing.push({ code: h.code, name: h.name });
        }
      } else {
        futures.push({ code: h.code, name: h.name, weight: h.weight });
      }
    }
    stocks.sort((a, b) => b.weight - a.weight);
    etfs[etf.code] = { name: etf.name, stocks, futures, missing, note: NOTES[etf.code] || '' };
    console.log(etf.code + ' ' + etf.name + ': ' + stocks.length + ' 檔股票, ' + futures.length + ' 檔期貨, ' + missing.length + ' 檔缺資料');
    if (missing.length) console.log('  缺資料: ' + missing.map(m => m.code + m.name).join(', '));
  }

  const data = {
    twseDate: twse.dateStr,
    generatedAt: new Date().toISOString(),
    etfs,
  };

  const html = generateHtml(data);
  const outPath = path.join(__dirname, '..', 'index.html');
  fs.writeFileSync(outPath, html, 'utf8');
  console.log('已產生 ' + outPath + ' (' + (html.length / 1024).toFixed(1) + ' KB)');
}

main().catch(e => { console.error(e); process.exit(1); });