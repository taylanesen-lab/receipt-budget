import { db, uid } from './db.js';
import { parseReceipt, round2 } from './parser.js';
import { normalizeName, similarity } from './match.js';
import * as ocr from './ocr.js';
import { recognize, resizeToJpeg } from './ocr.js';
import { readReceiptWithClaude, describeApiError, CATEGORIES, MODELS } from './ai.js';

// ---------- state ----------
const state = {
  receipts: [],
  settings: {},
  draft: null, // receipt being reviewed before save
};

const DEFAULT_SETTINGS = {
  currency: '',
  budget: 0,
  ocrMode: 'device', // 'device' | 'claude'
  apiKey: '',
  model: 'claude-opus-5-5',
  ocrLangs: 'eng',
  dateOrder: 'DMY',
};

const $app = document.getElementById('app');
const $title = document.getElementById('title');

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const monthKey = (d) => (d || '').slice(0, 7);

function money(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  const cur = state.settings.currency;
  if (/^[A-Z]{3}$/.test(cur)) {
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format(n);
    } catch { /* fall through */ }
  }
  return (cur ? cur + ' ' : '') + n.toFixed(2);
}

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function monthLabel(key) {
  const d = new Date(key + '-01T00:00:00');
  return d.toLocaleDateString(undefined, { month: 'short' });
}

function toast(msg, ms = 2500) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

function setTitle(t) {
  $title.textContent = t;
  document.title = t === 'Receipts' ? 'Receipt Budget' : `${t} · Receipt Budget`;
}

function activeTab(name) {
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === name));
}

// Every purchased line, flattened, newest first
function allItems() {
  const out = [];
  for (const r of state.receipts) {
    for (const it of r.items) {
      out.push({ ...it, receiptId: r.id, store: r.store, date: r.date });
    }
  }
  return out.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

// Group lines by product (normalised name)
function productGroups() {
  const groups = new Map();
  for (const it of allItems()) {
    const key = normalizeName(it.name);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, { key, name: it.name, lines: [] });
    groups.get(key).lines.push(it);
  }
  for (const g of groups.values()) {
    const unit = g.lines.map((l) => l.unitPrice);
    g.last = g.lines[0];
    g.prev = g.lines[1];
    g.min = Math.min(...unit);
    g.max = Math.max(...unit);
    g.avg = unit.reduce((a, b) => a + b, 0) / unit.length;
  }
  return [...groups.values()];
}

// Last price for a product before a given receipt, for "price went up" badges
function previousPrice(name, excludeReceiptId) {
  const key = normalizeName(name);
  let best = null;
  for (const r of state.receipts) {
    if (r.id === excludeReceiptId) continue;
    for (const it of r.items) {
      if (normalizeName(it.name) === key && (!best || (r.date || '') > (best.date || ''))) {
        best = { unitPrice: it.unitPrice, date: r.date, store: r.store };
      }
    }
  }
  return best;
}

function changeBadge(now, before) {
  if (!before || !before.unitPrice) return '';
  const pct = ((now - before.unitPrice) / before.unitPrice) * 100;
  if (Math.abs(pct) < 0.5) return `<span class="badge same" title="Same as ${esc(fmtDate(before.date))}">=</span>`;
  const up = pct > 0;
  return `<span class="badge ${up ? 'up' : 'down'}" title="Was ${esc(money(before.unitPrice))} on ${esc(fmtDate(before.date))} at ${esc(before.store)}">${up ? '▲' : '▼'} ${Math.abs(pct).toFixed(0)}%</span>`;
}

async function reload() {
  state.receipts = (await db.allReceipts()).sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.createdAt - a.createdAt);
}

