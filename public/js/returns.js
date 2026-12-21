// ============================================================================
//  شاشة المرتجعات بدون فاتورة
// ============================================================================
import {
  $, money, egp, qtyLabel, qtyNumber, unitLabel, parseQty, escapeHtml,
  toast, openModal, fmtTime, debounce, normalizeDigits, uid,
} from './util.js';
import { api, cache, OfflineError } from './api.js';
import { state, setView } from './app.js';

const draft = [];
let selected = null;
let draftSaleId = null; // الفاتورة اللي المرتجع بيتم عليها (لو اتعمل من شاشة الفواتير)
let draftUuid = null;   // مفتاح ثابت للمرتجع الحالي: إعادة المحاولة مش بتخصم مرتين

function maxReturnable(productId) {
  return api(`/api/products/${productId}/returnable`).catch(() => null);
}

/** يبدأ مرتجع على فاتورة معيّنة: يحمّل سطورها في السلة وينقل لشاشة المرتجع */
export function startReturnFromSale(sale) {
  if (!sale || !sale.lines?.length) { toast('الفاتورة ملهاش أصناف', 'warn'); return; }
  draftSaleId = sale.id;
  draft.length = 0;
  for (const line of sale.lines) {
    const product = state.products.find((p) => p.id === line.product_id) || {
      id: line.product_id, name_ar: line.name_ar, unit: line.unit,
      sale_price_piasters: line.unit_price_piasters,
    };
    draft.push({
      product,
      qty_milli: line.qty_milli,
      reason: `مرتجع فاتورة #${sale.id}`,
      total_piasters: Math.round(line.unit_price_piasters * line.qty_milli / 1000),
    });
  }
  setView('returns');
  renderDraft();
  toast(`سطور فاتورة #${sale.id} جاهزة في المرتجع — راجع الكميات وكمّل`, 'ok', 3800);
}

export function initReturns() {
  const search = $('#returnSearch');
  search.addEventListener('input', debounce(() => renderResults(search.value), 90));
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const q = search.value.trim();
      const p = state.products.find((x) => x.barcode === normalizeDigits(q)) || state.products.find((x) => x.name_ar.includes(q));
      if (p) { pickProduct(p); search.value = ''; renderResults(''); }
    }
  });

  $('#returnResults').addEventListener('click', (e) => {
    const row = e.target.closest('.result');
    if (!row) return;
    const p = state.products.find((x) => x.id === Number(row.dataset.id));
    if (p) { pickProduct(p); search.value = ''; renderResults(''); }
  });

  $('#rpReason').addEventListener('change', (e) => {
    $('#rpOtherWrap').hidden = e.target.value !== 'أخرى';
  });

  $('#rpAdd').addEventListener('click', addLine);

  $('#returnBody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-del]');
    if (!btn) return;
    const i = Number(btn.dataset.del);
    draft.splice(i, 1);
    renderDraft();
  });

  $('#refundMethod').addEventListener('change', (e) => {
    $('#refundCustomerWrap').hidden = e.target.value !== 'credit';
  });

  $('#submitReturn').addEventListener('click', submitReturn);
}

export async function loadReturns() {
  renderResults('');
  renderDraft();
  await refreshTodayReturns();
  fillCustomerSelect();
}

