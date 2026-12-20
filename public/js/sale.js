// ============================================================================
//  شاشة البيع: السلة، الباركود، الدفع، الفاتورة، الخلطات، السيريال
// ============================================================================
import {
  $, money, egp, qtyLabel, qtyNumber, unitLabel, parseMoney, parseQty, stepFor,
  escapeHtml, toast, openModal, closeModal, isModalOpen, confirmDialog, debounce,
  fmtDateTime, fmtTime, normalizeDigits, uid, printHtml,
} from './util.js';
import { api, cache, conn, queueSale, outbox, syncOutbox, pendingCount, SHOP, OfflineError } from './api.js';
import { state } from './app.js';
import { openShiftModal } from './ops.js';

const shop = () => ({ ...SHOP, ...cache.shop() });

// ------------------------------------------------------------------ price ---
/** سعر الوحدة حسب الوزن (نفس منطق السيرفر) */
export function unitPriceOf(product, qtyMilli) {
  const tiers = (product.tiers || []).slice().sort((a, b) => b.min_qty_milli - a.min_qty_milli);
  for (const t of tiers) if (qtyMilli >= t.min_qty_milli) return t.unit_price_piasters;
  return product.sale_price_piasters;
}

function tierHint(product, qtyMilli) {
  const tiers = (product.tiers || []).slice().sort((a, b) => a.min_qty_milli - b.min_qty_milli);
  if (!tiers.length) return '';
  const active = tiers.filter((t) => qtyMilli >= t.min_qty_milli).pop();
  if (active) return `سعر كمية ${qtyNumber(active.min_qty_milli)} كجم أو أكتر`;
  const next = tiers[0];
  return `لو خدت ${qtyNumber(next.min_qty_milli)} كجم السعر ينزل لـ ${money(next.unit_price_piasters)}`;
}

// ------------------------------------------------------------------- cart ---
export function cartTotals() {
  let subtotal = 0;
  let discount = 0;
  for (const l of state.cart) { subtotal += l.gross; discount += l.discount; }
  return { subtotal, discount, total: subtotal - discount, items: state.cart.length };
}

function recalcLine(line) {
  if (line.kind === 'mix') {
    line.qty_milli = 1000;
    line.gross = line.unitPrice;
  } else {
    line.unitPrice = unitPriceOf(line.product, line.qty_milli);
    line.gross = Math.round(line.unitPrice * line.qty_milli / 1000);
  }
  if (line.discount > line.gross) line.discount = line.gross;
  line.total = line.gross - line.discount;
}

export function addToCart(product, qtyMilli = null) {
  if (!product) return;
  const qty = qtyMilli || (product.unit === 'kilo' ? 1000 : 1000);
  const existing = state.cart.find((l) => l.kind === 'product' && l.product.id === product.id);
  if (existing) {
    existing.qty_milli += qty;
    recalcLine(existing);
    state.activeKey = existing.key;
  } else {
    const line = {
      key: uid(), kind: 'product', product, qty_milli: qty, discount: 0,
      gross: 0, total: 0, entry: product.unit === 'kilo' ? 'kilo' : 'piece',
      serials: [], serialText: '',
    };
    recalcLine(line);
    state.cart.unshift(line);
    state.activeKey = line.key;
  }
  renderCart();
  const left = product.stock_milli - qty;
  if (left < 0) toast(`المخزون من «${product.name_ar}» قليل`, 'warn');
}

function changeQty(key, delta) {
  const line = state.cart.find((l) => l.key === key);
  if (!line || line.kind === 'mix') return;
  line.qty_milli = Math.max(0, line.qty_milli + delta);
  if (line.qty_milli <= 0) state.cart = state.cart.filter((l) => l.key !== key);
  else recalcLine(line);
  renderCart();
}

export function removeLine(key) {
  state.cart = state.cart.filter((l) => l.key !== key);
  renderCart();
}

export async function clearCart(ask = false) {
  if (!state.cart.length) { $('#barcodeInput')?.focus(); return; }
  if (ask && !(await confirmDialog({ title: 'تفريغ السلة؟', message: 'هيتم مسح كل الأصناف اللي في الفاتورة.', confirmLabel: 'امسح', danger: true }))) return;
  state.cart = [];
  renderCart();
  $('#barcodeInput')?.focus();
}

