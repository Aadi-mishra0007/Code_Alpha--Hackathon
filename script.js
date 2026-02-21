/* ============================================================
   DataLens — script.js  (v2)
   Multi-provider AI, dark/light theme, server-proxied calls
   ============================================================ */

'use strict';

// ============================================================
// STATE
// ============================================================
const state = {
  tables:      [],
  activeTable: null,
  aiSummaries: {},
  chatHistory: [],
  sqliteDB:    null,
  qualityData: {},
  erZoom:      null,
  provider:    'claude',
  model:       'claude-sonnet-4-20250514',
  providers:   [],
  previewMode: 'json',
};

// ============================================================
// THEME
// ============================================================
function initTheme() {
  const saved = localStorage.getItem('dl_theme') || 'dark';
  applyTheme(saved);
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  document.getElementById('theme-btn').textContent = theme === 'dark' ? '🌙' : '☀️';
  localStorage.setItem('dl_theme', theme);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme');
  applyTheme(current === 'dark' ? 'light' : 'dark');
}

// ============================================================
// SERVER / PROVIDER INIT
// ============================================================
async function initServer() {
  const dot  = document.getElementById('server-dot');
  const text = document.getElementById('server-status-text');
  dot.className = 'status-dot loading';
  text.textContent = 'Connecting…';

  try {
    const res  = await fetch('/api');
    const data = await res.json();

    state.providers = data.providers;
    state.provider  = data.default || (data.providers[0]?.id ?? 'claude');
    state.model     = data.providers.find(p => p.id === state.provider)?.default ?? '';

    dot.className  = 'status-dot ok';
    text.textContent = `Connected · ${data.providers.length} provider(s) available`;

    renderProviderPills(data.providers);
    renderModelSelect();
    document.getElementById('chat-provider-label').textContent = providerLabel();

  } catch {
    dot.className  = 'status-dot err';
    text.textContent = 'Server offline — run: node server.js';
    renderProviderPills([]);
  }
}

function providerLabel() {
  const p = state.providers.find(x => x.id === state.provider);
  return p ? `${p.name} · ${state.model}` : '';
}

function renderProviderPills(providers) {
  const wrap = document.getElementById('provider-pills');
  wrap.innerHTML = providers.map(p => `
    <button class="provider-pill ${p.id === state.provider ? 'active' : ''}"
            onclick="selectProvider('${p.id}')" data-id="${p.id}">
      ${p.name.split(' ')[0]}
    </button>
  `).join('');
}

function selectProvider(id) {
  state.provider = id;
  const p = state.providers.find(x => x.id === id);
  if (p) state.model = p.default;
  document.querySelectorAll('.provider-pill').forEach(el => {
    el.classList.toggle('active', el.dataset.id === id);
  });
  renderModelSelect();
  document.getElementById('chat-provider-label').textContent = providerLabel();
}

function renderModelSelect() {
  const sel = document.getElementById('model-select');
  const p   = state.providers.find(x => x.id === state.provider);
  if (!p) { sel.innerHTML = ''; return; }
  sel.innerHTML = p.models.map(m =>
    `<option value="${m}" ${m === state.model ? 'selected' : ''}>${m}</option>`
  ).join('');
  sel.onchange = () => {
    state.model = sel.value;
    document.getElementById('chat-provider-label').textContent = providerLabel();
  };
}