// ---------- views ----------
function viewHome() {
  setTitle('Overview');
  activeTab('home');
  const now = today();
  const thisMonth = monthKey(now);
  const monthReceipts = state.receipts.filter((r) => monthKey(r.date) === thisMonth);
  const spent = monthReceipts.reduce((a, r) => a + (r.total ?? sumItems(r.items)), 0);
  const budget = Number(state.settings.budget) || 0;

  // last 6 months
  const months = [];
  const d = new Date(now + 'T00:00:00');
  for (let i = 5; i >= 0; i--) {
    const m = new Date(d.getFullYear(), d.getMonth() - i, 1);
    months.push(`${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`);
  }
  const perMonth = months.map((k) => state.receipts.filter((r) => monthKey(r.date) === k).reduce((a, r) => a + (r.total ?? sumItems(r.items)), 0));
  const maxMonth = Math.max(1, ...perMonth, budget);

  // by store & category this month
  const byStore = tally(monthReceipts.map((r) => [r.store || 'Unknown', r.total ?? sumItems(r.items)]));
  const byCat = tally(monthReceipts.flatMap((r) => r.items.map((it) => [it.category || 'Uncategorised', it.price])));

  const pct = budget ? Math.min(100, (spent / budget) * 100) : 0;

  $app.innerHTML = `
    <section class="card hero">
      <div class="muted">Spent in ${new Date(now + 'T00:00:00').toLocaleDateString(undefined, { month: 'long' })}</div>
      <div class="big">${esc(money(spent))}</div>
      ${budget ? `
        <div class="progress ${spent > budget ? 'over' : ''}"><div style="width:${pct}%"></div></div>
        <div class="muted small">${spent > budget ? `${esc(money(spent - budget))} over` : `${esc(money(budget - spent))} left`} of ${esc(money(budget))} budget</div>`
        : `<a class="muted small" href="#/settings">Set a monthly budget →</a>`}
    </section>

    ${state.receipts.length === 0 ? `
      <section class="card empty">
        <p><strong>No receipts yet.</strong></p>
        <p class="muted">Tap the <b>Scan</b> button to photograph your first receipt. Items and prices are saved so you can compare them later.</p>
        <a class="btn primary" href="#/scan">Scan a receipt</a>
      </section>` : `
      <section class="card">
        <h2>Last 6 months</h2>
        <div class="bars">
          ${perMonth.map((v, i) => `
            <div class="bar-col" title="${esc(money(v))}">
              <div class="bar-track">
                <div class="bar ${budget && v > budget ? 'over' : ''}" style="height:${(v / maxMonth) * 100}%"></div>
                ${budget ? `<div class="bline" style="bottom:${(budget / maxMonth) * 100}%"></div>` : ''}
              </div>
              <div class="bar-label">${monthLabel(months[i])}</div>
            </div>`).join('')}
        </div>
        ${budget ? '<div class="muted small legend"><span class="dash"></span> monthly budget</div>' : ''}
      </section>

      ${byStore.length ? `<section class="card"><h2>Stores this month</h2>${breakdown(byStore)}</section>` : ''}
      ${byCat.length > 1 || (byCat[0] && byCat[0][0] !== 'Uncategorised') ? `<section class="card"><h2>Categories this month</h2>${breakdown(byCat)}</section>` : ''}

      <section class="card">
        <h2>Recent receipts</h2>
        ${receiptList(state.receipts.slice(0, 5))}
        <a class="small" href="#/receipts">All receipts →</a>
      </section>`}
  `;
}

function sumItems(items) {
  return round2(items.reduce((a, it) => a + (Number(it.price) || 0), 0));
}