export function renderCart() {
  const body = $('#cartBody');
  const empty = $('#cartEmpty');
  if (!body) return;

  if (!state.cart.length) {
    body.innerHTML = '';
    empty.hidden = false;
  } else {
    empty.hidden = true;
    body.innerHTML = state.cart.map((l) => {
      const active = l.key === state.activeKey ? 'is-active' : '';
      if (l.kind === 'mix') {
        return `
        <div class="cart-row cart-row-mix ${active}" data-key="${l.key}">
          <div class="ci-name">
            <strong><svg class="inline-ico"><use href="#i-flask"/></svg> ${escapeHtml(l.name)}</strong>
            <small class="mix-comp">${l.components.map((c) => `${escapeHtml(c.product.name_ar)} ${qtyNumber(c.qty_milli)} جم`).join(' · ')}</small>
          </div>
          <div class="stepper"><span class="mix-qty">خلطة</span></div>
          <div class="c-disc-cell"><span class="disc-tag">خصم</span>
            <input class="disc-input ${l.discount ? 'has-value' : ''}" data-act="disc" inputmode="decimal" value="${l.discount ? money(l.discount) : ''}" placeholder="0"></div>
          <div class="ci-total">${money(l.total)}</div>
          <button class="ci-del" data-act="del" aria-label="حذف">✕</button>
        </div>`;
      }
      const p = l.product;
      const per = p.unit === 'kilo' ? (l.entry === 'gram' ? 'جرام' : 'كجم') : 'قطعة';
      const shownQty = p.unit === 'kilo' && l.entry === 'gram' ? qtyNumber(l.qty_milli) : qtyNumber(l.qty_milli);
      return `
      <div class="cart-row ${active}" data-key="${l.key}">
        <div class="ci-name">
          <strong>${escapeHtml(p.name_ar)}</strong>
          <small>${money(l.unitPrice)} ج.م × ${per} ${p.unit === 'kilo' ? `<span class="tier-note">${tierHint(p, l.qty_milli)}</span>` : ''}</small>
          ${p.tracks_serial ? `
            <input class="serial-input" data-act="serial" placeholder="سيريال الجهاز (${Math.round(l.qty_milli / 1000)} سيريال، افصل بفاصلة)" value="${escapeHtml(l.serialText)}">
          ` : ''}
        </div>
        <div class="stepper">
          <button data-act="dec" aria-label="أقل">−</button>
          <input data-act="qty" inputmode="decimal" value="${shownQty}" aria-label="الكمية">
          <button data-act="inc" aria-label="أكثر">+</button>
          ${p.unit === 'kilo' ? `<select class="unit-toggle" data-act="entry">
            <option value="kilo" ${l.entry === 'kilo' ? 'selected' : ''}>كجم</option>
            <option value="gram" ${l.entry === 'gram' ? 'selected' : ''}>جم</option>
          </select>` : ''}
        </div>
        <div class="c-disc-cell">
          <span class="disc-tag">خصم</span>
          <input class="disc-input ${l.discount ? 'has-value' : ''}" data-act="disc" inputmode="decimal"
                 value="${l.discount ? money(l.discount) : ''}" placeholder="0">
        </div>
        <div class="ci-total">${money(l.total)}</div>
        <button class="ci-del" data-act="del" aria-label="حذف">✕</button>
      </div>`;
    }).join('');
  }

  const t = cartTotals();
  $('#tItems').textContent = String(t.items);
  $('#tSubtotal').textContent = egp(t.subtotal);
  $('#tDiscount').textContent = egp(t.discount);
  $('#tTotal').textContent = egp(t.total);
}

// --------------------------------------------------------------- scanning ---
function findProductByBarcode(code) {
  const clean = normalizeDigits(code).trim();
  return state.products.find((p) => p.barcode === clean);
}

function handleScan(raw) {
  let qty = null;
  let code = normalizeDigits(raw).trim();
  const m = code.match(/^(\d+(?:[.,]\d+)?)\s*[*x×]\s*(.+)$/i);
  if (m) { qty = parseQty(m[1]); code = m[2].trim(); }

  const exact = findProductByBarcode(code);
  if (exact) { addToCart(exact, qty); return; }

  const byName = state.products.filter((p) => p.name_ar.includes(code));
  if (byName.length === 1) { addToCart(byName[0], qty); return; }

  const results = searchProducts(code);
  if (results.length) {
    state.results = results;
    state.resultCursor = 0;
    renderResults();
    $('#searchInput').value = code;
    toast('مفيش باركود مطابق — اختار من النتائج', 'warn');
    return;
  }
  toast(`مفيش صنف بالباركود: ${code}`, 'err');
}

export function searchProducts(q) {
  const term = normalizeDigits(q).trim();
  if (!term) return [];
  const lower = term.toLowerCase();
  return state.products
    .filter((p) => p.name_ar.toLowerCase().includes(lower) || (p.barcode || '').includes(term))
    .sort((a, b) => {
      const aStarts = a.name_ar.startsWith(term) ? 0 : 1;
      const bStarts = b.name_ar.startsWith(term) ? 0 : 1;
      return aStarts - bStarts || a.name_ar.length - b.name_ar.length;
    })
    .slice(0, 12);
}

function runSearch(q) {
  state.results = searchProducts(q);
  state.resultCursor = state.results.length ? 0 : -1;
  renderResults();
}

