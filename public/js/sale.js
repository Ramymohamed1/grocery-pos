// ============================================================================
//  شاشة البيع: السلة، الباركود، الدفع، الفاتورة، السيريال
// ============================================================================
import {
  $, money, egp, qtyLabel, qtyNumber, unitLabel, parseMoney, parseQty, stepFor,
  escapeHtml, toast, openModal, closeModal, isModalOpen, confirmDialog, debounce,
  fmtDateTime, fmtDate, fmtTime, normalizeDigits, uid, printHtml,
} from './util.js';
import { api, cache, conn, queueSale, outbox, syncOutbox, pendingCount, SHOP, OfflineError } from './api.js';
import { state } from './app.js';
import { openShiftModal } from './ops.js';
import { pickShortcutLine, shortcutStep } from './cart-keys.js';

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
  line.unitPrice = unitPriceOf(line.product, line.qty_milli);
  line.gross = Math.round(line.unitPrice * line.qty_milli / 1000);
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
  if (!line) return;
  line.qty_milli = Math.max(0, line.qty_milli + delta);
  if (line.qty_milli <= 0) {
    state.cart = state.cart.filter((l) => l.key !== key);
    if (state.activeKey === key) state.activeKey = state.cart[0]?.key ?? null;
  } else recalcLine(line);
  renderCart();
}

export function removeLine(key) {
  state.cart = state.cart.filter((l) => l.key !== key);
  if (state.activeKey === key) state.activeKey = state.cart[0]?.key ?? null;
  renderCart();
}

/** اختصارات +/−/Del المعلنة: على السطر المحدد، أو أحدث سطر لو مفيش تحديد.
 *  السياق الآمن (شاشة بيع، مفيش كتابة ولا مودال) بيتحقق في cart-keys.js. */
export function applyCartShortcut(action) {
  const line = pickShortcutLine(state.cart, state.activeKey);
  if (!line) return false;
  state.activeKey = line.key;
  if (action === 'inc') changeQty(line.key, shortcutStep(line));
  else if (action === 'dec') changeQty(line.key, -shortcutStep(line));
  else if (action === 'del') removeLine(line.key);
  else return false;
  return true;
}

export async function clearCart(ask = false) {
  if (!state.cart.length) { $('#barcodeInput')?.focus(); return; }
  if (ask && !(await confirmDialog({ title: 'تفريغ السلة؟', message: 'هيتم مسح كل الأصناف اللي في الفاتورة.', confirmLabel: 'امسح', danger: true }))) return;
  state.cart = [];
  state.activeKey = null;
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
      const p = l.product;
      const per = p.unit === 'kilo' ? (l.entry === 'gram' ? 'جرام' : 'كجم') : 'قطعة';
      const shownQty = p.unit === 'kilo' && l.entry === 'gram' ? qtyNumber(l.qty_milli) : qtyNumber(l.qty_milli);
      return `
      <div class="cart-row ${active}" data-key="${l.key}">
        <div class="ci-name">
          <strong>${escapeHtml(p.name_ar)}</strong>
          <small>${money(l.unitPrice)} ج.م × ${per} ${p.unit === 'kilo' ? `<span class="tier-note">${tierHint(p, l.qty_milli)}</span>` : ''}</small>
          ${p.tracks_serial ? `
            <input class="serial-input" data-act="serial" aria-label="سيريال ${escapeHtml(p.name_ar)}" placeholder="سيريال الجهاز (${Math.round(l.qty_milli / 1000)} سيريال، افصل بفاصلة)" value="${escapeHtml(l.serialText)}">
          ` : ''}
        </div>
        <div class="stepper">
          <button data-act="dec" aria-label="تقليل كمية ${escapeHtml(p.name_ar)}">−</button>
          <input data-act="qty" inputmode="decimal" value="${shownQty}" aria-label="كمية ${escapeHtml(p.name_ar)}">
          <button data-act="inc" aria-label="زيادة كمية ${escapeHtml(p.name_ar)}">+</button>
          ${p.unit === 'kilo' ? `<select class="unit-toggle" data-act="entry" aria-label="وحدة كمية ${escapeHtml(p.name_ar)}">
            <option value="kilo" ${l.entry === 'kilo' ? 'selected' : ''}>كجم</option>
            <option value="gram" ${l.entry === 'gram' ? 'selected' : ''}>جم</option>
          </select>` : ''}
        </div>
        <div class="c-disc-cell">
          <span class="disc-tag">خصم</span>
          <input class="disc-input ${l.discount ? 'has-value' : ''}" data-act="disc" inputmode="decimal"
                 aria-label="خصم سطر ${escapeHtml(p.name_ar)}"
                 value="${l.discount ? money(l.discount) : ''}" placeholder="خصم">
        </div>
        <div class="ci-total">${money(l.total)}</div>
        <button class="ci-del" data-act="del" aria-label="حذف ${escapeHtml(p.name_ar)} من السلة">✕</button>
      </div>`;
    }).join('');
  }

  const t = cartTotals();
  $('#tItems').textContent = String(t.items);
  $('#tSubtotal').textContent = egp(t.subtotal);
  $('#tDiscount').textContent = egp(t.discount);
  $('#tTotal').textContent = money(t.total);
}