function tally(pairs) {
  const m = new Map();
  for (const [k, v] of pairs) m.set(k, (m.get(k) || 0) + (Number(v) || 0));
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

function breakdown(rows) {
  const max = Math.max(...rows.map((r) => r[1]), 1);
  return `<div class="breakdown">${rows.slice(0, 8).map(([k, v]) => `
    <div class="row"><span class="name">${esc(k)}</span><span class="val">${esc(money(v))}</span></div>
    <div class="mini"><div style="width:${(v / max) * 100}%"></div></div>`).join('')}</div>`;
}

function receiptList(list) {
  if (!list.length) return '<p class="muted">Nothing here.</p>';
  return `<ul class="list">${list.map((r) => `
    <li><a href="#/receipt/${r.id}">
      <div><div class="title">${esc(r.store || 'Unknown store')}</div>
      <div class="muted small">${esc(fmtDate(r.date))} · ${r.items.length} item${r.items.length === 1 ? '' : 's'}</div></div>
      <div class="amount">${esc(money(r.total ?? sumItems(r.items)))}</div>
    </a></li>`).join('')}</ul>`;
}

function viewReceipts() {
  setTitle('Receipts');
  activeTab('receipts');
  $app.innerHTML = `
    <input class="search" type="search" placeholder="Search store or item…" id="q">
    <div id="results"></div>`;
  const render = () => {
    const q = normalizeName(document.getElementById('q').value);
    const list = q ? state.receipts.filter((r) => normalizeName(r.store).includes(q) || r.items.some((it) => normalizeName(it.name).includes(q))) : state.receipts;
    // group by month
    const byMonth = new Map();
    for (const r of list) {
      const k = monthKey(r.date) || 'Undated';
      if (!byMonth.has(k)) byMonth.set(k, []);
      byMonth.get(k).push(r);
    }
    document.getElementById('results').innerHTML = list.length ? [...byMonth.entries()].map(([k, rs]) => `
      <section class="card">
        <h2>${k === 'Undated' ? 'Undated' : new Date(k + '-01T00:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
          <span class="muted right">${esc(money(rs.reduce((a, r) => a + (r.total ?? sumItems(r.items)), 0)))}</span></h2>
        ${receiptList(rs)}
      </section>`).join('') : '<section class="card empty"><p class="muted">No receipts found.</p></section>';
  };
  document.getElementById('q').addEventListener('input', render);
  render();
}

async function viewReceipt(id) {
  const r = state.receipts.find((x) => x.id === id);
  if (!r) return (location.hash = '#/receipts');
  setTitle(r.store || 'Receipt');
  activeTab('receipts');
  const blob = await db.getImage(id);
  const imgUrl = blob ? URL.createObjectURL(blob) : null;
  const sum = sumItems(r.items);
  $app.innerHTML = `
    <section class="card">
      <div class="row"><div><div class="title">${esc(r.store || 'Unknown store')}</div><div class="muted small">${esc(fmtDate(r.date))}</div></div>
      <div class="amount big2">${esc(money(r.total ?? sum))}</div></div>
      ${r.total != null && Math.abs(r.total - sum) > 0.02 ? `<p class="warn small">Items add up to ${esc(money(sum))}, receipt total is ${esc(money(r.total))}.</p>` : ''}
    </section>
    <section class="card">
      <h2>Items</h2>
      <ul class="list items">${r.items.map((it) => `
        <li><a href="#/product/${encodeURIComponent(normalizeName(it.name))}">
          <div><div class="title">${esc(it.name)} ${changeBadge(it.unitPrice, previousPrice(it.name, r.id))}</div>
          <div class="muted small">${it.qty !== 1 ? `${it.qty} × ${esc(money(it.unitPrice))}` : ''}${it.category ? ` ${it.qty !== 1 ? '· ' : ''}${esc(it.category)}` : ''}</div></div>
          <div class="amount">${esc(money(it.price))}</div>
        </a></li>`).join('')}</ul>
    </section>
    ${imgUrl ? `<details class="card"><summary>Receipt photo</summary><img class="receipt-img" src="${imgUrl}" alt="Receipt photo"></details>` : ''}
    <div class="actions">
      <button class="btn" id="edit">Edit</button>
      <button class="btn danger" id="del">Delete</button>
    </div>`;
  document.getElementById('edit').onclick = () => {
    state.draft = structuredClone(r);
    state.draft.isEdit = true;
    location.hash = '#/review';
  };
  document.getElementById('del').onclick = async () => {
    if (!confirm('Delete this receipt and its items?')) return;
    await db.deleteReceipt(id);
    await reload();
    toast('Receipt deleted');
    location.hash = '#/receipts';
  };
}

function viewScan() {
  setTitle('Scan receipt');
  activeTab('scan');
  const s = state.settings;
  const aiReady = s.ocrMode === 'claude' && s.apiKey;
  $app.innerHTML = `
    <section class="card scan">
      <p class="muted">Lay the receipt flat in good light and fill the frame. For very long receipts, take two photos and add them as separate receipts.</p>
      <label class="btn primary big-btn">📷 Take photo
        <input type="file" accept="image/*" capture="environment" id="cam" hidden>
      </label>
      <label class="btn big-btn">🖼️ Choose from photos
        <input type="file" accept="image/*" id="pick" hidden>
      </label>
      <button class="btn ghost" id="manual">✍️ Enter manually</button>
    </section>
    <section class="card">
      <h2>Reader</h2>
      <div class="seg">
        <button data-mode="device" class="${s.ocrMode !== 'claude' ? 'on' : ''}">On-device (free)</button>
        <button data-mode="claude" class="${s.ocrMode === 'claude' ? 'on' : ''}">Claude AI</button>
      </div>
      <p class="muted small">${s.ocrMode === 'claude'
        ? (s.apiKey ? 'Uses your API key. Best accuracy; small cost per receipt.' : 'Add your Claude API key in <a href="#/settings">Settings</a> first.')
        : 'Private and offline after first use. You can fix any mistakes before saving.'}</p>
    </section>
    <div id="progress"></div>`;

  $app.querySelectorAll('.seg button').forEach((b) => (b.onclick = async () => {
    state.settings.ocrMode = b.dataset.mode;
    await db.setSetting('ocrMode', b.dataset.mode);
    viewScan();
  }));
  document.getElementById('manual').onclick = () => {
    state.draft = { id: uid(), store: '', date: today(), total: null, items: [{ name: '', qty: 1, unitPrice: 0, price: 0, category: '' }], createdAt: Date.now() };
    location.hash = '#/review';
  };
  const onFile = (e) => {
    const f = e.target.files?.[0];
    if (f) processImage(f, aiReady);
    e.target.value = '';
  };
  document.getElementById('cam').onchange = onFile;
  document.getElementById('pick').onchange = onFile;
}

async function processImage(file, useAi) {
  const $p = document.getElementById('progress');
  const show = (msg, pct) => {
    $p.innerHTML = `<section class="card"><div class="spinner"></div><div>${esc(msg)}</div>${pct != null ? `<div class="progress"><div style="width:${Math.round(pct * 100)}%"></div></div>` : ''}</section>`;
  };
  $app.querySelectorAll('.scan .btn').forEach((b) => b.classList.add('disabled'));
  try {
    show('Preparing image…');
    const jpeg = await resizeToJpeg(file, 2000, 0.85);
    let parsed;
    let rawText = '';
    if (useAi) {
      show('Reading receipt with Claude… (usually 10–30 s)');
      try {
        parsed = await readReceiptWithClaude(jpeg, { apiKey: state.settings.apiKey, model: state.settings.model });
      } catch (err) {
        console.error(err);
        toast(describeApiError(err) + ' Falling back to on-device OCR.', 4000);
      }
    }
    if (!parsed) {
      const labels = { 'loading tesseract core': 'Loading OCR engine…', 'loading language traineddata': 'Downloading language data (first time only)…', 'initializing api': 'Starting OCR…', 'recognizing text': 'Reading text…' };
      rawText = await recognize(file, state.settings.ocrLangs || 'eng', (status, p) => show(labels[status] || status, p));
      parsed = parseReceipt(rawText, { dateOrder: state.settings.dateOrder });
      parsed.reader = 'device';
    }
    if (parsed.currency && !state.settings.currency) {
      state.settings.currency = parsed.currency;
      await db.setSetting('currency', parsed.currency);
    }
    state.draft = {
      id: uid(),
      store: parsed.store,
      date: parsed.date || today(),
      total: parsed.total,
      items: parsed.items.map((it) => ({ category: '', ...it })),
      rawText,
      reader: parsed.reader || 'claude',
      image: jpeg,
      scanned: ocr.lastDebug && parsed.reader === 'device' ? await new Promise((r) => ocr.lastDebug.canvas.toBlob(r, 'image/jpeg', 0.8)) : null,
      createdAt: Date.now(),
    };
    if (!state.draft.items.length) {
      state.draft.items.push({ name: '', qty: 1, unitPrice: 0, price: 0, category: '' });
      toast(state.settings.apiKey ? 'No items recognised. Try “Read again with Claude AI” below, or a sharper photo.' : 'No items recognised. Try a sharper, closer photo, or type them in.', 5000);
    }
    location.hash = '#/review';
  } catch (err) {
    console.error(err);
    $p.innerHTML = `<section class="card warn">Something went wrong: ${esc(err.message || err)}</section>`;
    $app.querySelectorAll('.scan .btn').forEach((b) => b.classList.remove('disabled'));
  }
}

function viewReview() {
  const d = state.draft;
  if (!d) return (location.hash = '#/scan');
  setTitle(d.isEdit ? 'Edit receipt' : 'Check items');
  activeTab('scan');
  const imgUrl = d.image ? URL.createObjectURL(d.image) : null;

  $app.innerHTML = `
    ${imgUrl ? `<details class="card"><summary>Show photo</summary><img class="receipt-img" src="${imgUrl}" alt="Receipt photo"></details>` : ''}
    <section class="card form">
      <label>Store<input id="store" value="${esc(d.store)}" placeholder="Store name" autocomplete="off"></label>
      <div class="two">
        <label>Date<input id="date" type="date" value="${esc(d.date)}"></label>
        <label>Total paid<input id="total" inputmode="decimal" value="${d.total != null ? Number(d.total).toFixed(2) : ''}" placeholder="0.00"></label>
      </div>
    </section>
    <section class="card">
      <h2>Items <span class="muted right small" id="sum"></span></h2>
      <div id="items"></div>
      <button class="btn ghost" id="add">+ Add item</button>
    </section>
    ${d.image && d.reader === 'device' ? `
      <section class="card">
        <h2>Not right?</h2>
        ${state.settings.apiKey
          ? '<button class="btn" id="retryAi" style="width:100%">✨ Read again with Claude AI</button>'
          : '<p class="muted small">Add a Claude API key in <a href="#/settings">Settings</a> for much better reading of hard receipts.</p>'}
        <p class="muted small">Tips: receipt flat, filling most of the photo, bright light without shadows, camera straight above.</p>
      </section>` : ''}
    ${d.rawText ? `<details class="card"><summary>What the scanner saw</summary>
      ${d.scanned ? `<img class="receipt-img" src="${URL.createObjectURL(d.scanned)}" alt="Cleaned-up image used for reading">` : ''}
      <pre class="raw">${esc(d.rawText)}</pre>
      <button class="btn small-btn" id="copyRaw">Copy text</button></details>` : ''}
    <div class="actions sticky">
      <button class="btn" id="cancel">Cancel</button>
      <button class="btn primary" id="save">Save receipt</button>
    </div>`;

  const $items = document.getElementById('items');
  const catOptions = (sel) => `<option value="">Category…</option>` + CATEGORIES.map((c) => `<option ${c === sel ? 'selected' : ''}>${esc(c)}</option>`).join('');

  const renderItems = () => {
    $items.innerHTML = d.items.map((it, i) => `
      <div class="item-edit" data-i="${i}">
        <div class="line1">
          <input class="name" value="${esc(it.name)}" placeholder="Item name" autocomplete="off">
          <button class="icon" data-del="${i}" aria-label="Remove item">✕</button>
        </div>
        <div class="line2">
          <label class="qty"><span>Qty</span><input class="q" inputmode="decimal" value="${it.qty}"></label>
          <label class="price"><span>Price</span><input class="p" inputmode="decimal" value="${Number.isFinite(it.price) ? it.price.toFixed(2) : ''}"></label>
          <select class="c">${catOptions(it.category)}</select>
        </div>
        <div class="hint muted small">${it.raw && it.raw !== it.name ? `On receipt: “${esc(it.raw)}” ` : ''}${changeBadge(it.unitPrice, previousPrice(it.name, d.id))}</div>
      </div>`).join('');
    updateSum();
  };

  const updateSum = () => {
    const sum = sumItems(d.items);
    const total = parseFloat(String(document.getElementById('total').value).replace(',', '.'));
    const el = document.getElementById('sum');
    if (Number.isFinite(total) && Math.abs(total - sum) > 0.02) {
      el.innerHTML = `<span class="warn">Items ${esc(money(sum))} ≠ total ${esc(money(total))}</span>`;
    } else {
      el.textContent = `Items ${money(sum)}${Number.isFinite(total) ? ' ✓' : ''}`;
    }
  };

  const num = (v) => {
    const n = parseFloat(String(v).replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
  };

  $items.addEventListener('input', (e) => {
    const row = e.target.closest('.item-edit');
    if (!row) return;
    const it = d.items[Number(row.dataset.i)];
    if (e.target.classList.contains('name')) it.name = e.target.value;
    if (e.target.classList.contains('q')) it.qty = num(e.target.value) || 1;
    if (e.target.classList.contains('p')) it.price = num(e.target.value);
    if (e.target.classList.contains('c')) it.category = e.target.value;
    it.unitPrice = round2(it.price / (it.qty || 1));
    updateSum();
  });
  $items.addEventListener('change', (e) => {
    if (e.target.classList.contains('c')) {
      d.items[Number(e.target.closest('.item-edit').dataset.i)].category = e.target.value;
    }
    if (e.target.classList.contains('name')) renderItems(); // refresh price-change badge
  });
  $items.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      d.items.splice(Number(del.dataset.del), 1);
      renderItems();
    }
  });
  document.getElementById('total').addEventListener('input', updateSum);
  document.getElementById('add').onclick = () => {
    d.items.push({ name: '', qty: 1, unitPrice: 0, price: 0, category: '' });
    renderItems();
    $items.querySelector('.item-edit:last-child .name').focus();
  };
  const retry = document.getElementById('retryAi');
  if (retry) retry.onclick = async () => {
    retry.classList.add('disabled');
    retry.textContent = 'Reading with Claude… (10–30 s)';
    try {
      const p = await readReceiptWithClaude(d.image, { apiKey: state.settings.apiKey, model: state.settings.model });
      Object.assign(d, {
        store: p.store || d.store,
        date: p.date || d.date,
        total: p.total ?? d.total,
        items: p.items.map((it) => ({ category: '', ...it })),
        reader: 'claude',
      });
      viewReview();
      toast(`Claude found ${p.items.length} items`);
    } catch (err) {
      console.error(err);
      toast(describeApiError(err), 5000);
      retry.classList.remove('disabled');
      retry.textContent = '✨ Read again with Claude AI';
    }
  };
  const copy = document.getElementById('copyRaw');
  if (copy) copy.onclick = async () => {
    try { await navigator.clipboard.writeText(d.rawText); toast('Copied'); } catch { toast('Copy not available'); }
  };
  document.getElementById('cancel').onclick = () => {
    if (!d.isEdit && !confirm('Discard this receipt?')) return;
    const back = d.isEdit ? `#/receipt/${d.id}` : '#/scan';
    state.draft = null;
    location.hash = back;
  };
  document.getElementById('save').onclick = async () => {
    d.store = document.getElementById('store').value.trim();
    d.date = document.getElementById('date').value || today();
    const t = document.getElementById('total').value.trim();
    d.items = d.items
      .filter((it) => it.name.trim() && Number.isFinite(it.price))
      .map((it) => ({
        name: it.name.trim(),
        raw: it.raw || '',
        qty: it.qty || 1,
        price: round2(it.price),
        unitPrice: round2(it.price / (it.qty || 1)),
        category: it.category || '',
        ...(it.discount ? { discount: it.discount } : {}),
      }));
    d.total = t ? num(t) : sumItems(d.items);
    if (!d.items.length) return toast('Add at least one item.');
    const { image, rawText, isEdit, scanned, reader, ...record } = d;
    await db.putReceipt(record);
    if (image) await db.putImage(d.id, image);
    await reload();
    state.draft = null;
    toast(isEdit ? 'Receipt updated' : `Saved ${record.items.length} items`);
    location.hash = `#/receipt/${record.id}`;
  };

  renderItems();
}