function moveCursor(delta) {
  if (!state.results.length) return;
  state.resultCursor = (state.resultCursor + delta + state.results.length) % state.results.length;
  renderResults();
}

function renderResults() {
  const box = $('#searchResults');
  if (!box) return;
  if (!state.results.length) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = state.results.map((p, i) => {
    const low = p.stock_milli <= p.min_stock_milli;
    return `
      <button class="result ${i === state.resultCursor ? 'is-cursor' : ''}" data-id="${p.id}">
        <span class="result-main">
          <strong>${escapeHtml(p.name_ar)}${p.tracks_serial ? ' <span class="tag-serial">سيريال</span>' : ''}</strong>
          <small>${p.barcode ? 'باركود ' + escapeHtml(p.barcode) : 'بدون باركود'} · ${unitLabel(p.unit)}</small>
        </span>
        <span class="result-side">
          <span class="result-stock ${low ? 'low' : ''}">${qtyLabel(p.stock_milli, p.unit)}</span>
          <span class="result-price">${money(p.sale_price_piasters)}</span>
        </span>
      </button>`;
  }).join('');
}

// ------------------------------------------------------------------ wiring ---
export function initSale() {
  const barcode = $('#barcodeInput');
  const search = $('#searchInput');

  barcode.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const raw = barcode.value.trim();
      barcode.value = '';
      if (raw) handleScan(raw);
    }
  });

  search.addEventListener('input', debounce(() => runSearch(search.value), 90));
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); moveCursor(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveCursor(-1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const pick = state.results[state.resultCursor] || state.results[0];
      if (pick) { addToCart(pick); search.value = ''; runSearch(''); }
      search.focus();
    } else if (e.key === 'Escape') { search.value = ''; runSearch(''); barcode.focus(); }
  });

  $('#searchResults').addEventListener('click', (e) => {
    const row = e.target.closest('.result');
    if (!row) return;
    const p = state.products.find((x) => x.id === Number(row.dataset.id));
    if (p) { addToCart(p); search.value = ''; runSearch(''); search.focus(); }
  });

  $('#cartBody').addEventListener('click', (e) => {
    const row = e.target.closest('.cart-row');
    if (!row) return;
    state.activeKey = row.dataset.key;
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.tagName === 'SELECT') { renderCart(); return; }
    const act = btn.dataset.act;
    const line = state.cart.find((l) => l.key === row.dataset.key);
    if (!line) return;
    if (act === 'inc') changeQty(line.key, line.product?.unit === 'kilo' ? (line.entry === 'gram' ? 50 : 250) : 1000);
    else if (act === 'dec') changeQty(line.key, -(line.product?.unit === 'kilo' ? (line.entry === 'gram' ? 50 : 250) : 1000));
    else if (act === 'del') removeLine(line.key);
  });

  $('#cartBody').addEventListener('change', (e) => {
    const input = e.target.closest('[data-act]');
    const row = e.target.closest('.cart-row');
    if (!input || !row) return;
    const line = state.cart.find((l) => l.key === row.dataset.key);
    if (!line) return;

    if (input.dataset.act === 'qty' && line.kind === 'product') {
      const raw = parseQty(input.value);
      if (!raw || raw <= 0) { renderCart(); return; }
      line.qty_milli = raw;
      recalcLine(line);
      renderCart();
    } else if (input.dataset.act === 'entry') {
      line.entry = input.value;
      renderCart();
    } else if (input.dataset.act === 'disc') {
      const d = parseMoney(input.value) ?? 0;
      line.discount = Math.min(Math.max(0, d), line.gross);
      recalcLine(line);
      renderCart();
    } else if (input.dataset.act === 'serial') {
      line.serialText = input.value;
    }
  });

  // الكتابة في خانة السيريال من غير ما السلة تترسم تاني
  $('#cartBody').addEventListener('input', (e) => {
    if (e.target.dataset.act === 'serial') {
      const row = e.target.closest('.cart-row');
      const line = state.cart.find((l) => l.key === row?.dataset.key);
      if (line) line.serialText = e.target.value;
    }
  });

  $('#cartBody').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && ['disc', 'serial'].includes(e.target.dataset.act)) {
      e.preventDefault();
      $('#barcodeInput')?.focus();
    }
  });

  $('#cartBody').addEventListener('change', (e) => {
    if (e.target.tagName === 'SELECT' && e.target.dataset.act === 'entry') {
      const row = e.target.closest('.cart-row');
      const line = state.cart.find((l) => l.key === row?.dataset.key);
      if (line) { line.entry = e.target.value; renderCart(); }
    }
  });

  document.querySelectorAll('[data-pay]').forEach((b) => b.addEventListener('click', () => pay(b.dataset.pay)));
  $('#clearCartBtn').addEventListener('click', () => clearCart(true));
  $('#refreshLast').addEventListener('click', renderLastSales);
  $('#mixBtn').addEventListener('click', mixModal);

  $('#lastSalesList').addEventListener('click', async (e) => {
    const row = e.target.closest('[data-sale]');
    if (!row) return;
    if (row.dataset.pending) { toast('الفاتورة دي لسه معلّقة — هتطبع بعد المزامنة', 'warn'); return; }
    try {
      const res = await api(`/api/sales/${row.dataset.sale}`);
      showReceipt(res.sale);
    } catch { toast('مش قادر أجيب الفاتورة', 'err'); }
  });
}