// ============================================================
// AI API CALL (via server proxy)
// ============================================================
async function callAI(messages, system) {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: state.provider,
      model:    state.model,
      system:   system || 'You are DataLens AI, a helpful database documentation assistant.',
      messages
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Server error ${res.status}`);
  }
  const data = await res.json();
  return data.reply;
}

function getSchemaContext() {
  return state.tables.map(t => {
    const cols = t.columns.map(c =>
      `  - ${c.name} (${c.type})${c.primary_key ? ' PK' : ''}${c.foreign_key ? ` FK→${c.foreign_key.refTable}.${c.foreign_key.refColumn}` : ''}${!c.nullable ? ' NOT NULL' : ''}`
    ).join('\n');
    return `TABLE: ${t.name}${t.rowCount !== null ? ` (${t.rowCount} rows)` : ''}\n${cols}`;
  }).join('\n\n');
}

// ============================================================
// NAV
// ============================================================
function goTab(tab) {
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
  document.getElementById('section-' + tab).classList.add('active');
  document.getElementById('tab-' + tab).classList.add('active');

  if (tab === 'er'     && state.tables.length > 0) renderER();
  if (tab === 'quality') renderQualityCharts();
  if (tab === 'export')  updateExportPreview();
  if (tab === 'schema')  renderTableList();
}

// ============================================================
// DDL PARSER
// ============================================================
function parseDDLText(sql) {
  sql = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const tables = [];
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:`|"|\[)?(\w+)(?:`|"|\])?[\s\S]*?\([\s\S]*?\);/gi;
  let m;

  while ((m = re.exec(sql)) !== null) {
    const block = m[0];
    const name  = m[1];
    const inner = block.substring(block.indexOf('(') + 1, block.lastIndexOf(')'));
    const cols  = [], pks = new Set(), fks = [], uqs = new Set();

    splitByComma(inner).forEach(part => {
      part = part.trim();
      if (!part) return;
      const U = part.toUpperCase();

      if (U.startsWith('PRIMARY KEY')) {
        const r = part.match(/PRIMARY\s+KEY\s*\(([^)]+)\)/i);
        if (r) r[1].split(',').forEach(c => pks.add(c.trim().replace(/[`"[\]]/g, '')));
        return;
      }
      if (U.startsWith('FOREIGN KEY')) {
        const r = part.match(/FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+(?:`|"|\[)?(\w+)(?:`|"|\])?\s*\(([^)]+)\)/i);
        if (r) fks.push({ column: clean(r[1]), refTable: r[2].trim(), refColumn: clean(r[3]) });
        return;
      }
      if (U.startsWith('UNIQUE')) {
        const r = part.match(/UNIQUE\s*\(([^)]+)\)/i);
        if (r) r[1].split(',').forEach(c => uqs.add(clean(c)));
        return;
      }
      if (U.match(/^(INDEX|KEY\s|CONSTRAINT)/)) {
        const pk = part.match(/CONSTRAINT\s+\w+\s+PRIMARY\s+KEY\s*\(([^)]+)\)/i);
        if (pk) { pk[1].split(',').forEach(c => pks.add(clean(c))); return; }
        const fk = part.match(/CONSTRAINT\s+\w+\s+FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+(?:`|"|\[)?(\w+)(?:`|"|\])?\s*\(([^)]+)\)/i);
        if (fk) { fks.push({ column: clean(fk[1]), refTable: fk[2].trim(), refColumn: clean(fk[3]) }); }
        return;
      }

      const cr = part.match(/^(?:`|"|\[)?(\w+)(?:`|"|\])?\s+(.+)/);
      if (!cr) return;
      const colName = cr[1], rest = cr[2];
      const typeM = rest.match(/^([\w]+(?:\s*\([^)]*\))?(?:\s*UNSIGNED)?)/i);
      const type  = typeM ? typeM[1].trim() : rest.split(/\s+/)[0];
      const isPK  = /PRIMARY\s+KEY/i.test(rest);
      const isUQ  = /\bUNIQUE\b/i.test(rest);
      const isNN  = /NOT\s+NULL/i.test(rest);
      const defM  = rest.match(/DEFAULT\s+(['"]?[^,\s'"]+['"]?)/i);
      const fkInl = /REFERENCES\s+(\w+)\s*\((\w+)\)/i.exec(rest);

      if (isPK) pks.add(colName);
      if (isUQ) uqs.add(colName);

      const col = {
        name: colName, type: type.toUpperCase(),
        nullable: !isNN && !isPK, unique: isUQ || isPK,
        primary_key: isPK,
        default: defM ? defM[1] : null,
        foreign_key: fkInl ? { refTable: fkInl[1], refColumn: fkInl[2] } : null
      };
      if (fkInl) fks.push({ column: colName, refTable: fkInl[1], refColumn: fkInl[2] });
      cols.push(col);
    });

    cols.forEach(c => {
      if (pks.has(c.name)) { c.primary_key = true; c.nullable = false; c.unique = true; }
      if (uqs.has(c.name))   c.unique = true;
      const fk = fks.find(f => f.column === c.name);
      if (fk && !c.foreign_key) c.foreign_key = { refTable: fk.refTable, refColumn: fk.refColumn };
    });

    if (cols.length) tables.push({ name, columns: cols, rowCount: null, comment: '' });
  }
  return tables;
}

function clean(s) { return s.trim().replace(/[`"[\]]/g, ''); }

function splitByComma(str) {
  const parts = []; let depth = 0, cur = '';
  for (const c of str) {
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

// ============================================================
// SAMPLE SCHEMA
// ============================================================
function loadSample() {
  document.getElementById('ddl-input').value = `-- E-Commerce Schema
CREATE TABLE customers (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) UNIQUE NOT NULL,
  first_name VARCHAR(100) NOT NULL,
  last_name VARCHAR(100) NOT NULL,
  phone VARCHAR(20),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP,
  is_active BOOLEAN DEFAULT TRUE,
  loyalty_tier VARCHAR(20) DEFAULT 'bronze'
);
CREATE TABLE categories (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  slug VARCHAR(100) UNIQUE NOT NULL,
  parent_id INT REFERENCES categories(id),
  description TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE products (
  id SERIAL PRIMARY KEY,
  sku VARCHAR(100) UNIQUE NOT NULL,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  price DECIMAL(10,2) NOT NULL,
  cost_price DECIMAL(10,2),
  category_id INT REFERENCES categories(id),
  stock_quantity INT DEFAULT 0,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP
);
CREATE TABLE orders (
  id SERIAL PRIMARY KEY,
  customer_id INT NOT NULL REFERENCES customers(id),
  status VARCHAR(50) DEFAULT 'pending',
  subtotal DECIMAL(10,2) NOT NULL,
  discount DECIMAL(10,2) DEFAULT 0,
  shipping_cost DECIMAL(10,2) DEFAULT 0,
  tax DECIMAL(10,2) DEFAULT 0,
  total DECIMAL(10,2) NOT NULL,
  payment_method VARCHAR(50),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  delivered_at TIMESTAMP
);
CREATE TABLE order_items (
  id SERIAL PRIMARY KEY,
  order_id INT NOT NULL REFERENCES orders(id),
  product_id INT NOT NULL REFERENCES products(id),
  quantity INT NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL,
  discount DECIMAL(10,2) DEFAULT 0,
  total DECIMAL(10,2) NOT NULL
);
CREATE TABLE reviews (
  id SERIAL PRIMARY KEY,
  customer_id INT NOT NULL REFERENCES customers(id),
  product_id INT NOT NULL REFERENCES products(id),
  rating INT NOT NULL,
  title VARCHAR(200),
  body TEXT,
  is_verified BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);`;
  toast('Sample schema loaded!', 'success');
}

// ============================================================
// PARSE & LOAD
// ============================================================
function parseDDL() {
  const sql = document.getElementById('ddl-input').value.trim();
  if (!sql) { toast('Paste some SQL DDL first', 'error'); return; }
  showLoading('Parsing SQL schema…');
  setTimeout(() => {
    const tables = parseDDLText(sql);
    hideLoading();
    if (!tables.length) { toast('No CREATE TABLE statements found — check syntax', 'error'); return; }
    state.tables = tables;
    onSchemaLoaded();
  }, 350);
}

function handleSQLFile(e) {
  const f = e.target.files[0];
  if (!f) return;
  document.getElementById('sql-file-name').textContent = f.name;
  new FileReader().onload = ev => {
    document.getElementById('ddl-input').value = ev.target.result;
    document.getElementById('upload-sql-btn').disabled = false;
    toast(`Loaded: ${f.name}`, 'success');
  };
  const r = new FileReader(); r.onload = ev => {
    document.getElementById('ddl-input').value = ev.target.result;
    document.getElementById('upload-sql-btn').disabled = false;
    toast(`Loaded: ${f.name}`, 'success');
  };
  r.readAsText(f);
}

let _dbBuf = null;
function handleDBFile(e) {
  const f = e.target.files[0]; if (!f) return;
  document.getElementById('db-file-name').textContent = f.name;
  const r = new FileReader(); r.onload = ev => {
    _dbBuf = new Uint8Array(ev.target.result);
    document.getElementById('upload-db-btn').disabled = false;
    toast(`Loaded: ${f.name} (${(f.size/1024).toFixed(1)} KB)`, 'success');
  };
  r.readAsArrayBuffer(f);
}

async function loadSQLiteDB() {
  if (!_dbBuf) { toast('No SQLite file loaded', 'error'); return; }
  showLoading('Connecting to SQLite…');
  try {
    const SQL = await initSqlJs({ locateFile: f => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.2/${f}` });
    const db  = new SQL.Database(_dbBuf);
    const res = db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
    if (!res.length) { hideLoading(); toast('No tables found', 'error'); return; }

    state.tables = [];
    for (const name of res[0].values.map(r => r[0])) {
      const info  = db.exec(`PRAGMA table_info("${name}")`);
      const fkl   = db.exec(`PRAGMA foreign_key_list("${name}")`);
      const cnt   = db.exec(`SELECT COUNT(*) FROM "${name}"`);
      const fkMap = {};
      if (fkl.length) fkl[0].values.forEach(r => { fkMap[r[3]] = { refTable: r[2], refColumn: r[4] }; });
      const columns = info[0].values.map(r => ({
        name: r[1], type: (r[2] || 'TEXT').toUpperCase(),
        nullable: r[3] === 0, default: r[4],
        primary_key: r[5] === 1, unique: r[5] === 1,
        foreign_key: fkMap[r[1]] || null
      }));
      state.tables.push({ name, columns, rowCount: cnt.length ? cnt[0].values[0][0] : 0, comment: '' });
    }
    hideLoading();
    onSchemaLoaded();
  } catch (err) { hideLoading(); toast('SQLite error: ' + err.message, 'error'); }
}