function viewPrices() {
  setTitle('Prices');
  activeTab('prices');
  $app.innerHTML = `
    <input class="search" type="search" placeholder="Search items, e.g. milk" id="q">
    <div class="seg small-seg" id="sort">
      <button data-s="recent" class="on">Recent</button>
      <button data-s="often">Most bought</button>
      <button data-s="change">Price change</button>
    </div>
    <div id="results"></div>`;
  let sort = 'recent';
  const groups = productGroups();
  const render = () => {
    const q = document.getElementById('q').value.trim();
    let list = groups;
    if (q) {
      const nq = normalizeName(q);
      list = groups
        .map((g) => ({ g, s: g.key.includes(nq) ? 1 : similarity(q, g.name) }))
        .filter((x) => x.s >= 0.4)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.g);
    } else if (sort === 'often') {
      list = [...groups].sort((a, b) => b.lines.length - a.lines.length);
    } else if (sort === 'change') {
      const ch = (g) => (g.prev ? (g.last.unitPrice - g.prev.unitPrice) / g.prev.unitPrice : -Infinity);
      list = [...groups].filter((g) => g.prev).sort((a, b) => Math.abs(ch(b)) - Math.abs(ch(a)));
    } else {
      list = [...groups].sort((a, b) => (b.last.date || '').localeCompare(a.last.date || ''));
    }
    document.getElementById('results').innerHTML = list.length ? `<section class="card"><ul class="list">${list.slice(0, 200).map((g) => `
      <li><a href="#/product/${encodeURIComponent(g.key)}">
        <div><div class="title">${esc(g.name)} ${changeBadge(g.last.unitPrice, g.prev)}</div>
        <div class="muted small">${g.lines.length}× · ${g.min !== g.max ? `${esc(money(g.min))}–${esc(money(g.max))}` : 'same price'} · last at ${esc(g.last.store || '?')}</div></div>
        <div class="amount">${esc(money(g.last.unitPrice))}</div>
      </a></li>`).join('')}</ul></section>`
      : `<section class="card empty"><p class="muted">${groups.length ? 'No matching items.' : 'Items from your receipts will show up here.'}</p></section>`;
  };
  document.getElementById('q').addEventListener('input', render);
  document.querySelectorAll('#sort button').forEach((b) => (b.onclick = () => {
    sort = b.dataset.s;
    document.querySelectorAll('#sort button').forEach((x) => x.classList.toggle('on', x === b));
    render();
  }));
  render();
}