// ------------------------------------------------------------------ payment ---
export async function ensureShift() {
  if (state.shift) return true;
  return !!(await openShiftModal());
}

export async function pay(method) {
  if (state.view !== 'sale') return;
  if (!state.cart.length) { toast('السلة فاضية', 'warn'); return; }
  if (!(await ensureShift())) return;
  const t = cartTotals();
  if (method === 'cash') return payCash(t);
  if (method === 'wallet') return paySimple('wallet', t);
  return payCredit(t);
}

function quickAmounts(total) {
  const set = new Set([total]);
  for (const step of [5000, 10000, 20000, 50000, 100000]) {
    const v = Math.ceil(total / step) * step;
    if (v > total) set.add(v);
  }
  return [...set].filter((v) => v >= total).sort((a, b) => a - b).slice(0, 5);
}

function payCash(t) {
  const quick = quickAmounts(t.total);
  openModal({
    title: 'دفع نقدي',
    body: `
      <div class="pay-hero"><span>المطلوب من العميل</span><strong>${money(t.total)} ج.م</strong></div>
      <label class="field">
        <span>المستلم من العميل</span>
        <input id="tendered" class="input input-xl" inputmode="decimal" value="${money(t.total).replace(/,/g, '')}" autofocus>
      </label>
      <div class="quick-amounts">${quick.map((v) => `<button data-amt="${v}">${money(v)}</button>`).join('')}</div>
      <div class="change-box" id="changeBox"><span>الباقي للعميل</span><strong id="changeVal">0.00 ج.م</strong></div>`,
    footer: `<button class="btn btn-primary" id="confirmCash" style="flex:1">تم البيع</button>`,
    onMount(wrap, close) {
      const input = wrap.querySelector('#tendered');
      const box = wrap.querySelector('#changeBox');
      const val = wrap.querySelector('#changeVal');
      const update = () => {
        const tendered = parseMoney(input.value) ?? 0;
        const change = tendered - t.total;
        box.classList.toggle('negative', change < 0);
        val.textContent = change < 0 ? `${money(-change)} ج.م ناقص` : `${money(change)} ج.م`;
      };
      input.addEventListener('input', update);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
      wrap.querySelectorAll('[data-amt]').forEach((b) => b.addEventListener('click', () => {
        input.value = money(Number(b.dataset.amt)).replace(/,/g, '');
        update();
      }));
      const submit = () => {
        const tendered = parseMoney(input.value);
        if (tendered == null || tendered < t.total) { toast('المبلغ المستلم أقل من الإجمالي', 'err'); input.focus(); return; }
        close();
        doSale({ payment_method: 'cash', tendered_piasters: tendered });
      };
      wrap.querySelector('#confirmCash').addEventListener('click', submit);
      setTimeout(update, 10);
    },
  });
}

function paySimple(method, t) {
  openModal({
    title: method === 'wallet' ? 'دفع بالمحفظة' : 'دفع',
    body: `<div class="pay-hero"><span>المطلوب تحويله على المحفظة</span><strong>${money(t.total)} ج.م</strong></div>
      <p class="muted" style="text-align:center;font-size:13px">اتأكد إن العميل حوّل المبلغ على رقم المحل قبل التأكيد.</p>`,
    footer: `<button class="btn btn-primary" id="confirmPay" style="flex:1">تم التحصيل</button>`,
    onMount(wrap, close) {
      const go = () => { close(); doSale({ payment_method: method }); };
      wrap.querySelector('#confirmPay').addEventListener('click', go);
      wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    },
  });
}