function onSchemaLoaded() {
  renderTableList();
  const n = state.tables.length;
  document.getElementById('schema-badge').style.display = 'inline';
  document.getElementById('schema-badge').textContent   = `${n} table${n !== 1 ? 's' : ''}`;
  document.getElementById('table-count-label').textContent = `${n} table${n !== 1 ? 's' : ''}`;
  document.getElementById('sidebar-count').textContent  = n;
  updateChatContext();
  goTab('schema');
  toast(`✅ Loaded ${n} tables!`, 'success');
}

// ============================================================
// TABLE LIST & DETAIL
// ============================================================
function renderTableList() {
  const list = document.getElementById('table-list');
  list.innerHTML = '';
  state.tables.forEach(t => {
    const d = document.createElement('div');
    d.className  = `table-item${state.activeTable === t.name ? ' active' : ''}`;
    d.dataset.name = t.name;
    d.innerHTML  = `<span style="opacity:.5;font-size:11px;">▤</span> <span>${t.name}</span> <span style="margin-left:auto;font-size:10px;opacity:.45;">${t.columns.length}c</span>`;
    d.onclick    = () => selectTable(t.name);
    list.appendChild(d);
  });
}

function filterTables(q) {
  q = q.toLowerCase();
  document.querySelectorAll('.table-item').forEach(el => {
    el.style.display = el.dataset.name.toLowerCase().includes(q) ? '' : 'none';
  });
}

function selectTable(name) {
  state.activeTable = name;
  document.querySelectorAll('.table-item').forEach(el => el.classList.toggle('active', el.dataset.name === name));
  renderTableDetail(name);
}