function lineChart(points) {
  // points: [{date, value}] oldest first
  if (points.length < 2) return '';
  const W = 320, H = 120, P = 8;
  const xs = points.map((p) => new Date(p.date + 'T00:00:00').getTime());
  const ys = points.map((p) => p.value);
  const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1;
  const y0 = Math.min(...ys), y1 = Math.max(...ys);
  const yr = y1 - y0 || 1;
  const X = (x) => P + ((x - x0) / (x1 - x0 || 1)) * (W - 2 * P);
  const Y = (y) => H - P - ((y - y0) / yr) * (H - 2 * P);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Y(p.value).toFixed(1)}`).join(' ');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Price history chart">
    <path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
    ${points.map((p, i) => `<circle cx="${X(xs[i]).toFixed(1)}" cy="${Y(p.value).toFixed(1)}" r="3.5"><title>${esc(fmtDate(p.date))}: ${esc(money(p.value))} at ${esc(p.store)}</title></circle>`).join('')}
  </svg>
  <div class="chart-axis muted small"><span>${esc(money(y0))}</span><span>${esc(money(y1))}</span></div>`;
}

function viewProduct(key) {
  const groups = productGroups();
  const g = groups.find((x) => x.key === key);
  if (!g) return (location.hash = '#/prices');
  setTitle(g.name);
  activeTab('prices');

  // cheapest by store (latest price per store)
  const byStore = new Map();
  for (const l of g.lines) if (!byStore.has(l.store)) byStore.set(l.store, l);
  const stores = [...byStore.values()].sort((a, b) => a.unitPrice - b.unitPrice);

  const similar = groups
    .filter((x) => x.key !== key)
    .map((x) => ({ x, s: similarity(g.name, x.name) }))
    .filter((r) => r.s >= 0.45)
    .sort((a, b) => b.s - a.s)
    .slice(0, 10);

  const points = [...g.lines].reverse().map((l) => ({ date: l.date, value: l.unitPrice, store: l.store }));

  $app.innerHTML = `
    <section class="card">
      <div class="title">${esc(g.name)}</div>
      <div class="stats">
        <div><div class="muted small">Last</div><div class="stat">${esc(money(g.last.unitPrice))}</div></div>
        <div><div class="muted small">Lowest</div><div class="stat good">${esc(money(g.min))}</div></div>
        <div><div class="muted small">Average</div><div class="stat">${esc(money(g.avg))}</div></div>
        <div><div class="muted small">Highest</div><div class="stat bad">${esc(money(g.max))}</div></div>
      </div>
      ${lineChart(points)}
    </section>

    ${stores.length > 1 ? `<section class="card"><h2>By store (latest price)</h2><ul class="list">${stores.map((l, i) => `
      <li><div class="li"><div><div class="title">${esc(l.store || 'Unknown')} ${i === 0 ? '<span class="badge down">cheapest</span>' : ''}</div><div class="muted small">${esc(fmtDate(l.date))}</div></div>
      <div class="amount">${esc(money(l.unitPrice))}</div></div></li>`).join('')}</ul></section>` : ''}

    <section class="card"><h2>Purchase history</h2><ul class="list">${g.lines.map((l) => `
      <li><a href="#/receipt/${l.receiptId}"><div><div class="title">${esc(l.store || 'Unknown')}</div><div class="muted small">${esc(fmtDate(l.date))}${l.qty !== 1 ? ` · ${l.qty} × ${esc(money(l.unitPrice))}` : ''}</div></div>
      <div class="amount">${esc(money(l.price))}</div></a></li>`).join('')}</ul></section>

    ${similar.length ? `<section class="card"><h2>Similar items</h2>
      <p class="muted small">Same product under a different name? Tap <b>Merge</b> to combine their price histories.</p>
      <ul class="list">${similar.map(({ x }) => `
      <li><div class="li">
        <a href="#/product/${encodeURIComponent(x.key)}"><div class="title">${esc(x.name)}</div>
        <div class="muted small">${esc(money(x.last.unitPrice))} at ${esc(x.last.store || '?')} · ${esc(fmtDate(x.last.date))} ${diffVs(x.last.unitPrice, g.last.unitPrice)}</div></a>
        <button class="btn small-btn" data-merge="${esc(x.key)}">Merge</button>
      </div></li>`).join('')}</ul></section>` : ''}

    <section class="card"><h2>Rename</h2>
      <p class="muted small">Renames this item on every receipt.</p>
      <div class="inline"><input id="rename" value="${esc(g.name)}"><button class="btn" id="doRename">Rename</button></div>
    </section>`;

  document.getElementById('doRename').onclick = async () => {
    const name = document.getElementById('rename').value.trim();
    if (!name) return;
    await renameProduct(key, name);
    toast('Renamed');
    location.hash = `#/product/${encodeURIComponent(normalizeName(name))}`;
  };
  $app.querySelectorAll('[data-merge]').forEach((b) => (b.onclick = async () => {
    const other = groups.find((x) => x.key === b.dataset.merge);
    if (!confirm(`Merge “${other.name}” into “${g.name}”?`)) return;
    await renameProduct(other.key, g.name);
    toast('Merged');
    viewProduct(key);
  }));
}