function payCredit(t) {
  const list = state.customers.slice().sort((a, b) => b.balance_piasters - a.balance_piasters);
  openModal({
    title: 'بيع آجل — باسم مين؟',
    body: `
      <div class="pay-hero"><span>هيتسجل على حساب</span><strong>${money(t.total)} ج.م</strong></div>
      <label class="field"><span>دوّر على العميل</span>
        <input id="pickSearch" class="input" placeholder="اسم العميل…" autofocus></label>
      <div class="customer-pick" id="pickList"></div>
      <div class="row-actions">
        <input id="newCustomer" class="input" placeholder="أو اكتب اسم عميل جديد" style="flex:1">
        <button class="btn btn-ghost" id="addAndPick">إضافة واختيار</button>
      </div>`,
    footer: `<button class="btn btn-ghost" data-close style="flex:1">إلغاء</button>`,
    onMount(wrap, close) {
      const listEl = wrap.querySelector('#pickList');
      const search = wrap.querySelector('#pickSearch');
      const paint = (q = '') => {
        const term = q.trim();
        const rows = list.filter((c) => !term || c.name_ar.includes(term)).slice(0, 40);
        listEl.innerHTML = rows.length ? rows.map((c) => `
          <button class="customer-item" data-cid="${c.id}">
            <span class="ci-name"><strong>${escapeHtml(c.name_ar)}</strong></span>
            <span class="bal ${c.balance_piasters ? '' : 'zero'}">${money(c.balance_piasters)} ج.م</span>
          </button>`).join('') : '<p class="muted" style="font-size:13px">مفيش عميل بالاسم ده — اكتبه تحت وأضيفه.</p>';
      };
      paint();
      search.addEventListener('input', () => paint(search.value));
      listEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-cid]');
        if (!btn) return;
        const c = state.customers.find((x) => x.id === Number(btn.dataset.cid));
        if (c) { close(); doSale({ payment_method: 'credit', customer_id: c.id }); }
      });
      wrap.querySelector('#addAndPick').addEventListener('click', async () => {
        const name = wrap.querySelector('#newCustomer').value.trim();
        if (!name) { toast('اكتب اسم العميل', 'warn'); return; }
        try {
          const res = await api('/api/customers', { method: 'POST', body: { name_ar: name } });
          state.customers.push({ id: res.customer.id, name_ar: res.customer.name_ar, balance_piasters: res.balance_piasters });
          cache.setCustomers(state.customers);
          close();
          doSale({ payment_method: 'credit', customer_id: res.customer.id });
        } catch (err) {
          if (err instanceof OfflineError) toast('محتاج نت لإضافة عميل جديد — اختار عميل موجود', 'err');
          else toast(err.message, 'err');
        }
      });
    },
  });
}

// -------------------------------------------------------------------- sale ---
function serialsFor(line) {
  if (!line.product?.tracks_serial) return [];
  return (line.serialText || '').split(/[,،\n]/).map((s) => s.trim()).filter(Boolean)
    .map((serial) => ({ serial, warranty_months: line.product.warranty_months || 0 }));
}

async function doSale({ payment_method, customer_id = null, tendered_piasters = null }) {
  const t = cartTotals();
  if (!state.cart.length) { toast('السلة فاضية', 'warn'); return; }

  // سيريال ناقص؟
  for (const l of state.cart) {
    if (l.kind === 'product' && l.product.tracks_serial) {
      const pieces = Math.round(l.qty_milli / 1000);
      if (serialsFor(l).length !== pieces) {
        toast(`«${l.product.name_ar}» محتاج ${pieces} سيريال`, 'err', 4000);
        return;
      }
    }
  }

  const customer = customer_id ? state.customers.find((c) => c.id === customer_id) : null;
  const payload = {
    payment_method,
    customer_id,
    tendered_piasters,
    lines: state.cart.map((l) => (l.kind === 'mix'
      ? {
        line_kind: 'mix',
        name_ar: l.name,
        unit_price_piasters: l.unitPrice,
        discount_piasters: l.discount,
        components: l.components.map((c) => ({ product_id: c.product.id, qty_milli: c.qty_milli })),
      }
      : {
        product_id: l.product.id,
        qty_milli: l.qty_milli,
        discount_piasters: l.discount,
        serials: serialsFor(l),
      })),
  };

  const localSale = {
    number: '—',
    created_at: new Date().toISOString(),
    payment_method,
    cashier_name: state.cashier,
    customer: customer ? { id: customer.id, name_ar: customer.name_ar } : null,
    lines: state.cart.map((l) => (l.kind === 'mix'
      ? {
        line_kind: 'mix', name_ar: l.name, unit: 'mix', qty_milli: 1000,
        unit_price_piasters: l.unitPrice, gross_piasters: l.gross,
        discount_piasters: l.discount, total_piasters: l.total,
        components: l.components.map((c) => ({ name_ar: c.product.name_ar, unit: c.product.unit, qty_milli: c.qty_milli })),
        serials: [],
      }
      : {
        name_ar: l.product.name_ar, unit: l.product.unit, qty_milli: l.qty_milli,
        unit_price_piasters: l.unitPrice, gross_piasters: l.gross,
        discount_piasters: l.discount, total_piasters: l.total,
        components: [], serials: serialsFor(l),
      })),
    subtotal_piasters: t.subtotal,
    discount_piasters: t.discount,
    total_piasters: t.total,
    tendered_piasters,
    change_piasters: tendered_piasters == null ? null : tendered_piasters - t.total,
  };

  const finish = () => {
    state.cart = [];
    state.activeKey = null;
    renderCart();
    $('#barcodeInput')?.focus();
  };

  try {
    const res = await api('/api/sales', { method: 'POST', body: payload });
    showReceipt(res.sale);
    finish();
    await refreshAfterSale();
  } catch (err) {
    if (err instanceof OfflineError) {
      queueSale({ ...payload, client_uuid: uid() });
      showReceipt(localSale, { pending: true });
      finish();
      toast('مفيش اتصال — الفاتورة اتسجلت محليًا وهتتزامن أوتوماتيك', 'warn', 4200);
      renderLastSales();
      return;
    }
    toast(err.message, 'err', 4200);
  }
}