function renderTableDetail(name) {
  const t = state.tables.find(x => x.name === name);
  if (!t) return;
  const pks = t.columns.filter(c => c.primary_key);
  const fks = t.columns.filter(c => c.foreign_key);
  const nul = t.columns.filter(c => c.nullable);

  document.getElementById('schema-main-content').innerHTML = `
    <div class="stats-row">
      ${[
        ['Columns', t.columns.length],
        ['Primary Keys', pks.length],
        ['Foreign Keys', fks.length],
        ['Nullable', nul.length],
        ...(t.rowCount !== null ? [['Rows', t.rowCount.toLocaleString()]] : [])
      ].map(([l,v]) => `<div class="stat-card"><div class="stat-num">${v}</div><div class="stat-label">${l}</div></div>`).join('')}
    </div>

    <div class="panel">
      <div class="panel-header">
        <div class="panel-title">🤖 AI Business Summary</div>
        <button class="btn btn-ghost btn-sm" onclick="generateTableSummary('${name}')">Regenerate</button>
      </div>
      <div class="panel-body">
        <div class="ai-box" id="ai-box-${name}">
          <div class="ai-label">⚡ DataLens AI</div>
          ${state.aiSummaries[name]
            ? state.aiSummaries[name]
            : `<button class="btn btn-primary btn-sm" onclick="generateTableSummary('${name}')">Generate AI Summary</button>`}
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-header">
        <div class="panel-title">📋 Columns (${t.columns.length})</div>
      </div>
      <div style="overflow-x:auto;">
        <table class="col-table">
          <thead><tr><th>Column</th><th>Type</th><th>Constraints</th><th>Default</th><th>References</th></tr></thead>
          <tbody>${t.columns.map(col => `
            <tr>
              <td class="col-name">${col.name}</td>
              <td><span class="type-badge">${col.type}</span></td>
              <td style="display:flex;flex-wrap:wrap;gap:3px;padding-top:10px;">
                ${col.primary_key ? '<span class="badge badge-pk">PK</span>' : ''}
                ${col.foreign_key ? '<span class="badge badge-fk">FK</span>' : ''}
                ${!col.nullable   ? '<span class="badge badge-nn">NN</span>' : ''}
                ${col.unique && !col.primary_key ? '<span class="badge badge-uq">UQ</span>' : ''}
              </td>
              <td class="mono text-sm text-muted">${col.default ?? '—'}</td>
              <td class="mono text-sm">${col.foreign_key
                ? `<span class="relation-badge">${col.foreign_key.refTable}.${col.foreign_key.refColumn}</span>`
                : '—'}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>

    ${fks.length ? `
    <div class="panel">
      <div class="panel-header"><div class="panel-title">🔗 Relationships</div></div>
      <div class="panel-body">
        ${fks.map(fk => `
          <div class="flex items-center gap-2 text-sm" style="margin-bottom:7px;">
            <span class="mono text-cyan">${name}.${fk.name}</span>
            <span class="text-muted">→</span>
            <span class="relation-badge">${fk.foreign_key.refTable}.${fk.foreign_key.refColumn}</span>
          </div>`).join('')}
      </div>
    </div>` : ''}`;
}

// ============================================================
// AI SUMMARY
// ============================================================
async function generateTableSummary(name) {
  const t   = state.tables.find(x => x.name === name);
  const box = document.getElementById(`ai-box-${name}`);
  if (!t || !box) return;

  box.innerHTML = `<div class="ai-label">⚡ DataLens AI</div><div class="ai-shimmer"></div>`;

  try {
    const colDesc = t.columns.map(c =>
      `${c.name}(${c.type})${c.primary_key ? '[PK]' : ''}${c.foreign_key ? `[FK→${c.foreign_key.refTable}]` : ''}${!c.nullable ? '[NN]' : ''}`
    ).join(', ');

    const text = await callAI([{ role: 'user', content:
      `Write a concise 3-sentence business-friendly summary for this table. Cover: what it stores, its business purpose, key relationships.\n\nTable: ${name}\nColumns: ${colDesc}\n\nSchema:\n${getSchemaContext()}`
    }], 'You are a senior data architect. Write clear business documentation. Be concise.');

    state.aiSummaries[name] = text;
    box.innerHTML = `<div class="ai-label">⚡ DataLens AI · ${providerLabel()}</div>${text}`;
  } catch (err) {
    box.innerHTML = `<div class="ai-label">⚡ DataLens AI</div><span style="color:var(--red)">Error: ${err.message}</span>`;
    toast(err.message, 'error');
  }
}

// ============================================================
// AI ANALYSIS (all tables)
// ============================================================
async function generateAllAnalysis() {
  if (!state.tables.length) { toast('Load a schema first', 'error'); return; }
  goTab('analysis');
  const grid = document.getElementById('analysis-grid');
  grid.innerHTML = '';

  state.tables.forEach(t => {
    const card = document.createElement('div');
    card.className = 'analysis-card';
    card.id = `acard-${t.name}`;
    card.innerHTML = `
      <div class="ac-header"><span class="ac-title">${t.name}</span><span class="text-xs text-muted">${t.columns.length} cols</span></div>
      <div class="ac-body"><div class="ai-shimmer"></div><div class="ai-shimmer" style="height:12px;margin-top:8px;width:60%"></div></div>`;
    grid.appendChild(card);
  });

  for (const t of state.tables) {
    await buildAnalysisCard(t);
    await delay(150);
  }
  toast('All tables analyzed!', 'success');
}

async function buildAnalysisCard(t) {
  const card = document.getElementById(`acard-${t.name}`);
  try {
    const prompt = `Analyze this database table. Return ONLY valid JSON, no markdown fences:
{"summary":"2-3 sentence business description","purpose":"one sentence","usage":"how analysts use this","recommendations":["rec1","rec2"],"quality_score":75,"complexity":"Low|Medium|High","tags":["tag1","tag2"]}

Table: ${t.name}
Columns: ${t.columns.map(c=>`${c.name}:${c.type}${c.primary_key?'[PK]':''}${c.foreign_key?`[FK→${c.foreign_key.refTable}]`:''}`).join(', ')}
Schema:\n${getSchemaContext()}`;

    const raw = await callAI([{ role: 'user', content: prompt }],
      'You are a data architect. Respond with valid JSON only, no extra text.');

    let d;
    try { d = JSON.parse(raw.replace(/```json|```/g,'').trim()); }
    catch { d = { summary: raw, purpose:'', usage:'', recommendations:[], quality_score:70, complexity:'Medium', tags:[] }; }

    state.aiSummaries[t.name] = d.summary;
    const sc = d.quality_score >= 80 ? 'var(--green)' : d.quality_score >= 60 ? 'var(--amber)' : 'var(--red)';

    card.innerHTML = `
      <div class="ac-header">
        <span class="ac-title">${t.name}</span>
        <div class="flex gap-2 items-center">
          <span class="badge" style="background:var(--cyan-glow);color:var(--cyan);">${d.complexity}</span>
          <span style="font-size:11px;font-family:var(--font-mono);color:${sc};">${d.quality_score}/100</span>
        </div>
      </div>
      <div class="ac-body">
        <p>${d.summary}</p>
        ${d.purpose ? `<div class="divider"></div><strong style="font-size:10px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.8px;">Purpose</strong><p style="margin-top:6px;">${d.purpose}</p>` : ''}
        ${d.usage   ? `<div class="divider"></div><strong style="font-size:10px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.8px;">Usage</strong><p style="margin-top:6px;">${d.usage}</p>` : ''}
        ${d.recommendations?.length ? `
          <div class="divider"></div>
          <strong style="font-size:10px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.8px;">Recommendations</strong>
          ${d.recommendations.map(r=>`<div style="margin-top:5px;padding:5px 9px;background:var(--bg-deep);border-radius:5px;font-size:12px;border-left:2px solid var(--amber);">${r}</div>`).join('')}
        ` : ''}
        ${d.tags?.length ? `<div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:5px;">${d.tags.map(tag=>`<span style="font-size:10px;padding:2px 8px;background:color-mix(in srgb,var(--purple) 15%,transparent);color:var(--purple);border-radius:20px;border:1px solid color-mix(in srgb,var(--purple) 25%,transparent);">${tag}</span>`).join('')}</div>` : ''}
        <div class="quality-bar-wrap">
          <div class="quality-label"><span>Quality Score</span><span>${d.quality_score}/100</span></div>
          <div class="quality-bar"><div class="quality-bar-fill" style="width:${d.quality_score}%;background:${sc};"></div></div>
        </div>
      </div>`;
  } catch (err) {
    card.innerHTML = `<div class="ac-header"><span class="ac-title">${t.name}</span></div><div class="ac-body" style="color:var(--red)">Error: ${err.message}</div>`;
  }
}

// ============================================================
// CHAT
// ============================================================
function updateChatContext() {
  const el = document.getElementById('chat-schema-info');
  el.innerHTML = state.tables.length
    ? state.tables.map(t => `<div style="margin-bottom:3px;"><span style="color:var(--cyan);font-family:var(--font-mono);">${t.name}</span> <span>(${t.columns.length}c)</span></div>`).join('')
    : 'No schema loaded.';
}

function chatKeydown(e) {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); }
}

async function sendChat() {
  const inp = document.getElementById('chat-input');
  const msg = inp.value.trim();
  if (!msg) return;
  inp.value = '';
  adjustTextareaHeight(inp);

  addMsg('user', msg);
  state.chatHistory.push({ role: 'user', content: msg });

  const btn = document.getElementById('chat-send-btn');
  btn.disabled = true; btn.textContent = '…';

  const typingId = `t${Date.now()}`;
  addMsg('ai', '<em style="color:var(--text-muted)">Thinking…</em>', typingId);

  try {
    const sys = `You are DataLens AI, an expert database documentation assistant using ${providerLabel()}.

Current schema:
${getSchemaContext()}
${Object.keys(state.aiSummaries).length ? '\nAI Summaries:\n' + Object.entries(state.aiSummaries).map(([k,v])=>`${k}: ${v}`).join('\n') : ''}

Answer clearly. Format SQL in code blocks. Be concise and helpful.`;

    const reply = await callAI(state.chatHistory.slice(-12), sys);
    document.getElementById(typingId)?.remove();
    state.chatHistory.push({ role: 'assistant', content: reply });
    addMsg('ai', fmt(reply));
  } catch (err) {
    document.getElementById(typingId)?.remove();
    addMsg('ai', `<span style="color:var(--red)">Error: ${err.message}</span>`);
  } finally {
    btn.disabled = false; btn.textContent = 'Send';
  }
}

function fmt(text) {
  return text
    .replace(/```sql([\s\S]*?)```/g, '<pre><code>$1</code></pre>')
    .replace(/```([\s\S]*?)```/g, '<pre><code>$1</code></pre>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}

function addMsg(role, html, id) {
  const wrap = document.getElementById('chat-messages');
  const d = document.createElement('div');
  d.className = 'chat-message';
  if (id) d.id = id;
  d.innerHTML = `
    <div class="msg-avatar ${role}">${role === 'ai' ? '🤖' : '👤'}</div>
    <div class="msg-content">
      <div class="msg-name ${role}">${role === 'ai' ? 'DataLens AI' : 'You'}</div>
      <div class="msg-text">${html}</div>
    </div>`;
  wrap.appendChild(d);
  wrap.scrollTop = wrap.scrollHeight;
}

function quickAsk(q) { document.getElementById('chat-input').value = q; sendChat(); goTab('chat'); }

function clearChat() {
  state.chatHistory = [];
  document.getElementById('chat-messages').innerHTML = `
    <div class="chat-message">
      <div class="msg-avatar ai">🤖</div>
      <div class="msg-content">
        <div class="msg-name ai">DataLens AI</div>
        <div class="msg-text">Chat cleared. Ask me anything about your schema!</div>
      </div>
    </div>`;
}

// ============================================================
// ER DIAGRAM
// ============================================================
function renderER() {
  const svg = d3.select('#er-svg');
  svg.selectAll('*').remove();

  if (!state.tables.length) {
    svg.append('text').attr('x','50%').attr('y','50%').attr('text-anchor','middle')
      .attr('fill','var(--text-muted)').attr('font-size',15).text('Load a schema to view the ER diagram');
    return;
  }

  const el = document.getElementById('er-svg');
  const W  = el.clientWidth || 900, H = el.clientHeight || 600;
  const nodes = state.tables.map(t => ({ id: t.name, columns: t.columns }));
  const links = [];

  state.tables.forEach(t => t.columns.forEach(c => {
    if (c.foreign_key && state.tables.find(x => x.name === c.foreign_key.refTable))
      links.push({ source: t.name, target: c.foreign_key.refTable, sc: c.name, tc: c.foreign_key.refColumn });
  }));

  const zoom = d3.zoom().scaleExtent([.15, 3]).on('zoom', e => g.attr('transform', e.transform));
  svg.call(zoom);
  state.erZoom = zoom;
  const g = svg.append('g');

  svg.append('defs').append('marker')
    .attr('id','arrow').attr('viewBox','0 0 10 10').attr('refX',10).attr('refY',5)
    .attr('markerWidth',7).attr('markerHeight',7).attr('orient','auto')
    .append('path').attr('d','M 0 0 L 10 5 L 0 10 z').attr('fill','var(--border-glow)');

  const sim = d3.forceSimulation(nodes)
    .force('link', d3.forceLink(links).id(d => d.id).distance(240).strength(.5))
    .force('charge', d3.forceManyBody().strength(-700))
    .force('center', d3.forceCenter(W/2, H/2))
    .force('collision', d3.forceCollide(130));

  const link = g.append('g').selectAll('line').data(links).enter().append('line')
    .attr('stroke','var(--border-glow)').attr('stroke-width',1.5)
    .attr('marker-end','url(#arrow)').attr('stroke-dasharray','5,2');

  const linkLabel = g.append('g').selectAll('text').data(links).enter().append('text')
    .attr('font-size',9).attr('fill','var(--text-muted)').attr('font-family',"'JetBrains Mono',monospace")
    .text(d => `${d.sc}→${d.tc}`);

  const cW = 185, rH = 20, hH = 32;

  const node = g.append('g').selectAll('g').data(nodes).enter().append('g')
    .call(d3.drag()
      .on('start', (e,d) => { if (!e.active) sim.alphaTarget(.3).restart(); d.fx=d.x; d.fy=d.y; })
      .on('drag',  (e,d) => { d.fx=e.x; d.fy=e.y; })
      .on('end',   (e,d) => { if (!e.active) sim.alphaTarget(0); d.fx=null; d.fy=null; })
    );

  node.append('rect').attr('width',cW).attr('height',d=>hH+d.columns.length*rH+8)
    .attr('x',-cW/2).attr('y',d=>-(hH+d.columns.length*rH+8)/2).attr('rx',8)
    .attr('fill','var(--bg-card)').attr('stroke','var(--border)').attr('stroke-width',1.5);

  node.append('rect').attr('width',cW).attr('x',-cW/2)
    .attr('y',d=>-(hH+d.columns.length*rH+8)/2).attr('height',hH).attr('rx',8)
    .attr('fill','var(--bg-surface)');

  node.append('text').attr('text-anchor','middle')
    .attr('y',d=>-(hH+d.columns.length*rH+8)/2+21)
    .attr('fill','var(--cyan)').attr('font-size',13).attr('font-weight',700)
    .attr('font-family',"'Syne',sans-serif").text(d=>d.id);

  node.each(function(d) {
    const g2 = d3.select(this);
    const y0 = -(hH+d.columns.length*rH+8)/2 + hH + 12;
    d.columns.forEach((col,i) => {
      const y = y0 + i*rH;
      g2.append('text').attr('x',-cW/2+10).attr('y',y)
        .attr('fill', col.primary_key ? 'var(--amber)' : col.foreign_key ? 'var(--cyan)' : 'var(--text-secondary)')
        .attr('font-size',10).attr('font-family',"'JetBrains Mono',monospace")
        .text(`${col.primary_key?'🔑':col.foreign_key?'🔗':'·'} ${col.name}`);
      g2.append('text').attr('x',cW/2-8).attr('y',y).attr('text-anchor','end')
        .attr('fill','var(--text-muted)').attr('font-size',9).attr('font-family',"'JetBrains Mono',monospace")
        .text(col.type.split('(')[0].slice(0,12));
    });
  });

  sim.on('tick', () => {
    link.attr('x1',d=>d.source.x).attr('y1',d=>d.source.y)
        .attr('x2',d=>d.target.x).attr('y2',d=>d.target.y);
    linkLabel.attr('x',d=>(d.source.x+d.target.x)/2).attr('y',d=>(d.source.y+d.target.y)/2);
    node.attr('transform',d=>`translate(${d.x},${d.y})`);
  });
}

function resetERView() {
  d3.select('#er-svg').transition().duration(500).call(state.erZoom?.transform ?? (() => {}), d3.zoomIdentity);
}

function downloadERSVG() {
  const svg = document.getElementById('er-svg');
  const blob = new Blob([svg.outerHTML], { type: 'image/svg+xml' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'er-diagram.svg' });
  a.click();
  toast('ER diagram exported!', 'success');
}

// ============================================================
// DATA QUALITY
// ============================================================
function generateQuality() {
  if (!state.tables.length) { toast('Load a schema first', 'error'); return; }

  state.tables.forEach(t => {
    const n  = t.columns.length;
    const nul = t.columns.filter(c => c.nullable).length;
    const pks = t.columns.filter(c => c.primary_key).length;
    const fks = t.columns.filter(c => c.foreign_key).length;
    const def = t.columns.filter(c => c.default !== null).length;
    const typed = t.columns.filter(c => c.type && !['TEXT','VARCHAR','CHAR'].includes(c.type.split('(')[0])).length;

    const completeness    = Math.round((1 - nul / Math.max(n,1)) * 100);
    const keyHealth       = Math.round((pks > 0 ? 50 : 0) + (fks > 0 ? 25 : 0) + (def / Math.max(n,1)) * 25);
    const typeSpecificity = Math.round(typed / Math.max(n,1) * 100);
    const overall         = Math.round((completeness + keyHealth + typeSpecificity) / 3);

    state.qualityData[t.name] = { completeness, keyHealth, typeSpecificity, overall, n, nul, pks, fks };
  });
  renderQualityCharts();
}

let _charts = {};
function renderQualityCharts() {
  if (!Object.keys(state.qualityData).length) return;

  const names = Object.keys(state.qualityData);
  const vals  = Object.values(state.qualityData);
  const avg   = k => Math.round(vals.reduce((s,d) => s + d[k], 0) / vals.length);
  const aO = avg('overall'), aC = avg('completeness'), aK = avg('keyHealth');
  const sc = aO >= 80 ? '#10b981' : aO >= 60 ? '#f59e0b' : '#ef4444';

  document.getElementById('quality-content').innerHTML = `
    <div class="quality-layout">
      <div class="quality-chart-card">
        <h3>Quality Score by Table</h3>
        <canvas id="chart-overall"></canvas>
      </div>
      <div class="quality-chart-card">
        <h3>Quality Dimensions (top 5)</h3>
        <canvas id="chart-dims"></canvas>
      </div>
      <div class="quality-metrics-table">
        <div style="display:flex;align-items:center;gap:24px;margin-bottom:20px;">
          <div class="score-circle" id="score-circle" style="background:conic-gradient(${sc} ${aO*3.6}deg,var(--bg-deep) 0);">
            <span class="score-num" style="color:${sc}">${aO}</span>
          </div>
          <div>
            <h3 style="font-family:var(--font-head);font-size:17px;font-weight:800;">
              Database Health: ${aO >= 80 ? 'Good ✅' : aO >= 60 ? 'Fair ⚠️' : 'Needs Work ❌'}
            </h3>
            <p style="color:var(--text-secondary);font-size:13px;margin-top:4px;">
              Across ${names.length} tables — completeness, key health, type specificity
            </p>
            <div style="display:flex;gap:20px;margin-top:10px;">
              <div><span style="font-size:10px;color:var(--text-muted)">COMPLETENESS</span><br>
                <span style="color:var(--cyan);font-family:var(--font-mono);font-size:18px;font-weight:700;">${aC}%</span></div>
              <div><span style="font-size:10px;color:var(--text-muted)">KEY HEALTH</span><br>
                <span style="color:var(--amber);font-family:var(--font-mono);font-size:18px;font-weight:700;">${aK}%</span></div>
            </div>
          </div>
        </div>
        <table class="col-table">
          <thead><tr><th>Table</th><th>Completeness</th><th>Key Health</th><th>Type Spec.</th><th>Overall</th><th>Info</th></tr></thead>
          <tbody>${names.map(n => {
            const d = state.qualityData[n];
            const c = d.overall >= 80 ? 'var(--green)' : d.overall >= 60 ? 'var(--amber)' : 'var(--red)';
            const bar = (v, color) => `<div class="quality-bar" style="width:90px;display:inline-block;">
              <div class="quality-bar-fill" style="width:${v}%;background:${color};"></div></div>
              <span class="text-xs mono" style="margin-left:5px;">${v}%</span>`;
            return `<tr>
              <td class="mono text-cyan">${n}</td>
              <td>${bar(d.completeness,'var(--cyan)')}</td>
              <td>${bar(d.keyHealth,'var(--amber)')}</td>
              <td>${bar(d.typeSpecificity,'var(--purple)')}</td>
              <td><span style="font-family:var(--font-mono);font-weight:700;color:${c};">${d.overall}</span></td>
              <td class="text-xs text-muted">${d.n} cols · ${d.pks} PK · ${d.fks} FK · ${d.nul} nullable</td>
            </tr>`;
          }).join('')}</tbody>
        </table>
      </div>
    </div>`;

  Object.values(_charts).forEach(c => c.destroy());
  _charts = {};

  const chartDefaults = {
    plugins: { legend: { display: false } },
    scales: {
      y: { beginAtZero: true, max: 100, grid: { color: 'var(--border)' }, ticks: { color: 'var(--text-muted)' } },
      x: { grid: { display: false }, ticks: { color: 'var(--text-muted)', maxRotation: 30 } }
    }
  };

  _charts.bar = new Chart('chart-overall', { type: 'bar', data: {
    labels: names,
    datasets: [{ label: 'Score', data: vals.map(d=>d.overall), borderRadius: 4,
      backgroundColor: vals.map(d => d.overall>=80?'rgba(16,185,129,.6)':d.overall>=60?'rgba(245,158,11,.6)':'rgba(239,68,68,.6)'),
      borderColor:      vals.map(d => d.overall>=80?'#10b981':d.overall>=60?'#f59e0b':'#ef4444'),
      borderWidth: 1 }]
  }, options: { responsive: true, ...chartDefaults }});

  _charts.radar = new Chart('chart-dims', { type: 'radar', data: {
    labels: ['Completeness','Key Health','Type Spec.'],
    datasets: names.slice(0,5).map((n,i) => {
      const cs = ['#00d4ff','#f59e0b','#10b981','#8b5cf6','#ef4444'];
      const d  = state.qualityData[n];
      return { label: n, data: [d.completeness, d.keyHealth, d.typeSpecificity],
        borderColor: cs[i], backgroundColor: cs[i]+'22', borderWidth:2, pointRadius:3 };
    })
  }, options: { responsive: true, scales: {
    r: { beginAtZero:true, max:100, grid:{color:'var(--border)'}, ticks:{display:false},
         pointLabels:{color:'var(--text-muted)',font:{size:11}} }
  }, plugins:{legend:{labels:{color:'var(--text-muted)',font:{size:11}}}}}});
}

// ============================================================
// EXPORT
// ============================================================
function setPreviewMode(m) { state.previewMode = m; updateExportPreview(); }

function buildExportData() {
  return {
    generated: new Date().toISOString(),
    generator: 'DataLens AI v2.0',
    ai_provider: providerLabel(),
    tables: state.tables.map(t => ({
      name: t.name, row_count: t.rowCount,
      ai_summary: state.aiSummaries[t.name] || null,
      quality: state.qualityData[t.name] || null,
      columns: t.columns.map(({ name, type, nullable, primary_key, unique, default: def, foreign_key }) =>
        ({ name, type, nullable, primary_key, unique, default: def, foreign_key }))
    }))
  };
}

function buildMarkdown() {
  const lines = [
    '# Database Data Dictionary',
    `> Generated by DataLens AI v2.0 · ${new Date().toLocaleString()}`,
    `> AI Provider: ${providerLabel()}`,
    '',
    `## Overview`,
    `- **Tables:** ${state.tables.length}`,
    ''
  ];

  state.tables.forEach(t => {
    lines.push(`\n---\n\n## \`${t.name}\``);
    if (state.aiSummaries[t.name]) lines.push(`\n> ${state.aiSummaries[t.name]}\n`);
    if (t.rowCount !== null) lines.push(`**Rows:** ${t.rowCount.toLocaleString()}\n`);
    if (state.qualityData[t.name]) {
      const q = state.qualityData[t.name];
      lines.push(`**Quality:** ${q.overall}/100 | Completeness: ${q.completeness}% | Key Health: ${q.keyHealth}%\n`);
    }
    lines.push('\n### Columns\n');
    lines.push('| Column | Type | Nullable | Constraints | Default | References |');
    lines.push('|--------|------|----------|-------------|---------|------------|');
    t.columns.forEach(c => {
      const con = [c.primary_key?'PK':'',c.foreign_key?'FK':'',!c.nullable?'NOT NULL':'',c.unique&&!c.primary_key?'UNIQUE':''].filter(Boolean).join(', ');
      const ref = c.foreign_key ? `${c.foreign_key.refTable}.${c.foreign_key.refColumn}` : '';
      lines.push(`| \`${c.name}\` | ${c.type} | ${c.nullable?'✓':'✗'} | ${con} | ${c.default||''} | ${ref} |`);
    });
  });
  return lines.join('\n');
}