function diffVs(price, ref) {
  if (!ref) return '';
  const pct = ((price - ref) / ref) * 100;
  if (Math.abs(pct) < 0.5) return '· same price';
  return `· <span class="${pct > 0 ? 'bad' : 'good'}">${pct > 0 ? '+' : ''}${pct.toFixed(0)}% vs this</span>`;
}

async function renameProduct(key, newName) {
  for (const r of state.receipts) {
    let changed = false;
    for (const it of r.items) {
      if (normalizeName(it.name) === key) {
        if (!it.raw) it.raw = it.name;
        it.name = newName;
        changed = true;
      }
    }
    if (changed) await db.putReceipt(r);
  }
  await reload();
}

function viewSettings() {
  setTitle('Settings');
  activeTab('settings');
  const s = state.settings;
  $app.innerHTML = `
    <section class="card form">
      <h2>Budget</h2>
      <div class="two">
        <label>Currency<input id="currency" value="${esc(s.currency)}" placeholder="e.g. USD, EUR, TRY or $"></label>
        <label>Monthly budget<input id="budget" inputmode="decimal" value="${s.budget || ''}" placeholder="0"></label>
      </div>
      <label>Date format on receipts
        <select id="dateOrder">
          <option value="DMY" ${s.dateOrder === 'DMY' ? 'selected' : ''}>Day/Month/Year (31/12/2026)</option>
          <option value="MDY" ${s.dateOrder === 'MDY' ? 'selected' : ''}>Month/Day/Year (12/31/2026)</option>
        </select></label>
    </section>

    <section class="card form">
      <h2>On-device OCR</h2>
      <label>Receipt language(s)
        <select id="ocrLangs">
          ${[['eng', 'English'], ['eng+tur', 'English + Turkish'], ['tur', 'Turkish'], ['eng+deu', 'English + German'], ['eng+fra', 'English + French'], ['eng+spa', 'English + Spanish'], ['eng+nld', 'English + Dutch'], ['eng+ita', 'English + Italian']]
            .map(([v, l]) => `<option value="${v}" ${s.ocrLangs === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select></label>
      <p class="muted small">Each language is downloaded once (~2–5 MB), then works offline.</p>
    </section>

    <section class="card form">
      <h2>Claude AI reader (optional)</h2>
      <p class="muted small">Much better at messy receipts, abbreviations and categories. Get a key at <a href="https://platform.claude.com" target="_blank" rel="noopener">platform.claude.com</a> → API keys. The key is stored only on this device and sent only to Anthropic.</p>
      <label>API key<input id="apiKey" type="password" value="${esc(s.apiKey)}" placeholder="sk-ant-…" autocomplete="off"></label>
      <label>Model
        <select id="model">${MODELS.map((m) => `<option value="${m.id}" ${s.model === m.id ? 'selected' : ''}>${m.label}</option>`).join('')}</select></label>
      <label class="check"><input type="checkbox" id="useAi" ${s.ocrMode === 'claude' ? 'checked' : ''}> Use Claude by default when scanning</label>
    </section>

    <div class="actions"><button class="btn primary" id="save">Save settings</button></div>

    <section class="card">
      <h2>Your data</h2>
      <p class="muted small">Everything is stored only on this device. Export a backup regularly, especially before deleting the app or clearing browser data.</p>
      <div class="stack">
        <button class="btn" id="export">⬇️ Export backup (JSON)</button>
        <button class="btn" id="csv">⬇️ Export items (CSV for Excel/Sheets)</button>
        <label class="btn">⬆️ Import backup<input type="file" accept="application/json,.json" id="import" hidden></label>
        <button class="btn danger" id="wipe">Delete all data</button>
      </div>
      <p class="muted small">${state.receipts.length} receipts · ${state.receipts.reduce((a, r) => a + r.items.length, 0)} items</p>
    </section>`;

  document.getElementById('save').onclick = async () => {
    const v = (id) => document.getElementById(id).value.trim();
    const next = {
      currency: v('currency').toUpperCase().length === 3 && /^[a-z]{3}$/i.test(v('currency')) ? v('currency').toUpperCase() : v('currency'),
      budget: parseFloat(v('budget').replace(',', '.')) || 0,
      dateOrder: v('dateOrder'),
      ocrLangs: v('ocrLangs'),
      apiKey: v('apiKey'),
      model: v('model'),
      ocrMode: document.getElementById('useAi').checked ? 'claude' : 'device',
    };
    for (const [k, val] of Object.entries(next)) await db.setSetting(k, val);
    Object.assign(state.settings, next);
    toast('Settings saved');
  };

  document.getElementById('export').onclick = async () => {
    const receipts = await db.allReceipts();
    download(`receipts-backup-${today()}.json`, JSON.stringify({ app: 'receipt-budget', version: 1, exportedAt: new Date().toISOString(), receipts }, null, 2), 'application/json');
  };
  document.getElementById('csv').onclick = () => {
    const rows = [['date', 'store', 'item', 'qty', 'unit_price', 'price', 'category']];
    for (const it of allItems()) rows.push([it.date, it.store, it.name, it.qty, it.unitPrice, it.price, it.category || '']);
    const csv = rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    download(`receipt-items-${today()}.csv`, '﻿' + csv, 'text/csv');
  };
  document.getElementById('import').onchange = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!Array.isArray(data.receipts)) throw new Error('Not a backup file');
      let n = 0;
      for (const r of data.receipts) {
        if (r && r.id && Array.isArray(r.items)) { await db.putReceipt(r); n++; }
      }
      await reload();
      toast(`Imported ${n} receipts`);
      viewSettings();
    } catch (err) {
      toast('Import failed: ' + err.message, 4000);
    }
  };
  document.getElementById('wipe').onclick = async () => {
    if (!confirm('Delete ALL receipts and items from this device? This cannot be undone.')) return;
    if (!confirm('Really delete everything? Consider exporting a backup first.')) return;
    await db.clearAll();
    await reload();
    toast('All data deleted');
    viewSettings();
  };
}

function download(name, content, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ---------- router ----------
async function route() {
  const [, view, arg] = (location.hash || '#/').split('/');
  window.scrollTo(0, 0);
  try {
    switch (view) {
      case 'scan': return viewScan();
      case 'review': return viewReview();
      case 'receipts': return viewReceipts();
      case 'receipt': return await viewReceipt(decodeURIComponent(arg || ''));
      case 'prices': return viewPrices();
      case 'product': return viewProduct(decodeURIComponent(arg || ''));
      case 'settings': return viewSettings();
      default: return viewHome();
    }
  } catch (err) {
    console.error(err);
    $app.innerHTML = `<section class="card warn">Error: ${esc(err.message)}</section>`;
  }
}

async function init() {
  state.settings = { ...DEFAULT_SETTINGS, ...(await db.allSettings()) };
  await reload();
  window.addEventListener('hashchange', route);
  route();
  // Ask the browser not to evict our data under storage pressure
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW registration failed', e));
  }
}

init();