async function refreshAfterSale() {
  const { refreshState, refreshCatalogue } = await import('./app.js');
  await refreshState();
  await refreshCatalogue();
  renderLastSales();
}

// ----------------------------------------------------------------- receipt ---
function receiptHtml(sale, { pending = false } = {}) {
  const s = shop();
  const methodLabel = { cash: 'نقدي', wallet: 'محفظة', credit: 'آجل' }[sale.payment_method] || sale.payment_method;
  return `
  <div class="receipt">
    <h1>${escapeHtml(s.name)}</h1>
    <div class="shop-meta">${escapeHtml(s.tagline)}<br>${escapeHtml(s.address)}<br>ت: ${escapeHtml(s.phone)}</div>
    <hr>
    <div style="display:flex;justify-content:space-between;font-size:11px">
      <span>فاتورة #${escapeHtml(sale.number)}</span><span>${fmtDateTime(sale.created_at)}</span>
    </div>
    <div style="display:flex;justify-content:space-between;font-size:11px">
      <span>الكاشير: ${escapeHtml(sale.cashier_name || '')}</span>
      <span>${methodLabel}</span>
    </div>
    ${sale.customer ? `<div style="font-size:11px;margin-top:2px">العميل: ${escapeHtml(sale.customer.name_ar)} (آجل)</div>` : ''}
    ${pending ? '<div class="stamp">نسخة معلّقة — لم تتزامن بعد</div>' : ''}
    <hr>
    <table>
      <thead><tr><th>الصنف</th><th class="num">كمية</th><th class="num">سعر</th><th class="num">إجمالي</th></tr></thead>
      <tbody>
        ${sale.lines.map((l) => `
          <tr>
            <td>
              ${escapeHtml(l.name_ar)}
              ${l.discount_piasters ? `<br><span style="font-size:10px">خصم ${money(l.discount_piasters)}</span>` : ''}
              ${l.components && l.components.length > 1
                ? `<br><span style="font-size:9.5px">${l.components.map((c) => `${escapeHtml(c.name_ar)} ${qtyNumber(c.qty_milli)}${c.unit === 'kilo' ? ' جم' : ''}`).join(' + ')}</span>`
                : ''}
              ${l.serials && l.serials.length
                ? l.serials.map((s2) => `<br><span style="font-size:9.5px">سيريال: ${escapeHtml(s2.serial)}${s2.warranty_until ? ` — ضمان حتى ${String(s2.warranty_until).slice(0, 10)}` : ''}</span>`).join('')
                : ''}
            </td>
            <td class="num">${l.unit === 'mix' ? '—' : qtyNumber(l.qty_milli)}</td>
            <td class="num">${money(l.unit_price_piasters)}</td>
            <td class="num">${money(l.total_piasters)}</td>
          </tr>`).join('')}
      </tbody>
    </table>
    <hr>
    ${sale.discount_piasters ? `<div style="display:flex;justify-content:space-between;font-size:11.5px"><span>الإجمالي قبل الخصم</span><span>${money(sale.subtotal_piasters)}</span></div>
      <div style="display:flex;justify-content:space-between;font-size:11.5px"><span>الخصم</span><span>${money(sale.discount_piasters)}</span></div>` : ''}
    <div class="tot"><span>الإجمالي</span><span>${money(sale.total_piasters)} ج.م</span></div>
    ${sale.tendered_piasters != null ? `<div style="display:flex;justify-content:space-between;font-size:11.5px"><span>المدفوع</span><span>${money(sale.tendered_piasters)}</span></div>
      <div style="display:flex;justify-content:space-between;font-size:11.5px"><span>الباقي</span><span>${money(sale.change_piasters)}</span></div>` : ''}
    <hr>
    <div class="small">شكرًا لتعاملكم معنا — ${escapeHtml(s.name)}</div>
    <div class="small">الأسعار تشمل ضريبة القيمة المضافة</div>
  </div>`;
}