function updateExportPreview() {
  const el = document.getElementById('export-preview');
  if (!el) return;
  el.textContent = !state.tables.length
    ? '// Load a schema first'
    : (state.previewMode === 'json'
        ? JSON.stringify(buildExportData(), null, 2)
        : buildMarkdown()
      ).slice(0, 2500) + '\n\n// … truncated for preview';
}

function exportJSON() {
  if (!state.tables.length) { toast('Load a schema first', 'error'); return; }
  dl(JSON.stringify(buildExportData(), null, 2), 'data-dictionary.json', 'application/json');
  toast('JSON exported!', 'success');
}

function exportMarkdown() {
  if (!state.tables.length) { toast('Load a schema first', 'error'); return; }
  dl(buildMarkdown(), 'data-dictionary.md', 'text/markdown');
  toast('Markdown exported!', 'success');
}

function dl(content, filename, type) {
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([content], { type })),
    download: filename
  });
  a.click();
}

function saveToLocal() {
  if (!state.tables.length) { toast('Load a schema first', 'error'); return; }
  localStorage.setItem('dl_session', JSON.stringify({
    tables: state.tables, aiSummaries: state.aiSummaries,
    qualityData: state.qualityData, savedAt: new Date().toISOString()
  }));
  toast('Session saved!', 'success');
}