function fillCustomerSelect() {
  const sel = $('#refundCustomer');
  if (!sel) return;
  sel.innerHTML = state.customers
    .slice()
    .sort((a, b) => b.balance_piasters - a.balance_piasters)
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name_ar)} — ${money(c.balance_piasters)} ج.م</option>`)
    .join('') || '<option value="">مفيش عملاء</option>';
}

function renderResults(q) {
  const box = $('#returnResults');
  const term = normalizeDigits(q).trim();
  if (!term) { box.hidden = true; box.innerHTML = ''; return; }
  const rows = state.products
    .filter((p) => p.name_ar.includes(term) || (p.barcode || '').includes(term))
    .slice(0, 10);
  box.hidden = false;
  box.innerHTML = rows.length ? rows.map((p) => `
    <button class="result" data-id="${p.id}">
      <span class="result-main">
        <strong>${escapeHtml(p.name_ar)}</strong>
        <small>${p.barcode ? 'باركود ' + escapeHtml(p.barcode) : 'بدون باركود'} · ${unitLabel(p.unit)}</small>
      </span>
      <span class="result-side"><span class="result-price">${money(p.sale_price_piasters)}</span></span>
    </button>`).join('')
    : '<div class="result" style="justify-content:center;color:var(--muted)">مفيش صنف بالاسم ده</div>';
}

async function pickProduct(p) {
  selected = { product: p, max: null };
  $('#returnForm').hidden = false;
  $('#rpName').textContent = p.name_ar;
  $('#rpMeta').textContent = `${money(p.sale_price_piasters)} ج.م / ${unitLabel(p.unit)} · المخزون الحالي ${qtyLabel(p.stock_milli, p.unit)}`;
  $('#rpQty').value = '1';
  $('#rpOtherWrap').hidden = $('#rpReason').value !== 'أخرى';
  $('#rpMax').textContent = 'بنحسب الكمية المتاحة للترجيع…';

  const info = await maxReturnable(p.id);
  if (info) {
    selected.max = info.returnable_milli;
    $('#rpMax').textContent = info.returnable_milli
      ? `أقصى كمية قابلة للترجيع: ${qtyLabel(info.returnable_milli, p.unit)} (اتباع ${qtyLabel(info.sold_milli, p.unit)} واترجع ${qtyLabel(info.returned_milli, p.unit)})`
      : 'الصنف ده مفيش منه مبيعات — مش ممكن يترجع.';
  } else {
    $('#rpMax').textContent = 'مش قادر أتحقق من المبيعات (مفيش اتصال).';
  }
  $('#rpQty').focus();
}

function addLine() {
  if (!selected) return;
  const { product } = selected;
  const qty = parseQty($('#rpQty').value);
  let reason = $('#rpReason').value;
  if (reason === 'أخرى') {
    reason = $('#rpOther').value.trim();
    if (!reason) { toast('اكتب سبب المرتجع', 'warn'); $('#rpOther').focus(); return; }
  }
  if (!qty || qty <= 0) { toast('اكتب كمية صحيحة', 'warn'); return; }
  if (selected.max != null) {
    const already = draft.filter((d) => d.product.id === product.id).reduce((a, d) => a + d.qty_milli, 0);
    if (qty + already > selected.max) {
      toast(`أقصى كمية للترجيع ${qtyLabel(selected.max - already, product.unit)}`, 'err');
      return;
    }
  }
  draft.push({
    product,
    qty_milli: qty,
    reason,
    total_piasters: Math.round(product.sale_price_piasters * qty / 1000),
  });
  if (!draftUuid) draftUuid = uid();
  $('#returnForm').hidden = true;
  selected = null;
  renderDraft();
}

function renderDraft() {
  const body = $('#returnBody');
  const wrap = $('#returnCartWrap');
  const submit = $('#returnSubmit');
  wrap.hidden = draft.length === 0;
  submit.hidden = draft.length === 0;
  body.innerHTML = draft.map((d, i) => `
    <div class="cart-row">
      <div class="ci-name">
        <strong>${escapeHtml(d.product.name_ar)}</strong>
        <small>${money(d.product.sale_price_piasters)} ج.م × ${unitLabel(d.product.unit)}</small>
      </div>
      <div class="stepper"><input value="${qtyNumber(d.qty_milli)}" disabled></div>
      <div class="c-disc-cell"><span class="disc-tag">السبب</span><span style="font-size:12.5px">${escapeHtml(d.reason)}</span></div>
      <div class="ci-total">${money(d.total_piasters)}</div>
      <button class="ci-del" data-del="${i}" aria-label="حذف">✕</button>
    </div>`).join('');
  const total = draft.reduce((a, d) => a + d.total_piasters, 0);
  $('#returnTotal').textContent = egp(total);
}

async function submitReturn() {
  if (!draft.length) return;
  const method = $('#refundMethod').value;
  const customerId = method === 'credit' ? Number($('#refundCustomer').value) : null;
  if (method === 'credit' && !customerId) { toast('اختار العميل', 'warn'); return; }

  const btn = $('#submitReturn');
  btn.disabled = true;
  try {
    const res = await api('/api/returns', {
      method: 'POST',
      body: {
        refund_method: method,
        customer_id: customerId,
        sale_id: draftSaleId || undefined,
        client_uuid: draftUuid || undefined,
        lines: draft.map((d) => ({
          product_id: d.product.id,
          qty_milli: d.qty_milli,
          reason: d.reason,
        })),
      },
    });
    const total = res.return.total_piasters;
    draft.length = 0;
    draftSaleId = null;
    draftUuid = null;
    renderDraft();
    toast(`تم تسجيل المرتجع — ${egp(total)} رجعت للمخزون`, 'ok', 3600);
    await refreshTodayReturns();
    const { refreshCatalogue } = await import('./app.js');
    refreshCatalogue();
  } catch (err) {
    if (err instanceof OfflineError) toast('المرتجعات محتاجة اتصال بالسيرفر', 'err');
    else toast(err.message, 'err', 4200);
  } finally {
    btn.disabled = false;
  }
}

async function refreshTodayReturns() {
  try {
    const res = await api('/api/returns');
    const total = res.returns.reduce((a, r) => a + r.total_piasters, 0);
    $('#returnsTodayPill').textContent = `مرتجعات اليوم: ${egp(total)}`;
    $('#returnsList').innerHTML = res.returns.length ? res.returns.map((r) => `
      <div class="list-row">
        <span class="lr-main">
          <strong>مرتجع #${r.id} · ${r.item_count} صنف</strong>
          <small>${fmtTime(r.created_at)} · ${escapeHtml(r.reason)} · ${r.refund_method === 'cash' ? 'كاش' : 'خصم آجل'}</small>
        </span>
        <span class="lr-amount">${money(r.total_piasters)}</span>
      </div>`).join('') : '<p class="muted" style="font-size:13px">مفيش مرتجعات النهارده</p>';
  } catch { /* offline */ }
}