export function showReceipt(sale, { pending = false } = {}) {
  const html = receiptHtml(sale, { pending });
  const methodLabel = { cash: 'نقدي', wallet: 'محفظة', credit: 'آجل' }[sale.payment_method] || sale.payment_method;
  openModal({
    title: pending ? 'فاتورة (معلّقة)' : `تم البيع — فاتورة #${sale.number}`,
    wide: true,
    body: `
      ${pending ? `<div class="diff-box bad" style="margin:0"><span>مفيش اتصال — الفاتورة محفوظة على الجهاز</span><strong style="font-size:15px">هتتزامن أوتوماتيك</strong></div>` : ''}
      <div class="sale-summary">
        <div class="kpi hero"><span>الإجمالي</span><strong>${money(sale.total_piasters)}</strong><small>${methodLabel}${sale.customer ? ' — ' + escapeHtml(sale.customer.name_ar) : ''}</small></div>
        <div class="kpi"><span>عدد الأصناف</span><strong>${sale.lines.length}</strong><small>${fmtTime(sale.created_at)}</small></div>
        ${sale.change_piasters != null && sale.change_piasters >= 0 ? `<div class="kpi warn"><span>الباقي</span><strong>${money(sale.change_piasters)}</strong><small>لازم يترد للعميل</small></div>` : ''}
      </div>
      <div style="flex:0 0 auto;max-height:44vh;overflow:auto;background:var(--surface-2);border:1px solid var(--line);border-radius:12px;padding:10px">
        ${html}
      </div>`,
    footer: `
      <button class="btn btn-primary" id="printReceipt"><svg><use href="#i-print"/></svg> طباعة الفاتورة</button>
      <button class="btn btn-ghost" data-close>فاتورة جديدة</button>`,
    onMount(wrap, close) {
      wrap.querySelector('#printReceipt').addEventListener('click', () => printHtml(html));
      wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); close(); } });
      setTimeout(() => wrap.querySelector('#printReceipt')?.focus(), 60);
    },
  });
}