function loadFromLocal() {
  try {
    const d = JSON.parse(localStorage.getItem('dl_session') || 'null');
    if (!d) { toast('No saved session found', 'error'); return; }
    Object.assign(state, { tables: d.tables||[], aiSummaries: d.aiSummaries||{}, qualityData: d.qualityData||{} });
    onSchemaLoaded();
    toast(`Restored (${new Date(d.savedAt).toLocaleString()})`, 'success');
  } catch(e) { toast('Load error: ' + e.message, 'error'); }
}

// ============================================================
// UTILITIES
// ============================================================
function showLoading(t) {
  document.getElementById('loading-overlay').style.display = 'flex';
  document.getElementById('loading-text').textContent = t || 'Loading…';
}
function hideLoading() { document.getElementById('loading-overlay').style.display = 'none'; }

function toast(msg, type='info') {
  const el = Object.assign(document.createElement('div'), { className: `toast ${type}` });
  el.innerHTML = `<span>${type==='success'?'✅':type==='error'?'❌':'ℹ️'}</span><span>${msg}</span>`;
  document.getElementById('toast-container').appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function resetAll() {
  if (state.tables.length && !confirm('Reset all loaded data?')) return;
  Object.assign(state, { tables:[], activeTable:null, aiSummaries:{}, chatHistory:[], sqliteDB:null, qualityData:{}, erZoom:null });
  document.getElementById('ddl-input').value = '';
  document.getElementById('schema-badge').style.display = 'none';
  document.getElementById('table-list').innerHTML = '';
  document.getElementById('analysis-grid').innerHTML = '<div class="empty-state" style="grid-column:1/-1"><div class="es-icon">🤖</div><h3>No analysis yet</h3></div>';
  document.getElementById('quality-content').innerHTML = '<div class="empty-state"><div class="es-icon">📊</div><h3>No quality data yet</h3></div>';
  clearChat();
  goTab('landing');
  toast('Reset complete', 'info');
}

function adjustTextareaHeight(el) {
  el.style.height = '40px';
  el.style.height = Math.min(el.scrollHeight, 120) + 'px';
}

const delay = ms => new Promise(r => setTimeout(r, ms));

// ============================================================
// INIT
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  initServer();

  const inp = document.getElementById('chat-input');
  if (inp) inp.addEventListener('input', () => adjustTextareaHeight(inp));
});