// --------------------------------------------------------------- scanning ---
function findProductByBarcode(code) {
  const clean = normalizeDigits(code).trim();
  return state.products.find((p) => p.barcode === clean);
}

async function handleScan(raw) {
  let qty = null;
  let code = normalizeDigits(raw).trim();
  const m = code.match(/^(\d+(?:[.,]\d+)?)\s*[*x×]\s*(.+)$/i);
  if (m) { qty = parseQty(m[1]); code = m[2].trim(); }

  // ١) المصفوفة المحلية الأول (شغالة أوفلاين)
  const exact = findProductByBarcode(code);
  if (exact) { addToCart(exact, qty); return; }

  // ٢) مش موجود محليًا — اسأل السيرفر بالباركود بالظبط
  if (code) {
    try {
      const res = await api(`/api/products/barcode/${encodeURIComponent(code)}`);
      if (res?.product) { addToCart(res.product, qty); return; }
    } catch { /* 404 أو أوفلاين — نكمل بالبحث */ }
  }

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
    if (act === 'inc') changeQty(line.key, shortcutStep(line));
    else if (act === 'dec') changeQty(line.key, -shortcutStep(line));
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
        <input id="newCustomer" class="input" aria-label="اسم عميل جديد" placeholder="أو اكتب اسم عميل جديد" style="flex:1">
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
    shift_id: state.shift ? state.shift.id : undefined,
    lines: state.cart.map((l) => ({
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
    lines: state.cart.map((l) => ({
      name_ar: l.product.name_ar, unit: l.product.unit, qty_milli: l.qty_milli,
      unit_price_piasters: l.unitPrice, gross_piasters: l.gross,
      discount_piasters: l.discount, total_piasters: l.total,
      serials: serialsFor(l),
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
const METHOD_LABEL = { cash: 'نقدي', wallet: 'محفظة', credit: 'آجل' };
const printMode = () => shop().print_mode || 'none';

/** نص الفاتورة للواتساب — نفس بيانات الإيصال */
export function receiptText(sale, balancePiasters) {
  const s = shop();
  const L = [];
  L.push(s.name || '');
  L.push(`فاتورة #${sale.number}`);
  L.push(`${fmtDateTime(sale.created_at)}`);
  L.push(`الكاشير: ${sale.cashier_name || ''} · وردية #${sale.shift_id || ''}`);
  L.push('————————————');
  for (const l of sale.lines) {
    L.push(`${l.name_ar}`);
    L.push(`  ${qtyNumber(l.qty_milli)} ${unitLabel(l.unit)} × ${money(l.unit_price_piasters)} = ${money(l.total_piasters)}`);
  }
  L.push('————————————');
  if (sale.discount_piasters) {
    L.push(`الإجمالي قبل الخصم: ${money(sale.subtotal_piasters)}`);
    L.push(`الخصم: ${money(sale.discount_piasters)}`);
  }
  L.push(`الإجمالي: ${money(sale.total_piasters)} ج.م`);
  L.push(`الدفع: ${METHOD_LABEL[sale.payment_method] || sale.payment_method}`);
  if (sale.payment_method === 'credit' && sale.customer) {
    L.push(`العميل: ${sale.customer.name_ar}`);
    if (balancePiasters != null) L.push(`المتبقي عليه: ${money(balancePiasters)} ج.م`);
  }
  L.push('');
  L.push('شكرًا لتعاملكم معنا');
  return L.join('\n');
}

/** رقم مصري -> صيغة دولية لواتساب */
export function waNumber(raw) {
  let d = String(raw || '').replace(/[^\d]/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('20')) return d;
  if (d.startsWith('0')) return '20' + d.slice(1);
  if (d.length === 10) return '20' + d;
  return d;
}

function receiptHtml(sale, { pending = false, balancePiasters = null } = {}) {
  const s = shop();
  const methodLabel = METHOD_LABEL[sale.payment_method] || sale.payment_method;
  const a4 = (document.getElementById('printA4')?.media === 'print');
  return `
  <div class="receipt${a4 ? ' receipt-a4' : ''}">
    <h1>${escapeHtml(s.name || '')}</h1>
    <div class="shop-meta">${escapeHtml(s.tagline || '')}<br>${escapeHtml(s.address || '')}<br>${s.phone ? 'ت: ' + escapeHtml(s.phone) : ''}</div>
    <hr>
    <div class="meta-grid">
      <div>
        <div class="row"><span>فاتورة</span><span>#${escapeHtml(sale.number)}</span></div>
        <div class="row"><span>التاريخ</span><span>${fmtDate(sale.created_at)} · ${fmtTime(sale.created_at)}</span></div>
      </div>
      <div>
        <div class="row"><span>الكاشير</span><span>${escapeHtml(sale.cashier_name || '')}</span></div>
        <div class="row"><span>الوردية</span><span>#${escapeHtml(String(sale.shift_id || ''))}</span></div>
      </div>
    </div>
    ${pending ? '<div class="stamp">نسخة معلّقة — لم تتزامن بعد</div>' : ''}
    <hr>
    <table>
      <thead><tr><th>الصنف</th><th class="num">الكمية</th><th class="num">السعر</th><th class="num">الإجمالي</th></tr></thead>
      <tbody>
        ${sale.lines.map((l) => `
          <tr>
            <td>
              ${escapeHtml(l.name_ar)}
              ${l.discount_piasters ? `<br><span style="font-size:9.5px">خصم ${money(l.discount_piasters)}</span>` : ''}
              ${l.serials && l.serials.length
                ? l.serials.map((s2) => `<br><span style="font-size:9px">سيريال: ${escapeHtml(s2.serial)}${s2.warranty_until ? ` — ضمان حتى ${String(s2.warranty_until).slice(0, 10)}` : ''}</span>`).join('')
                : ''}
            </td>
            <td class="num">${qtyNumber(l.qty_milli)} ${unitLabel(l.unit)}</td>
            <td class="num">${money(l.unit_price_piasters)}</td>
            <td class="num">${money(l.total_piasters)}</td>
          </tr>`).join('')}
      </tbody>
    </table>
    <hr>
    ${sale.discount_piasters ? `<div class="row"><span>الإجمالي قبل الخصم</span><span>${money(sale.subtotal_piasters)}</span></div>
      <div class="row"><span>الخصم</span><span>${money(sale.discount_piasters)}</span></div>` : ''}
    <div class="tot"><span>الإجمالي</span><span>${money(sale.total_piasters)} ج.م</span></div>
    ${sale.tendered_piasters != null ? `<div class="row"><span>المدفوع</span><span>${money(sale.tendered_piasters)}</span></div>
      <div class="row"><span>الباقي</span><span>${money(sale.change_piasters)}</span></div>` : ''}
    <div class="row"><span>طريقة الدفع</span><span>${methodLabel}</span></div>
    ${sale.payment_method === 'credit' && sale.customer ? `<div class="row"><span>العميل</span><span>${escapeHtml(sale.customer.name_ar)}</span></div>
      ${balancePiasters != null ? `<div class="row"><span>المتبقي عليه</span><span>${money(balancePiasters)} ج.م</span></div>` : ''}` : ''}
    <hr>
    <div class="small">شكرًا لتعاملكم معنا</div>
  </div>`;
}

async function customerBalance(sale) {
  if (sale.payment_method !== 'credit' || !sale.customer) return null;
  try {
    const res = await api(`/api/customers/${sale.customer.id}`);
    const c = res.customer || res;
    return c.balance_piasters ?? c.balance ?? null;
  } catch { return null; }
}

/** يفتح الإيصال على الشاشة (شكل 80mm أبيض) + طباعة/واتساب */
export async function showReceipt(sale, { pending = false, auto = false, reprint = false, extraNote = '', extraAction = '', onMountExtra = null } = {}) {
  const balance = await customerBalance(sale);
  const html = receiptHtml(sale, { pending, balancePiasters: balance });
  const methodLabel = METHOD_LABEL[sale.payment_method] || sale.payment_method;
  openModal({
    title: pending ? 'فاتورة (معلّقة)' : (reprint ? `فاتورة #${sale.number}` : `تم البيع — فاتورة #${sale.number}`),
    wide: true,
    body: `
      ${pending ? `<div class="diff-box bad" style="margin:0"><span>مفيش اتصال — الفاتورة محفوظة على الجهاز</span><strong style="font-size:15px">هتتزامن أوتوماتيك</strong></div>` : ''}
      ${extraNote || ''}
      <div class="sale-summary">
        <div class="kpi hero"><span>الإجمالي</span><strong>${money(sale.total_piasters)}</strong><small>${methodLabel}${sale.customer ? ' — ' + escapeHtml(sale.customer.name_ar) : ''}</small></div>
        <div class="kpi"><span>عدد الأصناف</span><strong>${sale.lines.length}</strong><small>${fmtTime(sale.created_at)}</small></div>
        ${sale.change_piasters != null && sale.change_piasters >= 0 ? `<div class="kpi warn"><span>الباقي</span><strong>${money(sale.change_piasters)}</strong><small>لازم يترد للعميل</small></div>` : ''}
      </div>
      <div class="receipt-slip">${html}</div>`,
    footer: `
      <button class="btn btn-primary" id="printReceipt"><svg><use href="#i-print"/></svg> ${reprint ? 'اطبع تاني' : 'اطبع'}</button>
      <button class="btn btn-ghost" id="waReceipt"><svg><use href="#i-share"/></svg> واتساب</button>
      ${extraAction || ''}
      <button class="btn btn-ghost" data-close>${reprint ? 'إغلاق' : 'فاتورة جديدة'}</button>`,
    onMount(wrap, close) {
      wrap.querySelector('#printReceipt').addEventListener('click', () => printHtml(receiptHtml(sale, { pending, balancePiasters: balance }), printMode() === 'a4' ? 'a4' : 'thermal'));
      wrap.querySelector('#waReceipt').addEventListener('click', async () => {
        let phone = sale.customer?.phone || '';
        if (!phone && sale.customer) {
          try { const r = await api(`/api/customers/${sale.customer.id}`); phone = (r.customer || r).phone || ''; } catch { /* ignore */ }
        }
        if (!phone) {
          const typed = window.prompt('رقم واتساب العميل (01xxxxxxxxx):', '');
          if (!typed) return;
          phone = typed;
        }
        const n = waNumber(phone);
        if (!n) { toast('الرقم مش صحيح', 'err'); return; }
        const url = `https://wa.me/${n}?text=${encodeURIComponent(receiptText(sale, balance))}`;
        window.open(url, '_blank', 'noopener');
      });
      onMountExtra?.(wrap, close);
      wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); close(); } });
      setTimeout(() => wrap.querySelector('#printReceipt')?.focus(), 60);
    },
  });
  const mode = printMode();
  if (!pending && !reprint && (mode === 'thermal' || mode === 'a4')) {
    setTimeout(() => printHtml(receiptHtml(sale, { balancePiasters: balance }), mode), 350);
  }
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