// ------------------------------------------------------------------- mixes ---
function mixModal() {
  const draft = [];
  let picked = null;

  const priceOf = (product, qty) => Math.round(unitPriceOf(product, qty) * qty / 1000);

  openModal({
    title: 'خلطة عطارة — أصناف كتير بسعر واحد',
    wide: true,
    body: `
      <label class="field"><span>اسم الخلطة</span>
        <input id="mixName" class="input" value="خلطة عطارة" autofocus></label>
      <label class="field"><span>أضف مكوّن (ابحث بالاسم)</span>
        <input id="mixSearch" class="input" placeholder="فلفل، كمون، شطة…" autocomplete="off"></label>
      <div class="results" id="mixResults" hidden></div>
      <div id="mixPickRow" class="mix-pick" hidden>
        <span id="mixPickName" class="mix-pick-name"></span>
        <div class="mix-pick-qty">
          <input id="mixQty" class="input" inputmode="numeric" value="100">
          <span class="muted">جرام</span>
        </div>
        <button class="btn btn-ghost" id="mixAdd">إضافة</button>
      </div>
      <div class="cart-wrap" style="min-height:0">
        <div class="cart-head" style="grid-template-columns:1fr 110px 110px 40px">
          <span>المكوّن</span><span>الوزن</span><span>القيمة</span><span></span>
        </div>
        <div id="mixBody" class="cart-body"></div>
      </div>
      <div class="grid-2">
        <label class="field"><span>سعر الخلطة للعميل (ج.م)</span>
          <input id="mixPrice" class="input input-lg" inputmode="decimal" value="0">
          <small class="muted" id="mixSum"></small>
        </label>
        <div class="field"><span>&nbsp;</span>
          <button class="btn btn-ghost" id="mixUseSum">استخدم سعر المكونات</button>
        </div>
      </div>`,
    footer: `<button class="btn btn-primary" id="mixConfirm" style="flex:1">أضف الخلطة للفاتورة</button>`,
    onMount(wrap, close) {
      const results = wrap.querySelector('#mixResults');
      const search = wrap.querySelector('#mixSearch');
      const pickRow = wrap.querySelector('#mixPickRow');
      const body = wrap.querySelector('#mixBody');

      const paintDraft = () => {
        body.innerHTML = draft.length ? draft.map((d, i) => `
          <div class="cart-row" style="grid-template-columns:1fr 110px 110px 40px">
            <div class="ci-name"><strong>${escapeHtml(d.product.name_ar)}</strong>
              <small>${money(unitPriceOf(d.product, d.qty_milli))} ج.م / كجم</small></div>
            <div class="num">${d.qty_milli} جم</div>
            <div class="ci-total">${money(d.value)}</div>
            <button class="ci-del" data-mi="${i}">✕</button>
          </div>`).join('') : '<p class="muted" style="padding:12px;font-size:13px">لسه مفيش مكونات</p>';
        const sum = draft.reduce((a, d) => a + d.value, 0);
        wrap.querySelector('#mixSum').textContent = `مجموع المكونات: ${money(sum)} ج.م`;
        const priceInput = wrap.querySelector('#mixPrice');
        if (!priceInput.dataset.touched) priceInput.value = money(sum).replace(/,/g, '');
      };

      body.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-mi]');
        if (!btn) return;
        draft.splice(Number(btn.dataset.mi), 1);
        paintDraft();
      });

      search.addEventListener('input', debounce(() => {
        const term = normalizeDigits(search.value).trim();
        if (!term) { results.hidden = true; results.innerHTML = ''; return; }
        const rows = state.products.filter((p) => p.unit === 'kilo' && p.name_ar.includes(term)).slice(0, 8);
        results.hidden = false;
        results.innerHTML = rows.map((p) => `
          <button class="result" data-mid="${p.id}">
            <span class="result-main"><strong>${escapeHtml(p.name_ar)}</strong>
              <small>${money(p.sale_price_piasters)} ج.م / كجم</small></span>
            <span class="result-side"><span class="result-stock">${qtyLabel(p.stock_milli, p.unit)}</span></span>
          </button>`).join('') || '<div class="result">مفيش صنف بالاسم ده</div>';
      }, 100));

      results.addEventListener('click', (e) => {
        const row = e.target.closest('[data-mid]');
        if (!row) return;
        picked = state.products.find((p) => p.id === Number(row.dataset.mid));
        wrap.querySelector('#mixPickName').textContent = picked.name_ar;
        pickRow.hidden = false;
        results.hidden = true;
        search.value = '';
        wrap.querySelector('#mixQty').focus();
        wrap.querySelector('#mixQty').select();
      });

      const addComponent = () => {
        if (!picked) return;
        const grams = Number(normalizeDigits(wrap.querySelector('#mixQty').value)) || 0;
        if (grams <= 0) { toast('اكتب وزن صحيح بالجرام', 'warn'); return; }
        draft.push({ product: picked, qty_milli: grams, value: priceOf(picked, grams) });
        picked = null;
        pickRow.hidden = true;
        paintDraft();
        search.focus();
      };
      wrap.querySelector('#mixAdd').addEventListener('click', addComponent);
      wrap.querySelector('#mixQty').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addComponent(); } });

      const priceInput = wrap.querySelector('#mixPrice');
      priceInput.addEventListener('input', () => { priceInput.dataset.touched = '1'; });
      wrap.querySelector('#mixUseSum').addEventListener('click', () => {
        delete priceInput.dataset.touched;
        paintDraft();
      });

      wrap.querySelector('#mixConfirm').addEventListener('click', () => {
        if (!draft.length) { toast('الخلطة محتاجة مكون واحد على الأقل', 'warn'); return; }
        const price = parseMoney(priceInput.value);
        if (!price || price <= 0) { toast('اكتب سعر الخلطة', 'warn'); return; }
        const line = {
          key: uid(), kind: 'mix',
          name: wrap.querySelector('#mixName').value.trim() || 'خلطة عطارة',
          components: draft.map((d) => ({ product: d.product, qty_milli: d.qty_milli })),
          unitPrice: price, qty_milli: 1000, discount: 0, gross: price, total: price,
          entry: 'kilo', serials: [], serialText: '',
        };
        state.cart.unshift(line);
        state.activeKey = line.key;
        renderCart();
        close();
        toast('الخلطة اتضافت للفاتورة', 'ok');
      });

      paintDraft();
    },
  });
}

// --------------------------------------------------------------- last sales ---
export async function renderLastSales() {
  const host = $('#lastSalesList');
  if (!host) return;
  const pending = outbox();
  let rows = [];
  try {
    const res = await api('/api/sales');
    rows = (res.sales || []).slice(0, 5);
    state.lastSales = rows;
  } catch { rows = []; }

  const pendingHtml = pending.slice(-3).reverse().map((p) => `
    <button class="last-sale" data-pending="1">
      <span><b>معلّقة</b> <small> · ${fmtTime(p.created_at)}</small></span>
      <span class="chip is-warn" style="padding:2px 8px;font-size:11px">معلّقة</span>
    </button>`).join('');

  const rowsHtml = rows.map((r) => `
    <button class="last-sale" data-sale="${r.id}">
      <span><b>${money(r.total_piasters)} ج.م</b> <small> · #${r.id} · ${fmtTime(r.created_at)}</small></span>
      <span class="muted" style="font-size:11px">${{ cash: 'نقدي', wallet: 'محفظة', credit: 'آجل' }[r.payment_method] || ''}</span>
    </button>`).join('');

  host.innerHTML = (pendingHtml + rowsHtml) || '<p class="muted" style="font-size:12px">مفيش فواتير النهارده</p>';
}
